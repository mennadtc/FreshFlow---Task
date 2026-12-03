import { Injectable } from '@angular/core';
import seed from '../data/seed-data.json';
import { planFefoAllocation } from '../domain/allocation';
import { evaluateCreditExposure, validateCreditForAllocation, validateCreditForAmount } from '../domain/credit';
import { ShelfLifeBasis, availableQty, evaluateBatch } from '../domain/eligibility';
import { resolveUnitPrice, roundCurrency } from '../domain/pricing';
import {
  Allocation,
  Customer,
  Fulfillment,
  InventoryBatch,
  Order,
  PricingAgreement,
  Product,
  Promotion,
  SeedData,
  SubstitutionRequest,
  Supplier,
  Warehouse,
} from '../models/models';
import {
  AllocationCommand,
  AllocationResult,
  ApiResult,
  CancelOrderCommand,
  CreateOrderCommand,
  DispatchFulfillmentCommand,
  FreshFlowApi,
  OrderDetails,
  OrderFilter,
  ProposeSubstitutionCommand,
  ReferenceCatalog,
  ReleaseAllocationCommand,
  RespondSubstitutionCommand,
  SimulationStatusSnapshot,
  UpdateBatchStatusCommand,
  UpdateCustomerStatusCommand,
  fail,
  ok,
} from './fresh-flow-api';

/** Amount taken by the simulated "other operator" (seed event EVT-001 says 10 KG). */
const SIMULATED_CONCURRENT_QTY = 10;

export interface MockApiOptions {
  readMs?: number;
  writeMs?: number;
  enableVersionConflicts?: boolean;
  shelfLifeBasis?: ShelfLifeBasis;
}

interface Store {
  customers: Customer[];
  products: Product[];
  pricingAgreements: PricingAgreement[];
  promotions: Promotion[];
  batches: InventoryBatch[];
  orders: Order[];
  allocations: Allocation[];
  fulfillments: Fulfillment[];
  substitutionRequests: SubstitutionRequest[];
  warehouses: Warehouse[];
  suppliers: Supplier[];
}

const clone = <T>(x: T): T => structuredClone(x);

/**
 * In-memory "server". Single authoritative store; callers always receive COPIES,
 * so a component can never mutate shared state by accident.
 *
 * LIMITATION (put in README): a single JS thread cannot model real multi-process
 * transactions. Conflicts are simulated deterministically via seed `simulation.serverEvents`
 * and on-demand simulated operator events.
 */
@Injectable({ providedIn: 'root' })
export class MockApiService extends FreshFlowApi {
  private data!: Store;
  private operations = new Map<string, unknown>(); // operationId -> cached result (idempotency)
  private appliedEvents = new Set<string>();
  private failNextWrite = false;
  private nextOrderSeq = 1021;
  private nextFulfillmentSeq = 100;
  private nextSubSeq = 100;

  private readMs = 300;
  private writeMs = 600;
  private conflictsEnabled = true;
  private shelfLifeBasis: ShelfLifeBasis = 'ALLOCATION_DATE';

  private readonly raw = seed as unknown as SeedData;

  constructor() {
    super();
    this.loadSeed();
  }

  // ---------- simulation switches (for the demo panel & tests) ----------

  configure(options: MockApiOptions): void {
    if (options.readMs !== undefined) this.readMs = options.readMs;
    if (options.writeMs !== undefined) this.writeMs = options.writeMs;
    if (options.enableVersionConflicts !== undefined) this.conflictsEnabled = options.enableVersionConflicts;
    if (options.shelfLifeBasis !== undefined) this.shelfLifeBasis = options.shelfLifeBasis;
  }

  /** The next write (once) fails with NETWORK and changes nothing. */
  failNextWriteOnce(): void {
    this.failNextWrite = true;
  }

  /** Simulates another operator allocating stock on a batch behind the UI's back. */
  simulateConcurrentAllocation(batchId: string, qty = SIMULATED_CONCURRENT_QTY): ApiResult<InventoryBatch> {
    const batch = this.data.batches.find((b) => b.id === batchId);
    if (!batch) return fail('NOT_FOUND', `Batch ${batchId} not found`);
    const take = Math.min(qty, availableQty(batch));
    batch.allocatedQty += take;
    batch.version += 1;
    this.appliedEvents.add(`MANUAL-${batchId}-v${batch.version}`);
    return ok(clone(batch));
  }

