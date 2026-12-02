import { Customer, InventoryBatch } from '../models/models';

/**
 * ASSUMPTION (put this in DECISIONS.md): where is "remaining shelf life" measured?
 *  - 'ALLOCATION_DATE' (default): from the business "now" (seed meta.asOf). A batch must ALSO not expire before delivery.
 *  - 'DELIVERY_DATE': stricter, measured on the requested delivery date.
 */
export type ShelfLifeBasis = 'ALLOCATION_DATE' | 'DELIVERY_DATE';

export type IneligibleReason =
  | 'BATCH_NOT_AVAILABLE'
  | 'EXPIRES_BEFORE_DELIVERY'
  | 'SHELF_LIFE_TOO_SHORT'
  | 'NO_AVAILABLE_QTY';

export interface EligibilityContext {
  deliveryDate: string; // YYYY-MM-DD
  referenceDate: string; // business "now", YYYY-MM-DD
  basis: ShelfLifeBasis;
}

export interface BatchEligibility {
  batchId: string;
  eligible: boolean;
  reason?: IneligibleReason;
  availableQty: number;
  remainingShelfLifeDays: number;
  requiredShelfLifeDays: number;
}

const toUtcMs = (iso: string): number => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
};

export const daysBetween = (fromIso: string, toIso: string): number =>
  Math.round((toUtcMs(toIso) - toUtcMs(fromIso)) / 86_400_000);

/** physical - allocated, never negative. Single source of truth for "available". */
export const availableQty = (b: Pick<InventoryBatch, 'receivedQty' | 'allocatedQty'>): number =>
  Math.max(0, b.receivedQty - b.allocatedQty);

export function evaluateBatch(
  batch: InventoryBatch,
  customer: Pick<Customer, 'minimumRemainingShelfLifeDays'>,
  ctx: EligibilityContext,
): BatchEligibility {
  const basisDate = ctx.basis === 'DELIVERY_DATE' ? ctx.deliveryDate : ctx.referenceDate;
  const remaining = daysBetween(basisDate, batch.expiryDate);
  const required = customer.minimumRemainingShelfLifeDays;
  const available = availableQty(batch);

  let reason: IneligibleReason | undefined;
  if (batch.status !== 'AVAILABLE') reason = 'BATCH_NOT_AVAILABLE';
  else if (daysBetween(ctx.deliveryDate, batch.expiryDate) < 0) reason = 'EXPIRES_BEFORE_DELIVERY';
  else if (remaining < required) reason = 'SHELF_LIFE_TOO_SHORT';
  else if (available <= 0) reason = 'NO_AVAILABLE_QTY';

  return {
    batchId: batch.id,
    eligible: reason === undefined,
    reason,
    availableQty: available,
    remainingShelfLifeDays: remaining,
    requiredShelfLifeDays: required,
  };
}

/** FEFO: first-expiry-first-out, breaking same-expiry ties by earliest receivedDate, then batch ID. */
export function rankEligibleBatches(
  batches: InventoryBatch[],
  customer: Pick<Customer, 'minimumRemainingShelfLifeDays'>,
  ctx: EligibilityContext,
): InventoryBatch[] {
  return batches
    .filter((b) => evaluateBatch(b, customer, ctx).eligible)
    .sort(
      (a, b) =>
        a.expiryDate.localeCompare(b.expiryDate) ||
        a.receivedDate.localeCompare(b.receivedDate) ||
        a.id.localeCompare(b.id),
    );
}
