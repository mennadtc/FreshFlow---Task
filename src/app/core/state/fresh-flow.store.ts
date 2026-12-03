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
import { I18nService } from '../i18n/i18n.service';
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
  readonly message: string;
  code?: ApiErrorCode;
  readonly retryLabel?: string;
  retryAction?: () => Promise<void>;
}

export interface ConflictPrompt {
  readonly title: string;
  readonly message: string;
  currentBatch?: InventoryBatch;
  currentOrder?: Order;
  readonly retryLabel: string;
  retryAction: () => Promise<void>;
}

export interface ConfirmPrompt {
  readonly title: string;
  readonly message: string;
  danger?: boolean;
  onConfirm: () => Promise<void>;
}

const newOpId = (): string =>
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `op-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;

@Injectable({ providedIn: 'root' })
export class FreshFlowStore {
  private readonly api = inject(FreshFlowApi);
  private readonly mockApi = inject(MockApiService, { optional: true });
  private readonly i18n = inject(I18nService);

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
  readonly confirmDialog = signal<ConfirmPrompt | null>(null);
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

  dismissConfirm(): void {
    this.confirmDialog.set(null);
  }

  async acceptConfirm(): Promise<void> {
    const dlg = this.confirmDialog();
    if (!dlg) return;
    this.confirmDialog.set(null);
    await dlg.onConfirm();
  }

  requestCancelOrder(order: Order): void {
    const i18n = this.i18n;
    this.confirmDialog.set({
      get title() {
        return i18n.t('popup.confirmTitle');
      },
      get message() {
        return i18n.t('confirm.cancelOrderMsg', { orderId: order.id });
      },
      danger: true,
      onConfirm: async () => {
        await this.cancelOrder(order);
      },
    });
  }

  requestResetDataset(): void {
    const i18n = this.i18n;
    this.confirmDialog.set({
      get title() {
        return i18n.t('popup.confirmTitle');
      },
      get message() {
        return i18n.t('confirm.resetMsg');
      },
      danger: true,
      onConfirm: async () => {
        await this.resetDataset();
      },
    });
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
      (order) => () => this.i18n.t('msg.orderCreated', { id: order.id, amount: order.creditReservation }),
      () => this.createOrder(input, operationId),
    );
  }

  async cancelOrder(order: Order, operationId = newOpId()): Promise<ApiResult<Order>> {
    return this.runMutation(
      () => this.api.cancelOrder({ orderId: order.id, expectedOrderVersion: order.version, operationId }),
      (o) => () => this.i18n.t('msg.orderCancelled', { id: o.id }),
      () => this.cancelOrder(order, operationId),
    );
  }

  async allocateBatch(
    cmd: Omit<AllocationCommand, 'operationId'>,
    operationId = newOpId(),
  ): Promise<ApiResult<AllocationResult>> {
    return this.runMutation(
      () => this.api.allocate({ ...cmd, operationId }),
      (res) => () =>
        this.i18n.t('msg.allocated', {
          qty: res.allocatedQuantity,
          batchId: res.batchId,
          version: res.newBatchVersion,
        }),
      () => this.allocateBatch(cmd, operationId),
      (err) => {
        if (err.code === 'VERSION_CONFLICT') {
          const details = err.details as { currentBatch?: InventoryBatch } | undefined;
          const freshBatch = details?.currentBatch;
          if (freshBatch) {
            const i18n = this.i18n;
            const avail = Math.max(0, freshBatch.receivedQty - freshBatch.allocatedQty);
            this.banner.set(null);
            this.conflict.set({
              get title() {
                return i18n.t('conflict.titleBatch', { batchId: freshBatch.id });
              },
              get message() {
                return i18n.t('conflict.msgBatch', {
                  detail: i18n.formatApiError(err),
                  version: freshBatch.version,
                  available: avail,
                });
              },
              currentBatch: freshBatch,
              get retryLabel() {
                return i18n.t('conflict.retryBatch', { version: freshBatch.version });
              },
              retryAction: async () => {
                this.conflict.set(null);
                const retryQty = Math.min(cmd.quantity, avail);
                if (retryQty <= 0) {
                  this.showPopup('warning', () =>
                    this.i18n.t('msg.conflictZeroAvail', { batchId: freshBatch.id }),
                  );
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
      const prodName = this.productMap().get(item.productId)?.name ?? item.productId;
      this.showPopup('warning', () => this.i18n.t('msg.noEligibleBatches', { product: prodName }));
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
          this.showPopup(
            'warning',
            () =>
              this.i18n.t('msg.autoAllocPartial', {
                qty: allocatedTotal,
                batchId: step.batchId,
                reason: this.i18n.formatApiError(res.error),
              }),
            res.error.code,
          );
        }
        return;
      }
      allocatedTotal += step.quantity;
    }

    this.showPopup('success', () =>
      this.i18n.t('msg.autoAllocated', { qty: allocatedTotal, count: plan.steps.length }),
    );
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
      (res) => () =>
        this.i18n.t('msg.released', { qty: Math.abs(res.allocatedQuantity), batchId: res.batchId }),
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
      (ful) => () =>
        this.i18n.t('msg.dispatched', {
          shipmentNo: ful.shipmentNo,
          fulId: ful.id,
          orderId: order.id,
        }),
      () => this.dispatchFulfillment(order, items, operationId),
    );
  }

  async proposeSubstitution(
    input: Omit<ProposeSubstitutionCommand, 'operationId'>,
    operationId = newOpId(),
  ): Promise<ApiResult<SubstitutionRequest>> {
    return this.runMutation(
      () => this.api.proposeSubstitution({ ...input, operationId }),
      (sub) => () =>
        this.i18n.t('msg.subProposed', {
          id: sub.id,
          qty: sub.proposedQty,
          price: sub.proposedUnitPrice,
        }),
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
      (res) => () =>
        this.i18n.t('msg.subResponded', { id: res.id, status: this.i18n.codeLabel(res.status) }),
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
      (b) => () =>
        this.i18n.t('msg.batchStatus', {
          id: b.id,
          status: this.i18n.codeLabel(b.status),
          version: b.version,
        }),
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
      (c) => () =>
        this.i18n.t('msg.customerStatus', { name: c.name, status: this.i18n.codeLabel(c.status) }),
      () => this.updateCustomerStatus(customer, status, operationId),
    );
  }

  async recordCustomerPayment(
    customerId: string,
    amount: number,
    operationId = newOpId(),
  ): Promise<ApiResult<Customer>> {
    const wasOnHold = this.customerMap().get(customerId)?.status === 'ON_HOLD';
    return this.runMutation(
      () => this.api.recordCustomerPayment(customerId, amount, operationId),
      (c) => () => {
        const exp = evaluateCreditExposure(c, this.orders());
        if (wasOnHold && c.status === 'ACTIVE') {
          return this.i18n.t('msg.paymentAutoReleased', {
            amount,
            name: c.name,
            balance: c.outstandingBalance,
          });
        }
        if (exp.overLimit) {
          return this.i18n.t('msg.paymentStillOver', {
            amount,
            name: c.name,
            balance: c.outstandingBalance,
            excess: Math.abs(exp.availableCredit),
          });
        }
        return this.i18n.t('msg.paymentRecorded', {
          amount,
          name: c.name,
          balance: c.outstandingBalance,
        });
      },
      () => this.recordCustomerPayment(customerId, amount, operationId),
    );
  }

  // ---------- Simulation controls ----------

  async setShelfLifeBasis(basis: ShelfLifeBasis): Promise<void> {
    this.mockApi?.configure({ shelfLifeBasis: basis });
    await this.loadAll(true);
    this.showPopup('info', () => this.i18n.t('msg.basisSwitched', { basis }));
  }

  async toggleVersionConflicts(enable: boolean): Promise<void> {
    this.mockApi?.configure({ enableVersionConflicts: enable });
    await this.loadAll(true);
    this.showPopup('info', () =>
      this.i18n.t('msg.conflictsToggled', {
        state: this.i18n.codeLabel(enable ? 'enabled' : 'disabled'),
      }),
    );
  }

  async armNextWriteFailure(): Promise<void> {
    this.mockApi?.failNextWriteOnce();
    await this.loadAll(true);
    this.showPopup('warning', () => this.i18n.t('msg.networkArmed'));
  }

  async simulateExternalBatchAllocation(batchId: string, qty = 10): Promise<void> {
    if (!this.mockApi) return;
    const res = this.mockApi.simulateConcurrentAllocation(batchId, qty);
    if (res.ok) {
      const version = res.data.version;
      this.showPopup('warning', () => this.i18n.t('msg.externalAlloc', { qty, batchId, version }));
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
      this.showPopup('info', () => this.i18n.t('msg.resetDone'));
    } finally {
      this.mutating.set(false);
    }
  }

  // ---------- Internal helpers ----------

  private showPopup(
    type: NotificationBanner['type'],
    resolveMessage: () => string,
    code?: ApiErrorCode,
    resolveRetryLabel?: () => string,
    retryAction?: () => Promise<void>,
  ): void {
    this.banner.set({
      type,
      code,
      get message() {
        return resolveMessage();
      },
      get retryLabel() {
        return resolveRetryLabel?.();
      },
      retryAction,
    });
  }

  private async runMutation<T>(
    fn: () => Promise<ApiResult<T>>,
    successResolver: (data: T) => () => string,
    retrySameOp: () => Promise<unknown>,
    onError?: (err: ApiError) => void,
  ): Promise<ApiResult<T>> {
    this.mutating.set(true);
    try {
      const res = await fn();
      if (res.ok) {
        this.conflict.set(null);
        await this.loadAll(true);
        this.showPopup('success', successResolver(res.data));
      } else {
        await this.loadAll(true);
        if (res.error.code === 'NETWORK') {
          this.showPopup(
            'error',
            () =>
              this.i18n.t('msg.networkRetryNote', {
                message: this.i18n.formatApiError(res.error),
              }),
            'NETWORK',
            () => this.i18n.t('common.retrySameOp'),
            async () => {
              await retrySameOp();
            },
          );
        } else {
          this.showPopup('error', () => this.i18n.formatApiError(res.error), res.error.code);
          onError?.(res.error);
        }
      }
      return res;
    } finally {
      this.mutating.set(false);
    }
  }
}