  async getSimulationStatus(): Promise<ApiResult<SimulationStatusSnapshot>> {
    return ok({
      readMs: this.readMs,
      writeMs: this.writeMs,
      enableVersionConflicts: this.conflictsEnabled,
      shelfLifeBasis: this.shelfLifeBasis,
      failNextWriteArmed: this.failNextWrite,
      appliedEventIds: [...this.appliedEvents],
    });
  }

  // ---------- reads ----------

  async getCatalog(): Promise<ApiResult<ReferenceCatalog>> {
    await this.wait(this.readMs);
    return ok(
      clone({
        meta: this.raw.meta,
        products: this.data.products,
        pricingAgreements: this.data.pricingAgreements,
        promotions: this.data.promotions,
        warehouses: this.data.warehouses,
        suppliers: this.data.suppliers,
      }),
    );
  }

  async getOrders(filter?: OrderFilter): Promise<ApiResult<Order[]>> {
    await this.wait(this.readMs);
    const search = filter?.search?.trim().toLowerCase();
    const result = this.data.orders.filter((o) => {
      if (filter?.status && o.status !== filter.status) return false;
      if (filter?.customerId && o.customerId !== filter.customerId) return false;
      if (search) {
        const customerName = this.customer(o.customerId)?.name.toLowerCase() ?? '';
        if (!o.id.toLowerCase().includes(search) && !customerName.includes(search)) return false;
      }
      return true;
    });
    return ok(clone(result));
  }

  async getOrderById(id: string): Promise<ApiResult<OrderDetails>> {
    await this.wait(this.readMs);
    const order = this.data.orders.find((o) => o.id === id);
    if (!order) return fail('NOT_FOUND', `Order ${id} not found`);
    const customer = this.customer(order.customerId);
    if (!customer) return fail('NOT_FOUND', `Customer ${order.customerId} not found`);
    return ok(
      clone({
        order,
        customer,
        allocations: this.data.allocations.filter((a) => a.orderId === id),
        fulfillments: this.data.fulfillments.filter((f) => f.orderId === id),
        substitutions: this.data.substitutionRequests.filter((s) => s.orderId === id),
      }),
    );
  }

  async getCustomers(): Promise<ApiResult<Customer[]>> {
    await this.wait(this.readMs);
    return ok(clone(this.data.customers));
  }

  async getInventory(): Promise<ApiResult<InventoryBatch[]>> {
    await this.wait(this.readMs);
    return ok(clone(this.data.batches));
  }

  async getBatchesForProduct(productId: string): Promise<ApiResult<InventoryBatch[]>> {
    await this.wait(this.readMs);
    return ok(clone(this.data.batches.filter((b) => b.productId === productId)));
  }

  async getAllocations(orderId?: string): Promise<ApiResult<Allocation[]>> {
    await this.wait(this.readMs);
    const list = orderId ? this.data.allocations.filter((a) => a.orderId === orderId) : this.data.allocations;
    return ok(clone(list));
  }

  async getFulfillments(orderId?: string): Promise<ApiResult<Fulfillment[]>> {
    await this.wait(this.readMs);
    const list = orderId ? this.data.fulfillments.filter((f) => f.orderId === orderId) : this.data.fulfillments;
    return ok(clone(list));
  }

  async getSubstitutionRequests(orderId?: string): Promise<ApiResult<SubstitutionRequest[]>> {
    await this.wait(this.readMs);
    const list = orderId
      ? this.data.substitutionRequests.filter((s) => s.orderId === orderId)
      : this.data.substitutionRequests;
    return ok(clone(list));
  }

  // ---------- writes ----------

  async createOrder(cmd: CreateOrderCommand): Promise<ApiResult<Order>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<Order>(cmd.operationId);
    if (previous) return ok(clone(previous));

    if (!cmd.operationId || !cmd.customerId || !cmd.requestedDeliveryDate || !cmd.items?.length) {
      return fail('VALIDATION', 'customerId, requestedDeliveryDate, items, and operationId are required');
    }

