import {
  Allocation,
  BatchStatus,
  Customer,
  CustomerStatus,
  Fulfillment,
  InventoryBatch,
  Order,
  OrderStatus,
  PricingAgreement,
  Product,
  Promotion,
  SeedData,
  SubstitutionRequest,
  Supplier,
  Warehouse,
} from '../models/models';
import { ShelfLifeBasis } from '../domain/eligibility';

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
  fulfillments: Fulfillment[];
  substitutions: SubstitutionRequest[];
}

export interface ReferenceCatalog {
  meta: SeedData['meta'];
  products: Product[];
  pricingAgreements: PricingAgreement[];
  promotions: Promotion[];
  warehouses: Warehouse[];
  suppliers: Supplier[];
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

export interface CreateOrderCommand {
  customerId: string;
  requestedDeliveryDate: string;
  items: { productId: string; quantity: number }[];
  allowInsufficientStock?: boolean;
  operationId: string;
}

export interface DispatchFulfillmentCommand {
  orderId: string;
  expectedOrderVersion: number;
  items: { orderItemId: string; quantity: number }[];
  operationId: string;
}

export interface ProposeSubstitutionCommand {
  orderId: string;
  orderItemId: string;
  proposedProductId: string;
  proposedQty: number;
  reason?: string;
  operationId: string;
}

export interface RespondSubstitutionCommand {
  substitutionId: string;
  decision: 'APPROVE' | 'REJECT';
  expectedOrderVersion: number;
  operationId: string;
}

export interface UpdateBatchStatusCommand {
  batchId: string;
  status: BatchStatus;
  expectedBatchVersion: number;
  operationId: string;
}

export interface CancelOrderCommand {
  orderId: string;
  expectedOrderVersion: number;
  operationId: string;
}

export interface UpdateCustomerStatusCommand {
  customerId: string;
  status: CustomerStatus;
  operationId: string;
}

export interface SimulationStatusSnapshot {
  readMs: number;
  writeMs: number;
  enableVersionConflicts: boolean;
  shelfLifeBasis: ShelfLifeBasis;
  failNextWriteArmed: boolean;
  appliedEventIds: string[];
}

/**
 * The ONLY thing components/facades talk to. Today it is backed by MockApiService;
 * swapping in a real HttpClient implementation would not touch any component.
 * Abstract class (not interface) so it can be used as an Angular DI token.
 */
export abstract class FreshFlowApi {
  abstract getCatalog(): Promise<ApiResult<ReferenceCatalog>>;
  abstract getOrders(filter?: OrderFilter): Promise<ApiResult<Order[]>>;
  abstract getOrderById(id: string): Promise<ApiResult<OrderDetails>>;
  abstract getCustomers(): Promise<ApiResult<Customer[]>>;
  abstract getInventory(): Promise<ApiResult<InventoryBatch[]>>;
  abstract getBatchesForProduct(productId: string): Promise<ApiResult<InventoryBatch[]>>;
  abstract getAllocations(orderId?: string): Promise<ApiResult<Allocation[]>>;
  abstract getFulfillments(orderId?: string): Promise<ApiResult<Fulfillment[]>>;
  abstract getSubstitutionRequests(orderId?: string): Promise<ApiResult<SubstitutionRequest[]>>;

  abstract createOrder(command: CreateOrderCommand): Promise<ApiResult<Order>>;
  abstract cancelOrder(command: CancelOrderCommand): Promise<ApiResult<Order>>;
  abstract allocate(command: AllocationCommand): Promise<ApiResult<AllocationResult>>;
  abstract releaseAllocation(command: ReleaseAllocationCommand): Promise<ApiResult<AllocationResult>>;
  abstract dispatchFulfillment(command: DispatchFulfillmentCommand): Promise<ApiResult<Fulfillment>>;
  abstract proposeSubstitution(command: ProposeSubstitutionCommand): Promise<ApiResult<SubstitutionRequest>>;
  abstract respondToSubstitution(command: RespondSubstitutionCommand): Promise<ApiResult<SubstitutionRequest>>;
  abstract updateBatchStatus(command: UpdateBatchStatusCommand): Promise<ApiResult<InventoryBatch>>;
  abstract updateCustomerStatus(command: UpdateCustomerStatusCommand): Promise<ApiResult<Customer>>;
  abstract recordCustomerPayment(customerId: string, amount: number, operationId: string): Promise<ApiResult<Customer>>;

  abstract getSimulationStatus(): Promise<ApiResult<SimulationStatusSnapshot>>;
  abstract reset(): Promise<ApiResult<void>>;
}
