import { Injectable, computed, inject, signal } from '@angular/core';
import {
  AllocationCommand,
  AllocationResult,
  ApiError,
  ApiErrorCode,
  ApiResult,
  CreateOrderCommand,
  FreshFlowApi,
  OrderFilter,
  ProposeSubstitutionCommand,
  ReferenceCatalog,
  SimulationStatusSnapshot,
} from '../api/fresh-flow-api';
import { MockApiService } from '../api/mock-api.service';
import { classifyBatchExpiry, planFefoAllocation } from '../domain/allocation';
import { evaluateCreditExposure } from '../domain/credit';
import { EligibilityContext, ShelfLifeBasis } from '../domain/eligibility';
import {
  Allocation,
  BatchStatus,
  Customer,
  CustomerStatus,
  Fulfillment,
  InventoryBatch,
  Order,
  OrderItem,
  Product,
  SubstitutionRequest,
  Supplier,
  Warehouse,
} from '../models/models';

export interface NotificationBanner {
  type: 'success' | 'error' | 'warning' | 'info';
  message: string;
  code?: ApiErrorCode;
  retryLabel?: string;
  retryAction?: () => Promise<void>;
}

export interface ConflictPrompt {
  title: string;
  message: string;
  currentBatch?: InventoryBatch;
  currentOrder?: Order;
  retryLabel: string;
  retryAction: () => Promise<void>;
}

const newOpId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

@Injectable({ providedIn: 'root' })
export class FreshFlowStore {
  private readonly api = inject(FreshFlowApi);
  private readonly mockApi = inject(MockApiService, { optional: true });

  readonly catalog = signal<ReferenceCatalog | null>(null);
  readonly orders = signal<Order[]>([]);
  readonly filteredOrders = signal<Order[] | null>(null);
  readonly customers = signal<Customer[]>([]);
  readonly batches = signal<InventoryBatch[]>([]);
  readonly allocations = signal<Allocation[]>([]);
  readonly fulfillments = signal<Fulfillment[]>([]);
  readonly substitutions = signal<SubstitutionRequest[]>([]);
  readonly simulation = signal<SimulationStatusSnapshot | null>(null);

  readonly loading = signal(false);
  readonly mutating = signal(false);
  readonly lastSyncedAt = signal<Date | null>(null);
  readonly autoSyncEnabled = signal(false);
  readonly banner = signal<NotificationBanner | null>(null);
  readonly conflict = signal<ConflictPrompt | null>(null);
  private ordersQuerySeq = 0;

  readonly referenceDate = computed(() => this.catalog()?.meta.asOf.slice(0, 10) ?? '2026-12-01');
  readonly shelfLifeBasis = computed<ShelfLifeBasis>(() => this.simulation()?.shelfLifeBasis ?? 'ALLOCATION_DATE');

  readonly productMap = computed(() => {
    const map = new Map<string, Product>();
    for (const p of this.catalog()?.products ?? []) map.set(p.id, p);
    return map;
  });

  readonly customerMap = computed(() => {
    const map = new Map<string, Customer>();
    for (const c of this.customers()) map.set(c.id, c);
    return map;
  });

  readonly warehouseMap = computed(() => {
    const map = new Map<string, Warehouse>();
    for (const w of this.catalog()?.warehouses ?? []) map.set(w.id, w);
    return map;
  });

  readonly supplierMap = computed(() => {
    const map = new Map<string, Supplier>();
    for (const s of this.catalog()?.suppliers ?? []) map.set(s.id, s);
    return map;
  });

  readonly pendingReviewCount = computed(
    () => this.orders().filter((o) => o.status === 'PENDING_REVIEW').length,
  );

  readonly pendingSubstitutionsCount = computed(
    () => this.substitutions().filter((s) => s.status === 'PENDING_CUSTOMER_APPROVAL').length,
  );

  readonly firstPendingSubOrderId = computed(
    () => this.substitutions().find((s) => s.status === 'PENDING_CUSTOMER_APPROVAL')?.orderId ?? 'ORD-1003',
  );

  readonly atRiskBatches = computed(() => {
    const ref = this.referenceDate();
    const products = this.productMap();
    return this.batches()
      .map((b) => classifyBatchExpiry(b, ref, products.get(b.productId)))
      .filter((s) => s.availableQty > 0 && (s.urgency === 'EXPIRED' || s.urgency === 'CRITICAL' || s.urgency === 'URGENT'))
      .sort((a, b) => a.daysToExpiry - b.daysToExpiry);
  });

