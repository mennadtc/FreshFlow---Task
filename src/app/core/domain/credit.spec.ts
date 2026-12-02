import seed from '../data/seed-data.json';
import { SeedData } from '../models/models';
import {
  computeOrderRemainingValue,
  computeOrderTotal,
  evaluateCreditExposure,
  validateCreditForAllocation,
  validateCreditForAmount,
} from './credit';

const data = seed as unknown as SeedData;
const customer = (id: string) => data.customers.find((c) => c.id === id)!;
const order = (id: string) => data.orders.find((o) => o.id === id)!;

describe('credit engine', () => {
  it('computes total exposure including outstanding balance and active order reservations (CUST-001)', () => {
    const exp = evaluateCreditExposure(customer('CUST-001'), data.orders);
    // 65000 + 20000 (ORD-1001) + 11785 (ORD-1009) + 2313 (ORD-1017) = 99098
    expect(exp.activeReservations).toBe(34098);
    expect(exp.totalExposure).toBe(99098);
    expect(exp.availableCredit).toBe(902);
    expect(exp.overLimit).toBe(false);
  });

  it('blocks new order amount that would push customer past credit limit (CUST-001 + 1000)', () => {
    const check = validateCreditForAmount(customer('CUST-001'), data.orders, 1000);
    expect(check.allowed).toBe(false);
    expect(check.code).toBe('CREDIT_BLOCK');
    expect(check.shortfall).toBe(98);
  });

  it('allows new order amount within remaining available credit (CUST-001 + 900)', () => {
    const check = validateCreditForAmount(customer('CUST-001'), data.orders, 900);
    expect(check.allowed).toBe(true);
    expect(check.projectedExposure).toBe(99998);
  });

  it('blocks ON_HOLD customer with ACCOUNT_ON_HOLD (CUST-005)', () => {
    const check = validateCreditForAllocation(customer('CUST-005'), data.orders, order('ORD-1005'));
    expect(check.allowed).toBe(false);
    expect(check.code).toBe('ACCOUNT_ON_HOLD');
  });

  it('excludes FULFILLED and CANCELLED orders from active credit reservations', () => {
    const orders = [
      { ...order('ORD-1001'), status: 'FULFILLED' as const },
      { ...order('ORD-1009'), status: 'CANCELLED' as const },
      order('ORD-1017'),
    ];
    const exp = evaluateCreditExposure(customer('CUST-001'), orders);
    expect(exp.activeReservations).toBe(2313);
    expect(exp.totalExposure).toBe(67313);
  });

  it('computes order total and remaining unfulfilled value accurately (ORD-1006)', () => {
    const ord1006 = order('ORD-1006'); // 50 requested, 30 fulfilled @ 195
    expect(computeOrderTotal(ord1006)).toBe(9750);
    expect(computeOrderRemainingValue(ord1006)).toBe(3900);
  });
});
