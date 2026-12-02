import { Injectable } from '@angular/core';
import seed from '../data/seed-data.json';
import { evaluateBatch, availableQty, ShelfLifeBasis } from '../domain/eligibility';
import { Allocation, Customer, InventoryBatch, Order, SeedData } from '../models/models';
import {
  AllocationCommand,
  AllocationResult,
  ApiResult,
  FreshFlowApi,
  OrderDetails,
  OrderFilter,
  ReleaseAllocationCommand,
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
  batches: InventoryBatch[];
  orders: Order[];
  allocations: Allocation[];
}

const clone = <T>(x: T): T => structuredClone(x);

/**
 * In-memory "server". Single authoritative store; callers always receive COPIES,
 * so a component can never mutate shared state by accident.
 *
 * LIMITATION (put in README): a single JS thread cannot model real multi-process
 * transactions. Conflicts are simulated deterministically via seed `simulation.serverEvents`.
 */
@Injectable({ providedIn: 'root' })
export class MockApiService extends FreshFlowApi {
  private data!: Store;
  private operations = new Map<string, AllocationResult>(); // operationId -> result (idempotency)
  private appliedEvents = new Set<string>();
  private failNextWrite = false;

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

  // ---------- reads ----------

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

  // ---------- writes ----------

  async allocate(cmd: AllocationCommand): Promise<ApiResult<AllocationResult>> {
    await this.wait(this.writeMs);

    if (this.failNextWrite) {
      this.failNextWrite = false;
      return fail('NETWORK', 'Simulated network failure. Nothing was changed.');
    }

    // Idempotency: same operationId => return the original result, do NOT allocate again.
    const previous = this.operations.get(cmd.operationId);
    if (previous) return ok(clone(previous));

    if (!cmd.operationId || !Number.isInteger(cmd.quantity) || cmd.quantity <= 0) {
      return fail('VALIDATION', 'quantity must be a positive whole number and operationId is required');
    }

    const order = this.data.orders.find((o) => o.id === cmd.orderId);
    const item = order?.items.find((i) => i.id === cmd.orderItemId);
    const batch = this.data.batches.find((b) => b.id === cmd.batchId);
    if (!order || !item) return fail('NOT_FOUND', `Order line ${cmd.orderId}/${cmd.orderItemId} not found`);
    if (!batch) return fail('NOT_FOUND', `Batch ${cmd.batchId} not found`);
    const customer = this.customer(order.customerId)!;

    if (customer.status === 'ON_HOLD') {
      return fail('ACCOUNT_ON_HOLD', `${customer.name} is on hold. Allocation is blocked.`);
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
    if (alreadyAllocated + cmd.quantity > item.requestedQty) {
      return fail('VALIDATION', `Would exceed requested quantity (${item.requestedQty}). Already allocated: ${alreadyAllocated}`);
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

    const result: AllocationResult = {
      orderId: order.id,
      orderItemId: item.id,
      batchId: batch.id,
      allocatedQuantity: cmd.quantity,
      batchAvailableQuantity: availableQty(batch),
      newBatchVersion: batch.version,
    };
    this.operations.set(cmd.operationId, result);
    return ok(clone(result));
  }

  async releaseAllocation(cmd: ReleaseAllocationCommand): Promise<ApiResult<AllocationResult>> {
    await this.wait(this.writeMs);

    if (this.failNextWrite) {
      this.failNextWrite = false;
      return fail('NETWORK', 'Simulated network failure. Nothing was changed.');
    }
    const previous = this.operations.get(cmd.operationId);
    if (previous) return ok(clone(previous));

    const batch = this.data.batches.find((b) => b.id === cmd.batchId);
    const allocation = this.data.allocations.find(
      (a) => a.orderId === cmd.orderId && a.orderItemId === cmd.orderItemId && a.batchId === cmd.batchId,
    );
    if (!batch || !allocation) return fail('NOT_FOUND', 'Allocation not found');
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

    const result: AllocationResult = {
      orderId: cmd.orderId,
      orderItemId: cmd.orderItemId,
      batchId: batch.id,
      allocatedQuantity: -cmd.quantity,
      batchAvailableQuantity: availableQty(batch),
      newBatchVersion: batch.version,
    };
    this.operations.set(cmd.operationId, result);
    return ok(clone(result));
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
      batches: fresh.inventoryBatches,
      orders: fresh.orders,
      allocations: [],
    };
    this.operations.clear();
    this.appliedEvents.clear();
    this.failNextWrite = false;
  }

  private customer(id: string): Customer | undefined {
    return this.data.customers.find((c) => c.id === id);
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