  readonly atRiskValue = computed(() =>
    Math.round(this.atRiskBatches().reduce((sum, b) => sum + b.atRiskValue, 0) * 100) / 100,
  );

  readonly creditRiskCount = computed(() => {
    const orders = this.orders();
    return this.customers().filter((c) => {
      const exp = evaluateCreditExposure(c, orders);
      return exp.onHold || exp.overLimit || exp.utilizationPercent >= 85;
    }).length;
  });

  async loadAll(silent = false): Promise<void> {
    if (!silent) this.loading.set(true);
    const seq = ++this.ordersQuerySeq;
    try {
      const [catRes, ordRes, custRes, invRes, allocRes, fulRes, subRes, simRes] = await Promise.all([
        this.api.getCatalog(),
        this.api.getOrders(),
        this.api.getCustomers(),
        this.api.getInventory(),
        this.api.getAllocations(),
        this.api.getFulfillments(),
        this.api.getSubstitutionRequests(),
        this.api.getSimulationStatus(),
      ]);

      if (catRes.ok) this.catalog.set(catRes.data);
      if (ordRes.ok) {
        this.orders.set(ordRes.data);
        if (seq === this.ordersQuerySeq) this.filteredOrders.set(null);
      }
      if (custRes.ok) this.customers.set(custRes.data);
      if (invRes.ok) this.batches.set(invRes.data);
      if (allocRes.ok) this.allocations.set(allocRes.data);
      if (fulRes.ok) this.fulfillments.set(fulRes.data);
      if (subRes.ok) this.substitutions.set(subRes.data);
      if (simRes.ok) this.simulation.set(simRes.data);
      this.lastSyncedAt.set(new Date());
    } finally {
      if (!silent) this.loading.set(false);
    }
  }

  /**
   * Async order search/filter guarded by monotonic sequence id so slower older responses
   * never overwrite newer filter results (Verification Scenario 9).
   * Keeps `orders` intact so credit exposure and KPIs always see all active orders.
   */
  async fetchFilteredOrders(filter?: OrderFilter): Promise<void> {
    const seq = ++this.ordersQuerySeq;
    const res = await this.api.getOrders(filter);
    if (res.ok && seq === this.ordersQuerySeq) {
      this.filteredOrders.set(res.data);
      this.lastSyncedAt.set(new Date());
    }
  }

  dismissBanner(): void {
    this.banner.set(null);
  }

  dismissConflict(): void {
    this.conflict.set(null);
  }

  eligibilityContextFor(deliveryDate: string): EligibilityContext {
    return {
      deliveryDate,
      referenceDate: this.referenceDate(),
      basis: this.shelfLifeBasis(),
    };
  }

  // ---------- Mutations ----------

  async createOrder(
    input: Omit<CreateOrderCommand, 'operationId'>,
    operationId = newOpId(),
  ): Promise<ApiResult<Order>> {
    return this.runMutation(
      () => this.api.createOrder({ ...input, operationId }),
      (order) => `Order ${order.id} created (${order.creditReservation} EGP reserved).`,
      () => this.createOrder(input, operationId),
    );
  }

  async cancelOrder(order: Order, operationId = newOpId()): Promise<ApiResult<Order>> {
    return this.runMutation(
      () => this.api.cancelOrder({ orderId: order.id, expectedOrderVersion: order.version, operationId }),
      (o) => `Order ${o.id} cancelled and allocations released.`,
      () => this.cancelOrder(order, operationId),
    );
  }

  async allocateBatch(
    cmd: Omit<AllocationCommand, 'operationId'>,
    operationId = newOpId(),
  ): Promise<ApiResult<AllocationResult>> {
    return this.runMutation(
      () => this.api.allocate({ ...cmd, operationId }),
      (res) => `Allocated ${res.allocatedQuantity} units from ${res.batchId} (now v${res.newBatchVersion}).`,
      () => this.allocateBatch(cmd, operationId),
      (err) => {
        if (err.code === 'VERSION_CONFLICT') {
          const details = err.details as { currentBatch?: InventoryBatch } | undefined;
          const freshBatch = details?.currentBatch;
          if (freshBatch) {
            this.conflict.set({
              title: `Version Conflict on Batch ${freshBatch.id}`,
              message: `${err.message} Server is now at v${freshBatch.version} (${Math.max(0, freshBatch.receivedQty - freshBatch.allocatedQty)} available).`,
              currentBatch: freshBatch,
              retryLabel: `Retry with v${freshBatch.version}`,
              retryAction: async () => {
                this.conflict.set(null);
                const avail = Math.max(0, freshBatch.receivedQty - freshBatch.allocatedQty);
                const retryQty = Math.min(cmd.quantity, avail);
                if (retryQty <= 0) {
                  this.banner.set({ type: 'warning', message: `Batch ${freshBatch.id} now has 0 units available.` });
                  return;
                }
                await this.allocateBatch({ ...cmd, quantity: retryQty, expectedBatchVersion: freshBatch.version });
              },
            });
          }
        }
      },
    );
  }