    const customer = this.customer(cmd.customerId);
    if (!customer) return fail('NOT_FOUND', `Customer ${cmd.customerId} not found`);

    const referenceDate = this.raw.meta.asOf.slice(0, 10);
    const seenProducts = new Set<string>();
    const items: Order['items'] = [];

    for (let idx = 0; idx < cmd.items.length; idx++) {
      const req = cmd.items[idx];
      if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
        return fail('VALIDATION', 'Each order line quantity must be a positive whole number');
      }
      if (seenProducts.has(req.productId)) {
        return fail('VALIDATION', `Duplicate product ${req.productId} in order lines`);
      }
      seenProducts.add(req.productId);

      const product = this.data.products.find((p) => p.id === req.productId && p.active);
      if (!product) return fail('NOT_FOUND', `Active product ${req.productId} not found`);

      const price = resolveUnitPrice({
        product,
        customer,
        agreements: this.data.pricingAgreements,
        promotions: this.data.promotions,
        asOfDate: referenceDate,
      });

      const lineItem = {
        id: `OI-${this.nextOrderSeq}-${idx + 1}`,
        productId: product.id,
        requestedQty: req.quantity,
        unitPriceSnapshot: price.unitPrice,
      };

      if (!cmd.allowInsufficientStock) {
        const plan = planFefoAllocation({
          batches: this.data.batches,
          customer,
          item: lineItem,
          alreadyAllocatedQty: 0,
          ctx: {
            deliveryDate: cmd.requestedDeliveryDate,
            referenceDate,
            basis: this.shelfLifeBasis,
          },
        });
        if (plan.shortfallQty > 0) {
          return fail(
            'INSUFFICIENT_STOCK',
            `Insufficient eligible inventory for ${product.name}: need ${req.quantity}, only ${plan.totalEligibleAvailable} eligible (${plan.totalPhysicalAvailable} physical).`,
            plan,
          );
        }
      }

