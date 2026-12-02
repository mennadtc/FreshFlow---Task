import { Allocation, Customer, InventoryBatch, Order, OrderStatus } from '../models/models';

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

export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

export const ok = <T>(data: T): ApiResult<T> => ({ ok: true, data });
export const fail = (code: ApiErrorCode, message: string, details?: unknown): ApiResult<never> => ({
  ok: false,
  error: { code, message, details },
});

export interface OrderFilter {
  search?: string; // matches order id or customer name
  status?: OrderStatus;
  customerId?: string;
}

export interface OrderDetails {
  order: Order;
  customer: Customer;
  allocations: Allocation[];
}

export interface AllocationCommand {
  orderId: string;
  orderItemId: string;
  batchId: string;
  quantity: number;
  expectedBatchVersion: number; // the version the UI last read
  operationId: string; // same id twice => applied once (idempotency)
}

export interface AllocationResult {
  orderId: string;
  orderItemId: string;
  batchId: string;
  allocatedQuantity: number;
  batchAvailableQuantity: number;
  newBatchVersion: number;
}

export type ReleaseAllocationCommand = AllocationCommand;

/**
 * The ONLY thing components/facades talk to. Today it is backed by MockApiService;
 * swapping in a real HttpClient implementation would not touch any component.
 * Abstract class (not interface) so it can be used as an Angular DI token.
 */
export abstract class FreshFlowApi {
  abstract getOrders(filter?: OrderFilter): Promise<ApiResult<Order[]>>;
  abstract getOrderById(id: string): Promise<ApiResult<OrderDetails>>;
  abstract getCustomers(): Promise<ApiResult<Customer[]>>;
  abstract getInventory(): Promise<ApiResult<InventoryBatch[]>>;
  abstract getBatchesForProduct(productId: string): Promise<ApiResult<InventoryBatch[]>>;
  abstract allocate(command: AllocationCommand): Promise<ApiResult<AllocationResult>>;
  abstract releaseAllocation(command: ReleaseAllocationCommand): Promise<ApiResult<AllocationResult>>;
  abstract reset(): Promise<ApiResult<void>>;
}
