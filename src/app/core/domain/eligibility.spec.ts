import { daysBetween, evaluateBatch, rankEligibleBatches, availableQty, EligibilityContext } from './eligibility';
import { InventoryBatch } from '../models/models';

const batch = (over: Partial<InventoryBatch>): InventoryBatch => ({
  id: 'B-X',
  productId: 'P-001',
  supplierId: 'SUP-01',
  warehouseId: 'WH-A',
  receivedQty: 100,
  allocatedQty: 0,
  expiryDate: '2026-12-20',
  receivedDate: '2026-11-25',
  status: 'AVAILABLE',
  version: 1,
  ...over,
});

const ctx = (over: Partial<EligibilityContext> = {}): EligibilityContext => ({
  deliveryDate: '2026-12-04',
  referenceDate: '2026-12-01',
  basis: 'ALLOCATION_DATE',
  ...over,
});

describe('eligibility', () => {
  it('daysBetween counts whole calendar days', () => {
    expect(daysBetween('2026-12-01', '2026-12-05')).toBe(4);
    expect(daysBetween('2026-12-05', '2026-12-01')).toBe(-4);
  });

  it('available = received - allocated and never negative (scenario 1)', () => {
    expect(availableQty({ receivedQty: 100, allocatedQty: 70 })).toBe(30);
    expect(availableQty({ receivedQty: 10, allocatedQty: 15 })).toBe(0);
  });

  it('accepts a batch whose remaining shelf life meets the customer minimum', () => {
    const r = evaluateBatch(batch({ expiryDate: '2026-12-05', allocatedQty: 70 }), { minimumRemainingShelfLifeDays: 3 }, ctx());
    expect(r.eligible).toBe(true);
    expect(r.remainingShelfLifeDays).toBe(4);
    expect(r.availableQty).toBe(30);
  });

  it('explains WHY a batch is ineligible: shelf life too short (scenario 4)', () => {
    const r = evaluateBatch(batch({ expiryDate: '2026-12-05' }), { minimumRemainingShelfLifeDays: 7 }, ctx());
    expect(r.eligible).toBe(false);
    expect(r.reason).toBe('SHELF_LIFE_TOO_SHORT');
    expect(r.remainingShelfLifeDays).toBe(4);
    expect(r.requiredShelfLifeDays).toBe(7);
  });

  it('rejects a batch that expires before the delivery date', () => {
    const r = evaluateBatch(batch({ expiryDate: '2026-12-02' }), { minimumRemainingShelfLifeDays: 1 }, ctx({ deliveryDate: '2026-12-03' }));
    expect(r.reason).toBe('EXPIRES_BEFORE_DELIVERY');
  });

  it('DELIVERY_DATE basis is stricter than ALLOCATION_DATE basis', () => {
    const b = batch({ expiryDate: '2026-12-05' });
    expect(evaluateBatch(b, { minimumRemainingShelfLifeDays: 3 }, ctx()).eligible).toBe(true);
    const strict = evaluateBatch(b, { minimumRemainingShelfLifeDays: 3 }, ctx({ basis: 'DELIVERY_DATE' }));
    expect(strict.eligible).toBe(false);
    expect(strict.remainingShelfLifeDays).toBe(1);
  });

  it('a fully allocated batch is not eligible (nothing available)', () => {
    const r = evaluateBatch(batch({ allocatedQty: 100 }), { minimumRemainingShelfLifeDays: 1 }, ctx());
    expect(r.reason).toBe('NO_AVAILABLE_QTY');
  });

  it('FEFO ranks eligible batches by earliest expiry and drops ineligible ones', () => {
    const batches = [
      batch({ id: 'B-late', expiryDate: '2027-01-10' }),
      batch({ id: 'B-soon', expiryDate: '2026-12-12' }),
      batch({ id: 'B-short', expiryDate: '2026-12-03' }),
    ];
    const ranked = rankEligibleBatches(batches, { minimumRemainingShelfLifeDays: 3 }, ctx());
    expect(ranked.map((b) => b.id)).toEqual(['B-soon', 'B-late']);
  });
});
