import seed from '../data/seed-data.json';
import { SeedData } from '../models/models';
import { classifyBatchExpiry, planFefoAllocation, remainingItemQty } from './allocation';
import { EligibilityContext } from './eligibility';

const data = seed as unknown as SeedData;

const ctx = (over: Partial<EligibilityContext> = {}): EligibilityContext => ({
  deliveryDate: '2026-12-04',
  referenceDate: '2026-12-01',
  basis: 'ALLOCATION_DATE',
  ...over,
});

describe('allocation planner & expiry classification', () => {
  it('plans split FEFO allocation across multiple batches when first batch lacks full quantity (ORD-1001 OI-1)', () => {
    const ord1001 = data.orders.find((o) => o.id === 'ORD-1001')!;
    const cust001 = data.customers.find((c) => c.id === 'CUST-001')!;
    const item = ord1001.items[0]; // 100 KG P-001

    const plan = planFefoAllocation({
      batches: data.inventoryBatches,
      customer: cust001,
      item,
      alreadyAllocatedQty: 0,
      ctx: ctx({ deliveryDate: ord1001.requestedDeliveryDate }),
    });

    // B-001 (exp 12-05, avail 30) + B-002 (exp 12-12, avail 60) + B-039 (exp 12-16, avail 44 -> takes 10)
    expect(plan.remainingNeeded).toBe(100);
    expect(plan.plannedQty).toBe(100);
    expect(plan.shortfallQty).toBe(0);
    expect(plan.steps.map((s) => ({ id: s.batchId, qty: s.quantity }))).toEqual([
      { id: 'B-001', qty: 30 },
      { id: 'B-002', qty: 60 },
      { id: 'B-039', qty: 10 },
    ]);
  });

  it('subtracts fulfilledQty and alreadyAllocatedQty when computing remaining quantity (ORD-1006 OI-8)', () => {
    const ord1006 = data.orders.find((o) => o.id === 'ORD-1006')!;
    const cust006 = data.customers.find((c) => c.id === 'CUST-006')!;
    const item = ord1006.items[0]; // 50 requested, 30 fulfilled

    expect(remainingItemQty(item, 5)).toBe(15);

    const plan = planFefoAllocation({
      batches: data.inventoryBatches,
      customer: cust006,
      item,
      alreadyAllocatedQty: 0,
      ctx: ctx({ deliveryDate: ord1006.requestedDeliveryDate }),
    });
    expect(plan.remainingNeeded).toBe(20);
    expect(plan.plannedQty).toBe(20);
  });

  it('skips batches expiring before delivery even if physical stock exists (ORD-1003 OI-4 B-009)', () => {
    const ord1003 = data.orders.find((o) => o.id === 'ORD-1003')!;
    const cust003 = data.customers.find((c) => c.id === 'CUST-003')!;
    const item = ord1003.items[0]; // P-008 Strawberries, delivery 2026-12-03

    const plan = planFefoAllocation({
      batches: data.inventoryBatches,
      customer: cust003,
      item,
      alreadyAllocatedQty: 0,
      ctx: ctx({ deliveryDate: ord1003.requestedDeliveryDate }),
    });

    // B-009 expires 2026-12-02 (before 2026-12-03 delivery), so it must NOT be in steps
    expect(plan.steps.some((s) => s.batchId === 'B-009')).toBe(false);
    const b009Eval = plan.evaluations.find((e) => e.batchId === 'B-009')!;
    expect(b009Eval.eligible).toBe(false);
    expect(b009Eval.reason).toBe('EXPIRES_BEFORE_DELIVERY');
  });

  it('classifies near-expiry batches by urgency and computes at-risk value', () => {
    const b009 = data.inventoryBatches.find((b) => b.id === 'B-009')!; // 2026-12-02, P-008 (basePrice 120), 40 avail
    const p008 = data.products.find((p) => p.id === 'P-008')!;
    const status = classifyBatchExpiry(b009, '2026-12-01', p008);

    expect(status.daysToExpiry).toBe(1);
    expect(status.urgency).toBe('CRITICAL');
    expect(status.availableQty).toBe(40);
    expect(status.atRiskValue).toBe(4800);
  });
});
