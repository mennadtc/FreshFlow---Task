# Mock API Contract — Candidate Reference

This file describes the minimum behavior expected from your mock API. It is a contract, not a required implementation or library choice.

## Design rule

Components must not read or mutate `seed-data.json` directly. Route all reads and writes through a typed service/repository boundary. Keep one authoritative in-memory store for the running application.

## Suggested TypeScript contracts

```ts
export type ApiErrorCode =
  | 'VALIDATION'
  | 'INSUFFICIENT_STOCK'
  | 'BATCH_INELIGIBLE'
  | 'CREDIT_BLOCK'
  | 'ACCOUNT_ON_HOLD'
  | 'VERSION_CONFLICT'
  | 'NOT_FOUND'
  | 'NETWORK';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details?: unknown;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };

export interface Versioned {
  version: number;
}

export interface AllocationCommand {
  orderId: string;
  orderItemId: string;
  batchId: string;
  quantity: number;
  expectedBatchVersion: number;
  operationId: string;
}

export interface AllocationResult {
  orderId: string;
  orderItemId: string;
  batchId: string;
  allocatedQuantity: number;
  batchAvailableQuantity: number;
  newBatchVersion: number;
}
```

## Minimum service surface

```ts
export interface FreshFlowApi {
  getDashboard(): Promise<ApiResult<DashboardSummary>>;
  getOrders(filter?: OrderFilter): Promise<ApiResult<Order[]>>;
  getOrderById(id: string): Promise<ApiResult<OrderDetails>>;
  getCustomers(): Promise<ApiResult<Customer[]>>;
  getInventory(): Promise<ApiResult<InventoryBatch[]>>;
  getBatchesForProduct(productId: string): Promise<ApiResult<InventoryBatch[]>>;
  allocate(command: AllocationCommand): Promise<ApiResult<AllocationResult>>;
  releaseAllocation(command: ReleaseAllocationCommand): Promise<ApiResult<void>>;
  createFulfillment(command: CreateFulfillmentCommand): Promise<ApiResult<Fulfillment>>;
  proposeSubstitution(command: SubstitutionCommand): Promise<ApiResult<SubstitutionRequest>>;
  reset(): Promise<ApiResult<void>>;
}
```

The exact DTO names and method set may differ if the behavior remains equivalent.

## Required simulation behavior

1. **Latency:** reads and writes are asynchronous. Use deterministic or configurable latency.
2. **Central store:** all features read from the same in-memory repository.
3. **Version checks:** allocation writes include the version last read by the client. If it no longer matches the current batch version, return `VERSION_CONFLICT` and current server state.
4. **Server validation:** validate quantity, batch status, stock availability and relevant business invariants inside the mock API, not only in the UI.
5. **Idempotency:** duplicate submission with the same `operationId` must not allocate twice.
6. **Failure handling:** provide a way to simulate at least one failed write and verify rollback or authoritative refresh.
7. **Reset:** evaluator must be able to reset the store to the original seed before a demo.

## Example allocation lifecycle

- UI reads batch B-001 at version 3.
- Another simulated operator allocates 10 KG; server quantity/version changes.
- Candidate submits an allocation using expected version 3.
- Mock API compares expected version with current version.
- If mismatched, return `VERSION_CONFLICT`; do not mutate stock.
- UI explains conflict, refreshes authoritative data and allows the user to review/retry.
- The UI must not silently retry the same stale command.

## Notes

- Do not model server concurrency with only a `setTimeout` in a component.
- A mock API cannot provide real multi-process transaction guarantees. Document this limitation.
- If using optimistic UI, define how rejected writes are rolled back or reconciled.
- Keep random failures disabled in normal demos. Prefer deterministic scenario switches so all five candidates can be evaluated consistently.
