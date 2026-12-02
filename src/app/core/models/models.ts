// Typed shapes of seed-data.json. IDs are stable references (never rename them).

export type CustomerStatus = 'ACTIVE' | 'ON_HOLD';
export type OrderStatus =
  | 'PENDING_REVIEW'
  | 'ALLOCATED'
  | 'ON_HOLD'
  | 'PARTIALLY_FULFILLED'
  | 'FULFILLED'
  | 'CANCELLED';
export type BatchStatus = 'AVAILABLE' | 'HOLD' | 'QUARANTINE';
export type SubstitutionStatus = 'PENDING_CUSTOMER_APPROVAL' | 'APPROVED' | 'REJECTED';

export interface Customer {
  id: string;
  name: string;
  type: string;
  status: CustomerStatus;
  creditLimit: number;
  outstandingBalance: number;
  paymentTermsDays: number;
  minimumRemainingShelfLifeDays: number;
  allowContractPromotionStacking: boolean;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  category: string;
  unit: string;
  basePrice: number;
  active: boolean;
  substitutableWith: string[];
}

export interface PricingAgreement {
  id: string;
  customerId: string;
  productId: string;
  unitPrice: number;
  validFrom: string; // YYYY-MM-DD
  validTo: string;
  priority: number;
  allowPromotionStacking: boolean;
}

export interface Promotion {
  id: string;
  productId: string;
  discountPercent: number;
  validFrom: string;
  validTo: string;
  active: boolean;
}

export interface InventoryBatch {
  id: string;
  productId: string;
  supplierId: string;
  warehouseId: string;
  receivedQty: number;
  allocatedQty: number;
  expiryDate: string; // YYYY-MM-DD
  receivedDate: string;
  status: BatchStatus;
  version: number;
}

export interface OrderItem {
  id: string;
  productId: string;
  requestedQty: number;
  fulfilledQty?: number;
  unitPriceSnapshot: number; // price at order creation; never recompute from the catalog
  substitutedFromProductId?: string;
  originalRequestedQty?: number;
  originalUnitPriceSnapshot?: number;
}

export interface Order {
  id: string;
  customerId: string;
  createdAt: string;
  requestedDeliveryDate: string; // YYYY-MM-DD
  status: OrderStatus;
  items: OrderItem[];
  creditReservation: number;
  version: number;
}

export interface FulfillmentItem {
  orderItemId: string;
  productId: string;
  qty: number;
}

export interface Fulfillment {
  id: string;
  orderId: string;
  shipmentNo: number;
  status: string;
  dispatchedAt: string;
  items: FulfillmentItem[];
}

export interface SubstitutionRequest {
  id: string;
  orderId: string;
  orderItemId: string;
  requestedProductId: string;
  proposedProductId: string;
  requestedQty: number;
  proposedQty: number;
  status: SubstitutionStatus;
  proposedUnitPrice: number;
  reason?: string;
  respondedAt?: string;
}

export interface Warehouse {
  id: string;
  name: string;
}
export interface Supplier {
  id: string;
  name: string;
}

export interface SimulationSettings {
  latencyMs: { readMin: number; readMax: number; writeMin: number; writeMax: number };
  enableVersionConflicts: boolean;
  enableRandomFailures: boolean;
  conflictBatchIds: string[];
  serverEvents: { id: string; type: string; targetId: string; at: string; description: string }[];
}

export interface SeedData {
  meta: { datasetVersion: string; currency: string; timezone: string; asOf: string; notes: string };
  customers: Customer[];
  products: Product[];
  pricingAgreements: PricingAgreement[];
  promotions: Promotion[];
  inventoryBatches: InventoryBatch[];
  orders: Order[];
  fulfillments: Fulfillment[];
  substitutionRequests: SubstitutionRequest[];
  warehouses: Warehouse[];
  suppliers: Supplier[];
  simulation: SimulationSettings;
}

/** Which order line is served from which batch. NOT in the seed: the mock store creates these. */
export interface Allocation {
  orderId: string;
  orderItemId: string;
  batchId: string;
  quantity: number;
}
