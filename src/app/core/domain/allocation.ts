import { Customer, InventoryBatch, OrderItem, Product } from '../models/models';
import {
  BatchEligibility,
  EligibilityContext,
  availableQty,
  daysBetween,
  evaluateBatch,
  rankEligibleBatches,
} from './eligibility';
import { roundCurrency } from './pricing';

export interface AllocationPlanStep {
  batchId: string;
  warehouseId: string;
  expiryDate: string;
  quantity: number;
  expectedBatchVersion: number;
  remainingShelfLifeDays: number;
}

export interface AllocationPlan {
  orderItemId: string;
  productId: string;
  remainingNeeded: number;
  plannedQty: number;
  shortfallQty: number;
  totalEligibleAvailable: number;
  totalPhysicalAvailable: number;
  steps: AllocationPlanStep[];
  evaluations: BatchEligibility[];
}

export type ExpiryUrgency = 'EXPIRED' | 'CRITICAL' | 'URGENT' | 'WARNING' | 'HEALTHY';

export interface BatchExpiryStatus {
  batchId: string;
  productId: string;
  warehouseId: string;
  expiryDate: string;
  daysToExpiry: number;
  urgency: ExpiryUrgency;
  availableQty: number;
  atRiskValue: number;
}

export const remainingItemQty = (
  item: Pick<OrderItem, 'requestedQty' | 'fulfilledQty'>,
  alreadyAllocatedQty: number,
): number => Math.max(0, item.requestedQty - (item.fulfilledQty ?? 0) - alreadyAllocatedQty);

/**
 * Computes a deterministic FEFO split-allocation plan across eligible batches for a single order line.
 */
export function planFefoAllocation(params: {
  batches: InventoryBatch[];
  customer: Pick<Customer, 'minimumRemainingShelfLifeDays'>;
  item: Pick<OrderItem, 'id' | 'productId' | 'requestedQty' | 'fulfilledQty'>;
  alreadyAllocatedQty: number;
  ctx: EligibilityContext;
}): AllocationPlan {
  const { batches, customer, item, alreadyAllocatedQty, ctx } = params;
  const productBatches = batches.filter((b) => b.productId === item.productId);
  const evaluations = productBatches.map((b) => evaluateBatch(b, customer, ctx));
  const evalById = new Map(evaluations.map((e) => [e.batchId, e]));

  const totalPhysicalAvailable = productBatches.reduce((sum, b) => sum + availableQty(b), 0);
  const totalEligibleAvailable = evaluations
    .filter((e) => e.eligible)
    .reduce((sum, e) => sum + e.availableQty, 0);

  const remainingNeeded = remainingItemQty(item, alreadyAllocatedQty);
  const ranked = rankEligibleBatches(productBatches, customer, ctx);

  let remaining = remainingNeeded;
  const steps: AllocationPlanStep[] = [];
  for (const batch of ranked) {
    if (remaining <= 0) break;
    const avail = availableQty(batch);
    if (avail <= 0) continue;
    const take = Math.min(remaining, avail);
    steps.push({
      batchId: batch.id,
      warehouseId: batch.warehouseId,
      expiryDate: batch.expiryDate,
      quantity: take,
      expectedBatchVersion: batch.version,
      remainingShelfLifeDays: evalById.get(batch.id)?.remainingShelfLifeDays ?? 0,
    });
    remaining -= take;
  }

  const plannedQty = remainingNeeded - remaining;
  return {
    orderItemId: item.id,
    productId: item.productId,
    remainingNeeded,
    plannedQty,
    shortfallQty: remaining,
    totalEligibleAvailable,
    totalPhysicalAvailable,
    steps,
    evaluations,
  };
}

export function classifyBatchExpiry(
  batch: InventoryBatch,
  referenceDate: string,
  product?: Pick<Product, 'basePrice'>,
): BatchExpiryStatus {
  const daysToExpiry = daysBetween(referenceDate, batch.expiryDate);
  const avail = availableQty(batch);

  let urgency: ExpiryUrgency;
  if (daysToExpiry < 0) urgency = 'EXPIRED';
  else if (daysToExpiry <= 2) urgency = 'CRITICAL';
  else if (daysToExpiry <= 4) urgency = 'URGENT';
  else if (daysToExpiry <= 7) urgency = 'WARNING';
  else urgency = 'HEALTHY';

  return {
    batchId: batch.id,
    productId: batch.productId,
    warehouseId: batch.warehouseId,
    expiryDate: batch.expiryDate,
    daysToExpiry,
    urgency,
    availableQty: avail,
    atRiskValue: product ? roundCurrency(avail * product.basePrice) : 0,
  };
}