  async autoAllocateLine(order: Order, item: OrderItem): Promise<void> {
    const customer = this.customerMap().get(order.customerId);
    if (!customer) return;

    const alreadyAllocated = this.allocations()
      .filter((a) => a.orderId === order.id && a.orderItemId === item.id)
      .reduce((s, a) => s + a.quantity, 0);

    const plan = planFefoAllocation({
      batches: this.batches(),
      customer,
      item,
      alreadyAllocatedQty: alreadyAllocated,
      ctx: this.eligibilityContextFor(order.requestedDeliveryDate),
    });

    if (plan.steps.length === 0) {
      this.banner.set({
        type: 'warning',
        message: `No eligible batches available for ${this.productMap().get(item.productId)?.name ?? item.productId}.`,
      });
      return;
    }

    let allocatedTotal = 0;
    for (const step of plan.steps) {
      const res = await this.allocateBatch({
        orderId: order.id,
        orderItemId: item.id,
        batchId: step.batchId,
        quantity: step.quantity,
        expectedBatchVersion: step.expectedBatchVersion,
      });
      if (!res.ok) {
        if (allocatedTotal > 0) {
          this.banner.set({
            type: 'warning',
            code: res.error.code,
            message: `Auto-allocated ${allocatedTotal} units before stopping on ${step.batchId}: ${res.error.message}`,
          });
        }
        return;
      }
      allocatedTotal += step.quantity;
    }

    this.banner.set({
      type: 'success',
      message: `FEFO auto-allocated ${allocatedTotal} units across ${plan.steps.length} batch(es).`,
    });
  }

  async releaseAllocation(
    orderId: string,
    orderItemId: string,
    batchId: string,
    quantity: number,
    expectedBatchVersion: number,
    operationId = newOpId(),
  ): Promise<ApiResult<AllocationResult>> {
    return this.runMutation(
      () => this.api.releaseAllocation({ orderId, orderItemId, batchId, quantity, expectedBatchVersion, operationId }),
      (res) => `Released ${Math.abs(res.allocatedQuantity)} units back to ${res.batchId}.`,
      () => this.releaseAllocation(orderId, orderItemId, batchId, quantity, expectedBatchVersion, operationId),
    );
  }

  async dispatchFulfillment(
    order: Order,
    items: { orderItemId: string; quantity: number }[],
    operationId = newOpId(),
  ): Promise<ApiResult<Fulfillment>> {
    return this.runMutation(
      () => this.api.dispatchFulfillment({ orderId: order.id, expectedOrderVersion: order.version, items, operationId }),
      (ful) => `Dispatched shipment #${ful.shipmentNo} (${ful.id}) for ${order.id}.`,
      () => this.dispatchFulfillment(order, items, operationId),
    );
  }

  async proposeSubstitution(
    input: Omit<ProposeSubstitutionCommand, 'operationId'>,
    operationId = newOpId(),
  ): Promise<ApiResult<SubstitutionRequest>> {
    return this.runMutation(
      () => this.api.proposeSubstitution({ ...input, operationId }),
      (sub) => `Substitution ${sub.id} proposed (${sub.proposedQty} units @ ${sub.proposedUnitPrice} EGP).`,
      () => this.proposeSubstitution(input, operationId),
    );
  }

  async respondToSubstitution(
    sub: SubstitutionRequest,
    decision: 'APPROVE' | 'REJECT',
    expectedOrderVersion: number,
    operationId = newOpId(),
  ): Promise<ApiResult<SubstitutionRequest>> {
    return this.runMutation(
      () => this.api.respondToSubstitution({ substitutionId: sub.id, decision, expectedOrderVersion, operationId }),
      (res) => `Substitution ${res.id} ${res.status.toLowerCase()}.`,
      () => this.respondToSubstitution(sub, decision, expectedOrderVersion, operationId),
    );
  }