      items.push(lineItem);
    }

    const creditReservation = roundCurrency(items.reduce((s, i) => s + i.requestedQty * i.unitPriceSnapshot, 0));
    const creditCheck = validateCreditForAmount(customer, this.data.orders, creditReservation);
    if (!creditCheck.allowed) {
      return fail(creditCheck.code!, creditCheck.message!, creditCheck);
    }

    const order: Order = {
      id: `ORD-${this.nextOrderSeq++}`,
      customerId: customer.id,
      createdAt: this.raw.meta.asOf,
      requestedDeliveryDate: cmd.requestedDeliveryDate,
      status: 'PENDING_REVIEW',
      items,
      creditReservation,
      version: 1,
    };
    this.data.orders.unshift(order);
    this.operations.set(cmd.operationId, clone(order));
    return ok(clone(order));
  }

  async cancelOrder(cmd: CancelOrderCommand): Promise<ApiResult<Order>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<Order>(cmd.operationId);
    if (previous) return ok(clone(previous));

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    if (!order) return fail('NOT_FOUND', `Order ${cmd.orderId} not found`);
    if (order.status === 'FULFILLED' || order.status === 'CANCELLED') {
      return fail('VALIDATION', `Cannot cancel order in status ${order.status}`);
    }
    if (cmd.expectedOrderVersion !== order.version) {
      return fail('VERSION_CONFLICT', `Order ${order.id} changed since you read it.`, { currentOrder: clone(order) });
    }

    // Release any session allocations back to batches
    const orderAllocations = this.data.allocations.filter((a) => a.orderId === order.id);
    for (const alloc of orderAllocations) {
      const batch = this.data.batches.find((b) => b.id === alloc.batchId);
      if (batch) {
        batch.allocatedQty = Math.max(0, batch.allocatedQty - alloc.quantity);
        batch.version += 1;
      }
    }
    this.data.allocations = this.data.allocations.filter((a) => a.orderId !== order.id);

    order.status = 'CANCELLED';
    order.creditReservation = 0;
    order.version += 1;
    this.operations.set(cmd.operationId, clone(order));
    return ok(clone(order));
  }

  async allocate(cmd: AllocationCommand): Promise<ApiResult<AllocationResult>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    // Idempotency: same operationId => return the original result, do NOT allocate again.
    const previous = this.getCachedOp<AllocationResult>(cmd.operationId);
    if (previous) return ok(clone(previous));

    if (!cmd.operationId || !Number.isInteger(cmd.quantity) || cmd.quantity <= 0) {
      return fail('VALIDATION', 'quantity must be a positive whole number and operationId is required');
    }

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    const item = order?.items.find((i) => i.id === cmd.orderItemId);
    const batch = this.data.batches.find((b) => b.id === cmd.batchId);
    if (!order || !item) return fail('NOT_FOUND', `Order line ${cmd.orderId}/${cmd.orderItemId} not found`);
    if (!batch) return fail('NOT_FOUND', `Batch ${cmd.batchId} not found`);
    if (order.status === 'CANCELLED' || order.status === 'FULFILLED') {
      return fail('VALIDATION', `Cannot allocate to order in status ${order.status}`);
    }

    const customer = this.customer(order.customerId)!;
    const creditCheck = validateCreditForAllocation(customer, this.data.orders, order);
    if (!creditCheck.allowed) {
      return fail(creditCheck.code!, creditCheck.message!, creditCheck);
    }

    if (batch.productId !== item.productId) {
      return fail('VALIDATION', `Batch ${batch.id} is ${batch.productId}, but the line needs ${item.productId}`);
    }

    const eligibility = evaluateBatch(batch, customer, {
      deliveryDate: order.requestedDeliveryDate,
      referenceDate: this.raw.meta.asOf.slice(0, 10),
      basis: this.shelfLifeBasis,
    });
    // NO_AVAILABLE_QTY is reported below as INSUFFICIENT_STOCK, which is clearer for the user.
    if (!eligibility.eligible && eligibility.reason !== 'NO_AVAILABLE_QTY') {
      return fail('BATCH_INELIGIBLE', `Batch ${batch.id} is not eligible: ${eligibility.reason}`, eligibility);
    }

    // Simulated "other operator" hits the conflict batch BEFORE our write lands.
    this.applyPendingServerEvents(batch);

    if (cmd.expectedBatchVersion !== batch.version) {
      return fail('VERSION_CONFLICT', `Batch ${batch.id} changed since you read it. Review and retry.`, {
        currentBatch: clone(batch),
        availableQty: availableQty(batch),
      });
    }

    const alreadyAllocated = this.data.allocations
      .filter((a) => a.orderItemId === item.id && a.orderId === order.id)
      .reduce((sum, a) => sum + a.quantity, 0);
    const alreadyFulfilled = item.fulfilledQty ?? 0;
    if (alreadyAllocated + alreadyFulfilled + cmd.quantity > item.requestedQty) {
      return fail(
        'VALIDATION',
        `Would exceed requested quantity (${item.requestedQty}). Fulfilled: ${alreadyFulfilled}, Allocated: ${alreadyAllocated}`,
      );
    }

    const available = availableQty(batch);
    if (cmd.quantity > available) {
      return fail('INSUFFICIENT_STOCK', `Only ${available} available in ${batch.id}`, { availableQty: available });
    }

    // ----- commit (all-or-nothing, nothing above mutated anything) -----
    batch.allocatedQty += cmd.quantity;
    batch.version += 1;
    const existing = this.data.allocations.find(
      (a) => a.orderId === order.id && a.orderItemId === item.id && a.batchId === batch.id,
    );
    if (existing) existing.quantity += cmd.quantity;
    else this.data.allocations.push({ orderId: order.id, orderItemId: item.id, batchId: batch.id, quantity: cmd.quantity });

    this.recomputeOrderStatus(order);
    order.version += 1;

    const result: AllocationResult = {
      orderId: order.id,
      orderItemId: item.id,
      batchId: batch.id,
      allocatedQuantity: cmd.quantity,
      batchAvailableQuantity: availableQty(batch),
      newBatchVersion: batch.version,
    };
    this.operations.set(cmd.operationId, clone(result));
    return ok(clone(result));
  }

  async releaseAllocation(cmd: ReleaseAllocationCommand): Promise<ApiResult<AllocationResult>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<AllocationResult>(cmd.operationId);
    if (previous) return ok(clone(previous));

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    const batch = this.data.batches.find((b) => b.id === cmd.batchId);
    const allocation = this.data.allocations.find(
      (a) => a.orderId === cmd.orderId && a.orderItemId === cmd.orderItemId && a.batchId === cmd.batchId,
    );
    if (!order || !batch || !allocation) return fail('NOT_FOUND', 'Allocation not found');
    if (!Number.isInteger(cmd.quantity) || cmd.quantity <= 0 || cmd.quantity > allocation.quantity) {
      return fail('VALIDATION', `You can release between 1 and ${allocation.quantity}`);
    }
    if (cmd.expectedBatchVersion !== batch.version) {
      return fail('VERSION_CONFLICT', `Batch ${batch.id} changed since you read it.`, { currentBatch: clone(batch) });
    }

    batch.allocatedQty -= cmd.quantity;
    batch.version += 1;
    allocation.quantity -= cmd.quantity;
    if (allocation.quantity === 0) this.data.allocations = this.data.allocations.filter((a) => a !== allocation);

    this.recomputeOrderStatus(order);
    order.version += 1;

    const result: AllocationResult = {
      orderId: cmd.orderId,
      orderItemId: cmd.orderItemId,
      batchId: batch.id,
      allocatedQuantity: -cmd.quantity,
      batchAvailableQuantity: availableQty(batch),
      newBatchVersion: batch.version,
    };
    this.operations.set(cmd.operationId, clone(result));
    return ok(clone(result));
  }

  async dispatchFulfillment(cmd: DispatchFulfillmentCommand): Promise<ApiResult<Fulfillment>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<Fulfillment>(cmd.operationId);
    if (previous) return ok(clone(previous));

    if (!cmd.operationId || !cmd.items?.length) {
      return fail('VALIDATION', 'At least one fulfillment item and operationId are required');
    }

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    if (!order) return fail('NOT_FOUND', `Order ${cmd.orderId} not found`);
    if (order.status === 'ON_HOLD' || order.status === 'CANCELLED' || order.status === 'FULFILLED') {
      return fail('VALIDATION', `Cannot dispatch order in status ${order.status}`);
    }
    if (cmd.expectedOrderVersion !== order.version) {
      return fail('VERSION_CONFLICT', `Order ${order.id} changed since you read it.`, { currentOrder: clone(order) });
    }

    const customer = this.customer(order.customerId)!;
    if (customer.status === 'ON_HOLD') {
      return fail('ACCOUNT_ON_HOLD', `${customer.name} is on hold. Dispatch is blocked.`);
    }

    const orderSessionAllocs = this.data.allocations.filter((a) => a.orderId === order.id);
    const isLegacyPreAllocated = order.status === 'ALLOCATED' && orderSessionAllocs.length === 0;

    // Validate all requested dispatch lines before mutating anything
    for (const req of cmd.items) {
      if (!Number.isInteger(req.quantity) || req.quantity <= 0) {
        return fail('VALIDATION', 'Dispatch quantity must be a positive whole number');
      }
      const line = order.items.find((i) => i.id === req.orderItemId);
      if (!line) return fail('NOT_FOUND', `Order item ${req.orderItemId} not found`);
      const remainingToFulfill = line.requestedQty - (line.fulfilledQty ?? 0);
      if (req.quantity > remainingToFulfill) {
        return fail('VALIDATION', `Cannot dispatch ${req.quantity} for ${line.id}; only ${remainingToFulfill} remaining.`);
      }
      if (!isLegacyPreAllocated) {
        const lineAlloc = orderSessionAllocs
          .filter((a) => a.orderItemId === line.id)
          .reduce((s, a) => s + a.quantity, 0);
        if (req.quantity > lineAlloc) {
          return fail(
            'VALIDATION',
            `Cannot dispatch ${req.quantity} for ${line.id}; only ${lineAlloc} currently allocated.`,
          );
        }
      }
    }

    // Apply mutations atomically
    let shippedValue = 0;
    const dispatchedItems: Fulfillment['items'] = [];

    for (const req of cmd.items) {
      const line = order.items.find((i) => i.id === req.orderItemId)!;
      line.fulfilledQty = (line.fulfilledQty ?? 0) + req.quantity;
      shippedValue += req.quantity * line.unitPriceSnapshot;

      if (!isLegacyPreAllocated) {
        let toConsume = req.quantity;
        const lineAllocs = this.data.allocations.filter(
          (a) => a.orderId === order.id && a.orderItemId === line.id,
        );
        for (const alloc of lineAllocs) {
          if (toConsume <= 0) break;
          const take = Math.min(toConsume, alloc.quantity);
          alloc.quantity -= take;
          toConsume -= take;
          const batch = this.data.batches.find((b) => b.id === alloc.batchId);
          if (batch) {
            batch.receivedQty = Math.max(0, batch.receivedQty - take);
            batch.allocatedQty = Math.max(0, batch.allocatedQty - take);
            batch.version += 1;
          }
        }
        this.data.allocations = this.data.allocations.filter((a) => a.quantity > 0);
      }

      dispatchedItems.push({
        orderItemId: line.id,
        productId: line.productId,
        qty: req.quantity,
      });
    }

    shippedValue = roundCurrency(shippedValue);
    order.creditReservation = roundCurrency(Math.max(0, order.creditReservation - shippedValue));
    customer.outstandingBalance = roundCurrency(customer.outstandingBalance + shippedValue);

    const existingShipments = this.data.fulfillments.filter((f) => f.orderId === order.id);
    const nextShipmentNo = existingShipments.reduce((m, f) => Math.max(m, f.shipmentNo), 0) + 1;
    const fulfillment: Fulfillment = {
      id: `FUL-${this.nextFulfillmentSeq++}`,
      orderId: order.id,
      shipmentNo: nextShipmentNo,
      status: 'DISPATCHED',
      dispatchedAt: this.raw.meta.asOf,
      items: dispatchedItems,
    };
    this.data.fulfillments.push(fulfillment);

    this.recomputeOrderStatus(order, true);
    order.version += 1;

    this.operations.set(cmd.operationId, clone(fulfillment));
    return ok(clone(fulfillment));
  }

  async proposeSubstitution(cmd: ProposeSubstitutionCommand): Promise<ApiResult<SubstitutionRequest>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<SubstitutionRequest>(cmd.operationId);
    if (previous) return ok(clone(previous));

    if (!cmd.operationId || !Number.isInteger(cmd.proposedQty) || cmd.proposedQty <= 0) {
      return fail('VALIDATION', 'proposedQty must be a positive whole number and operationId is required');
    }

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    const item = order?.items.find((i) => i.id === cmd.orderItemId);
    if (!order || !item) return fail('NOT_FOUND', `Order line ${cmd.orderId}/${cmd.orderItemId} not found`);
    if (item.productId === cmd.proposedProductId) {
      return fail('VALIDATION', 'Proposed product must differ from current line product');
    }

    const customer = this.customer(order.customerId)!;
    const proposedProduct = this.data.products.find((p) => p.id === cmd.proposedProductId && p.active);
    if (!proposedProduct) return fail('NOT_FOUND', `Active product ${cmd.proposedProductId} not found`);

    const price = resolveUnitPrice({
      product: proposedProduct,
      customer,
      agreements: this.data.pricingAgreements,
      promotions: this.data.promotions,
      asOfDate: this.raw.meta.asOf.slice(0, 10),
    });

    const sub: SubstitutionRequest = {
      id: `SUB-${this.nextSubSeq++}`,
      orderId: order.id,
      orderItemId: item.id,
      requestedProductId: item.productId,
      proposedProductId: proposedProduct.id,
      requestedQty: Math.max(1, item.requestedQty - (item.fulfilledQty ?? 0)),
      proposedQty: cmd.proposedQty,
      status: 'PENDING_CUSTOMER_APPROVAL',
      proposedUnitPrice: price.unitPrice,
      reason: cmd.reason,
    };
    this.data.substitutionRequests.push(sub);
    this.operations.set(cmd.operationId, clone(sub));
    return ok(clone(sub));
  }

  async respondToSubstitution(cmd: RespondSubstitutionCommand): Promise<ApiResult<SubstitutionRequest>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<SubstitutionRequest>(cmd.operationId);
    if (previous) return ok(clone(previous));

    const sub = this.data.substitutionRequests.find((s) => s.id === cmd.substitutionId);
    if (!sub) return fail('NOT_FOUND', `Substitution request ${cmd.substitutionId} not found`);
    if (sub.status !== 'PENDING_CUSTOMER_APPROVAL') {
      return fail('VALIDATION', `Substitution ${sub.id} is already ${sub.status}`);
    }

    const order = this.data.orders.find((o) => o.id === sub.orderId);
    const item = order?.items.find((i) => i.id === sub.orderItemId);
    if (!order || !item) return fail('NOT_FOUND', `Order line ${sub.orderId}/${sub.orderItemId} not found`);
    if (cmd.expectedOrderVersion !== order.version) {
      return fail('VERSION_CONFLICT', `Order ${order.id} changed since you read it.`, { currentOrder: clone(order) });
    }

    if (cmd.decision === 'REJECT') {
      sub.status = 'REJECTED';
      sub.respondedAt = this.raw.meta.asOf;
      order.version += 1;
      this.operations.set(cmd.operationId, clone(sub));
      return ok(clone(sub));
    }

    const customer = this.customer(order.customerId)!;
    const oldRemainingValue = roundCurrency(
      Math.max(0, item.requestedQty - (item.fulfilledQty ?? 0)) * item.unitPriceSnapshot,
    );
    const newRemainingValue = roundCurrency(sub.proposedQty * sub.proposedUnitPrice);
    const delta = roundCurrency(newRemainingValue - oldRemainingValue);

    if (delta > 0) {
      const creditCheck = validateCreditForAmount(customer, this.data.orders, delta);
      if (!creditCheck.allowed) {
        return fail(creditCheck.code!, creditCheck.message!, creditCheck);
      }
    }

    // Release any existing session allocations on the original product line
    const oldAllocs = this.data.allocations.filter((a) => a.orderId === order.id && a.orderItemId === item.id);
    for (const alloc of oldAllocs) {
      const batch = this.data.batches.find((b) => b.id === alloc.batchId);
      if (batch) {
        batch.allocatedQty = Math.max(0, batch.allocatedQty - alloc.quantity);
        batch.version += 1;
      }
    }
    this.data.allocations = this.data.allocations.filter(
      (a) => !(a.orderId === order.id && a.orderItemId === item.id),
    );

    item.substitutedFromProductId = item.productId;
    item.originalRequestedQty = item.originalRequestedQty ?? item.requestedQty;
    item.originalUnitPriceSnapshot = item.originalUnitPriceSnapshot ?? item.unitPriceSnapshot;
    item.productId = sub.proposedProductId;
    item.requestedQty = (item.fulfilledQty ?? 0) + sub.proposedQty;
    item.unitPriceSnapshot = sub.proposedUnitPrice;
    order.creditReservation = roundCurrency(Math.max(0, order.creditReservation + delta));
    sub.status = 'APPROVED';
    sub.respondedAt = this.raw.meta.asOf;

    this.recomputeOrderStatus(order);
    order.version += 1;

    this.operations.set(cmd.operationId, clone(sub));
    return ok(clone(sub));
  }

  async updateBatchStatus(cmd: UpdateBatchStatusCommand): Promise<ApiResult<InventoryBatch>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<InventoryBatch>(cmd.operationId);
    if (previous) return ok(clone(previous));

    const batch = this.data.batches.find((b) => b.id === cmd.batchId);
    if (!batch) return fail('NOT_FOUND', `Batch ${cmd.batchId} not found`);
    if (cmd.expectedBatchVersion !== batch.version) {
      return fail('VERSION_CONFLICT', `Batch ${batch.id} changed since you read it.`, { currentBatch: clone(batch) });
    }

    batch.status = cmd.status;
    batch.version += 1;
    this.operations.set(cmd.operationId, clone(batch));
    return ok(clone(batch));
  }

  async updateCustomerStatus(cmd: UpdateCustomerStatusCommand): Promise<ApiResult<Customer>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<Customer>(cmd.operationId);
    if (previous) return ok(clone(previous));

    const customer = this.customer(cmd.customerId);
    if (!customer) return fail('NOT_FOUND', `Customer ${cmd.customerId} not found`);

    customer.status = cmd.status;
    this.operations.set(cmd.operationId, clone(customer));
    return ok(clone(customer));
  }

  async recordCustomerPayment(customerId: string, amount: number, operationId: string): Promise<ApiResult<Customer>> {
    await this.wait(this.writeMs);
    if (this.consumeFailNextWrite()) return fail('NETWORK', 'Simulated network failure. Nothing was changed.');

    const previous = this.getCachedOp<Customer>(operationId);
    if (previous) return ok(clone(previous));

    if (!operationId || typeof amount !== 'number' || amount <= 0) {
      return fail('VALIDATION', 'Payment amount must be greater than zero');
    }
    const customer = this.customer(customerId);
    if (!customer) return fail('NOT_FOUND', `Customer ${customerId} not found`);

    customer.outstandingBalance = roundCurrency(Math.max(0, customer.outstandingBalance - amount));
    if (customer.status === 'ON_HOLD') {
      const exposure = evaluateCreditExposure(customer, this.data.orders);
      if (!exposure.overLimit) {
        customer.status = 'ACTIVE';
      }
    }
    this.operations.set(operationId, clone(customer));
    return ok(clone(customer));
  }

  async reset(): Promise<ApiResult<void>> {
    await this.wait(this.writeMs);
    this.loadSeed();
    return ok(undefined);
  }

  // ---------- internals ----------

  private loadSeed(): void {
    const fresh = clone(this.raw);
    this.data = {
      customers: fresh.customers,
      products: fresh.products,
      pricingAgreements: fresh.pricingAgreements,
      promotions: fresh.promotions,
      batches: fresh.inventoryBatches,
      orders: fresh.orders,
      allocations: [],
      fulfillments: fresh.fulfillments,
      substitutionRequests: fresh.substitutionRequests,
      warehouses: fresh.warehouses,
      suppliers: fresh.suppliers,
    };
    this.operations.clear();
    this.appliedEvents.clear();
    this.failNextWrite = false;
    this.nextOrderSeq = 1021;
    this.nextFulfillmentSeq = 100;
    this.nextSubSeq = 100;
  }

  private getCachedOp<T>(operationId: string): T | undefined {
    return this.operations.get(operationId) as T | undefined;
  }

  private consumeFailNextWrite(): boolean {
    if (!this.failNextWrite) return false;
    this.failNextWrite = false;
    return true;
  }

  private customer(id: string): Customer | undefined {
    return this.data.customers.find((c) => c.id === id);
  }

  private recomputeOrderStatus(order: Order, afterDispatch = false): void {
    if (order.status === 'ON_HOLD' || order.status === 'CANCELLED') return;

    const totalRequested = order.items.reduce((s, i) => s + i.requestedQty, 0);
    const totalFulfilled = order.items.reduce((s, i) => s + (i.fulfilledQty ?? 0), 0);
    const totalSessionAlloc = this.data.allocations
      .filter((a) => a.orderId === order.id)
      .reduce((s, a) => s + a.quantity, 0);

    if (totalFulfilled >= totalRequested) {
      order.status = 'FULFILLED';
    } else if (totalFulfilled > 0) {
      order.status = 'PARTIALLY_FULFILLED';
    } else if (!afterDispatch && totalSessionAlloc >= totalRequested) {
      order.status = 'ALLOCATED';
    } else {
      order.status = 'PENDING_REVIEW';
    }
  }

  private applyPendingServerEvents(batch: InventoryBatch): void {
    const sim = this.raw.simulation;
    if (!this.conflictsEnabled || !sim.enableVersionConflicts) return;
    if (!sim.conflictBatchIds.includes(batch.id)) return;
    for (const event of sim.serverEvents) {
      if (event.type !== 'INVENTORY_CHANGED' || event.targetId !== batch.id) continue;
      if (this.appliedEvents.has(event.id)) continue;
      this.appliedEvents.add(event.id);
      batch.allocatedQty += Math.min(SIMULATED_CONCURRENT_QTY, availableQty(batch));
      batch.version += 1;
    }
  }

  private wait(ms: number): Promise<void> {
    return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
  }
}