  async updateBatchStatus(
    batch: InventoryBatch,
    status: BatchStatus,
    operationId = newOpId(),
  ): Promise<ApiResult<InventoryBatch>> {
    return this.runMutation(
      () => this.api.updateBatchStatus({ batchId: batch.id, status, expectedBatchVersion: batch.version, operationId }),
      (b) => `Batch ${b.id} status set to ${b.status} (v${b.version}).`,
      () => this.updateBatchStatus(batch, status, operationId),
    );
  }

  async updateCustomerStatus(
    customer: Customer,
    status: CustomerStatus,
    operationId = newOpId(),
  ): Promise<ApiResult<Customer>> {
    return this.runMutation(
      () => this.api.updateCustomerStatus({ customerId: customer.id, status, operationId }),
      (c) => `${c.name} status updated to ${c.status}.`,
      () => this.updateCustomerStatus(customer, status, operationId),
    );
  }

  async recordCustomerPayment(
    customerId: string,
    amount: number,
    operationId = newOpId(),
  ): Promise<ApiResult<Customer>> {
    return this.runMutation(
      () => this.api.recordCustomerPayment(customerId, amount, operationId),
      (c) => `Recorded ${amount} EGP payment for ${c.name}. New balance: ${c.outstandingBalance} EGP.`,
      () => this.recordCustomerPayment(customerId, amount, operationId),
    );
  }

  // ---------- Simulation controls ----------

  async setShelfLifeBasis(basis: ShelfLifeBasis): Promise<void> {
    this.mockApi?.configure({ shelfLifeBasis: basis });
    await this.loadAll(true);
    this.banner.set({ type: 'info', message: `Shelf-life evaluation basis switched to ${basis}.` });
  }

  async toggleVersionConflicts(enable: boolean): Promise<void> {
    this.mockApi?.configure({ enableVersionConflicts: enable });
    await this.loadAll(true);
    this.banner.set({
      type: 'info',
      message: `Simulated concurrent conflicts ${enable ? 'enabled' : 'disabled'}.`,
    });
  }

  async armNextWriteFailure(): Promise<void> {
    this.mockApi?.failNextWriteOnce();
    await this.loadAll(true);
    this.banner.set({
      type: 'warning',
      message: 'Armed: the next write operation will fail with NETWORK to test idempotent retry.',
    });
  }

  async simulateExternalBatchAllocation(batchId: string, qty = 10): Promise<void> {
    if (!this.mockApi) return;
    const res = this.mockApi.simulateConcurrentAllocation(batchId, qty);
    if (res.ok) {
      this.banner.set({
        type: 'warning',
        message: `Simulated another operator allocating ${qty} units from ${batchId} (server now v${res.data.version}). UI copy is stale until refreshed or retried!`,
      });
      const simRes = await this.api.getSimulationStatus();
      if (simRes.ok) this.simulation.set(simRes.data);
    }
  }

  async resetDataset(): Promise<void> {
    this.mutating.set(true);
    try {
      await this.api.reset();
      this.conflict.set(null);
      await this.loadAll(true);
      this.banner.set({ type: 'info', message: 'Dataset reset to initial seed state.' });
    } finally {
      this.mutating.set(false);
    }
  }

  // ---------- Internal helper ----------

  private async runMutation<T>(
    fn: () => Promise<ApiResult<T>>,
    successMessage: (data: T) => string,
    retrySameOp: () => Promise<unknown>,
    onError?: (err: ApiError) => void,
  ): Promise<ApiResult<T>> {
    this.mutating.set(true);
    try {
      const res = await fn();
      if (res.ok) {
        this.conflict.set(null);
        await this.loadAll(true);
        this.banner.set({ type: 'success', message: successMessage(res.data) });
      } else {
        await this.loadAll(true);
        if (res.error.code === 'NETWORK') {
          this.banner.set({
            type: 'error',
            code: 'NETWORK',
            message: `${res.error.message} Retry safely reuses the same operationId.`,
            retryLabel: 'Retry Same Operation',
            retryAction: async () => {
              await retrySameOp();
            },
          });
        } else {
          this.banner.set({
            type: 'error',
            code: res.error.code,
            message: `[${res.error.code}] ${res.error.message}`,
          });
          onError?.(res.error);
        }
      }
      return res;
    } finally {
      this.mutating.set(false);
    }
  }
}
