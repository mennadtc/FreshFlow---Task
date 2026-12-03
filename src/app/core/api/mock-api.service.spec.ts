import { MockApiService } from './mock-api.service';
import { AllocationCommand } from './fresh-flow-api';

// ORD-1001 / OI-1 = 100 KG tomatoes for CUST-001. B-001 is the seed's conflict batch (v3, 30 available).
const cmd = (over: Partial<AllocationCommand> = {}): AllocationCommand => ({
  orderId: 'ORD-1001',
  orderItemId: 'OI-1',
  batchId: 'B-002',
  quantity: 10,
  expectedBatchVersion: 2,
  operationId: 'op-1',
  ...over,
});

describe('MockApiService', () => {
  let api: MockApiService;

  beforeEach(() => {
    api = new MockApiService();
    api.configure({ readMs: 0, writeMs: 0 });
  });

  const batch = async (id: string) => {
    const r = await api.getInventory();
    if (!r.ok) throw new Error('read failed');
    return r.data.find((b) => b.id === id)!;
  };

  it('allocates, bumps version and reduces availability', async () => {
    const r = await api.allocate(cmd());
    expect(r.ok).toBe(true);
    const b = await batch('B-002');
    expect(b.allocatedQty).toBe(30); // 20 + 10
    expect(b.version).toBe(3);
  });

  it('is idempotent: same operationId allocates once (scenario: duplicate submit)', async () => {
    await api.allocate(cmd());
    const again = await api.allocate(cmd());
    expect(again.ok).toBe(true);
    expect((await batch('B-002')).allocatedQty).toBe(30); // not 40
  });

  it('stale expected version => VERSION_CONFLICT, and it does not overwrite newer server state (scenario 10)', async () => {
    // UI read B-001 at version 3; the simulated operator takes 10 KG first.
    const r = await api.allocate(cmd({ batchId: 'B-001', expectedBatchVersion: 3, quantity: 5, operationId: 'op-c' }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.code).toBe('VERSION_CONFLICT');
    const b = await batch('B-001');
    expect(b.allocatedQty).toBe(80); // 70 + simulated 10, our 5 was NOT applied
    expect(b.version).toBe(4);
  });

  it('after refreshing the version the retry succeeds, and stock never goes negative (scenarios 3, 10)', async () => {
    await api.allocate(cmd({ batchId: 'B-001', expectedBatchVersion: 3, quantity: 5, operationId: 'op-c' }));
    const retry = await api.allocate(cmd({ batchId: 'B-001', expectedBatchVersion: 4, quantity: 20, operationId: 'op-d' }));
    expect(retry.ok).toBe(true);
    const tooMuch = await api.allocate(cmd({ batchId: 'B-001', expectedBatchVersion: 5, quantity: 1, operationId: 'op-e' }));
    expect(tooMuch.ok).toBe(false);
    if (!tooMuch.ok) expect(tooMuch.error.code).toBe('INSUFFICIENT_STOCK');
    const b = await batch('B-001');
    expect(b.receivedQty - b.allocatedQty).toBe(0);
  });

  it('a failed write leaves no false success (scenario 11)', async () => {
    api.failNextWriteOnce();
    const r = await api.allocate(cmd());
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('NETWORK');
    expect((await batch('B-002')).allocatedQty).toBe(20);
  });

  it('blocks allocation for an ON_HOLD customer with ACCOUNT_ON_HOLD', async () => {
    // ORD-1005 / OI-7 = potatoes for CUST-005 (ON_HOLD)
    const r = await api.allocate(cmd({ orderId: 'ORD-1005', orderItemId: 'OI-7', batchId: 'B-004', expectedBatchVersion: 1 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('ACCOUNT_ON_HOLD');
  });

  it('rejects a batch that fails the customer shelf-life rule with BATCH_INELIGIBLE', async () => {
    // CUST-001 needs 3 days; with the stricter DELIVERY_DATE basis B-001 has only 1.
    api.configure({ shelfLifeBasis: 'DELIVERY_DATE' });
    const r = await api.allocate(cmd({ batchId: 'B-001', expectedBatchVersion: 3 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.code).toBe('BATCH_INELIGIBLE');
  });

  it('reset restores the original seed', async () => {
    await api.allocate(cmd());
    await api.reset();
    expect((await batch('B-002')).allocatedQty).toBe(20);
  });

  it('prevents over-allocating beyond remaining unfulfilled qty on PARTIALLY_FULFILLED orders (ORD-1006)', async () => {
    // ORD-1006 / OI-8 = 50 KG P-009, 30 already fulfilled => only 20 remaining.
    // B-023 has 38 avail, exp 2026-12-23 (eligible for 2026-12-07 delivery, CUST-006 min 5 days).
    const tooMuch = await api.allocate(
      cmd({ orderId: 'ORD-1006', orderItemId: 'OI-8', batchId: 'B-023', expectedBatchVersion: 1, quantity: 21, operationId: 'op-pf-over' }),
    );
    expect(tooMuch.ok).toBe(false);
    if (!tooMuch.ok) expect(tooMuch.error.code).toBe('VALIDATION');

    const exact = await api.allocate(
      cmd({ orderId: 'ORD-1006', orderItemId: 'OI-8', batchId: 'B-023', expectedBatchVersion: 1, quantity: 20, operationId: 'op-pf-ok' }),
    );
    expect(exact.ok).toBe(true);
  });

  it('rejects new order creation when eligible inventory is insufficient or credit limit is exceeded', async () => {
    // P-008 has B-009 expiring 2026-12-02 (ineligible for delivery 2026-12-03), total eligible < 500
    const noStock = await api.createOrder({
      customerId: 'CUST-003',
      requestedDeliveryDate: '2026-12-03',
      items: [{ productId: 'P-008', quantity: 500 }],
      operationId: 'op-ord-nostock',
    });
    expect(noStock.ok).toBe(false);
    if (!noStock.ok) expect(noStock.error.code).toBe('INSUFFICIENT_STOCK');

    // CUST-001 has only 902 EGP available credit; ordering 20 KG P-001 @ 85 = 1700 EGP exceeds credit
    const overCredit = await api.createOrder({
      customerId: 'CUST-001',
      requestedDeliveryDate: '2026-12-05',
      items: [{ productId: 'P-001', quantity: 20 }],
      operationId: 'op-ord-credit',
    });
    expect(overCredit.ok).toBe(false);
    if (!overCredit.ok) expect(overCredit.error.code).toBe('CREDIT_BLOCK');
  });

  it('creates an order with resolved contract/promo pricing snapshot and allows allocation + partial fulfillment', async () => {
    // CUST-002 (stacking allowed) + P-005 (AGR-003=37, PROMO-002=5% => 35.15)
    const created = await api.createOrder({
      customerId: 'CUST-002',
      requestedDeliveryDate: '2026-12-05',
      items: [{ productId: 'P-005', quantity: 10 }],
      operationId: 'op-ord-ok',
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.data.items[0].unitPriceSnapshot).toBe(35.15);
    expect(created.data.creditReservation).toBe(351.5);

    // B-007 (P-005, exp 2026-12-15, received 80, allocated 0, v1) is eligible for CUST-002
    const alloc = await api.allocate({
      orderId: created.data.id,
      orderItemId: created.data.items[0].id,
      batchId: 'B-007',
      quantity: 10,
      expectedBatchVersion: 1,
      operationId: 'op-alloc-new',
    });
    expect(alloc.ok).toBe(true);

    // Partial fulfillment of 6 L out of 10 L
    const ful = await api.dispatchFulfillment({
      orderId: created.data.id,
      expectedOrderVersion: 2,
      items: [{ orderItemId: created.data.items[0].id, quantity: 6 }],
      operationId: 'op-ful-1',
    });
    expect(ful.ok).toBe(true);
    const details = await api.getOrderById(created.data.id);
    expect(details.ok).toBe(true);
    if (!details.ok) return;
    expect(details.data.order.status).toBe('PARTIALLY_FULFILLED');
    expect(details.data.order.items[0].fulfilledQty).toBe(6);
    // B-007 started with received 80, allocated 0; +10 allocated => 10, -6 dispatched => received 74, allocated 4
    const b007 = await batch('B-007');
    expect(b007.receivedQty).toBe(74);
    expect(b007.allocatedQty).toBe(4);
  });

  it('approves a substitution request, updates line product/price snapshot, and detects stale order version', async () => {
    // SUB-001 on ORD-1003 / OI-4 replaces P-008 (120) with P-007 (55)
    const stale = await api.respondToSubstitution({
      substitutionId: 'SUB-001',
      decision: 'APPROVE',
      expectedOrderVersion: 99,
      operationId: 'op-sub-stale',
    });
    expect(stale.ok).toBe(false);
    if (!stale.ok) expect(stale.error.code).toBe('VERSION_CONFLICT');

    const approved = await api.respondToSubstitution({
      substitutionId: 'SUB-001',
      decision: 'APPROVE',
      expectedOrderVersion: 1,
      operationId: 'op-sub-ok',
    });
    expect(approved.ok).toBe(true);
    const details = await api.getOrderById('ORD-1003');
    expect(details.ok).toBe(true);
    if (!details.ok) return;
    const line = details.data.order.items.find((i) => i.id === 'OI-4')!;
    expect(line.productId).toBe('P-007');
    expect(line.substitutedFromProductId).toBe('P-008');
    expect(line.unitPriceSnapshot).toBe(55);
  });

  it('quarantining a batch blocks subsequent allocations with BATCH_INELIGIBLE', async () => {
    const upd = await api.updateBatchStatus({
      batchId: 'B-002',
      status: 'QUARANTINE',
      expectedBatchVersion: 2,
      operationId: 'op-quar-1',
    });
    expect(upd.ok).toBe(true);

    const alloc = await api.allocate(cmd({ expectedBatchVersion: 3, operationId: 'op-quar-alloc' }));
    expect(alloc.ok).toBe(false);
    if (!alloc.ok) expect(alloc.error.code).toBe('BATCH_INELIGIBLE');
  });

  it('preserves historical OrderItem.unitPriceSnapshot even if catalog/agreements change later (scenario 5)', async () => {
    const ordBefore = await api.getOrderById('ORD-1001');
    expect(ordBefore.ok).toBe(true);
    if (!ordBefore.ok) return;
    const originalSnapshot = ordBefore.data.order.items[0].unitPriceSnapshot;

    // Mutate catalog copy returned to caller and also mutate internal catalog price simulation
    const cat = await api.getCatalog();
    expect(cat.ok).toBe(true);
    if (cat.ok) {
      cat.data.products[0].basePrice = 999;
      cat.data.pricingAgreements[0].unitPrice = 777;
    }

    const ordAfter = await api.getOrderById('ORD-1001');
    expect(ordAfter.ok).toBe(true);
    if (!ordAfter.ok) return;
    expect(ordAfter.data.order.items[0].unitPriceSnapshot).toBe(originalSnapshot);
  });

  it('auto-releases ON_HOLD customer only when payment brings total exposure within credit limit', async () => {
    // CUST-005: limit 30000, outstanding 31500, active reservations 4605 => total 36105 (excess 6105)
    const partial = await api.recordCustomerPayment('CUST-005', 5000, 'op-pay-partial');
    expect(partial.ok).toBe(true);
    if (partial.ok) {
      expect(partial.data.outstandingBalance).toBe(26500);
      expect(partial.data.status).toBe('ON_HOLD'); // 26500 + 4605 = 31105 > 30000
    }

    const clearing = await api.recordCustomerPayment('CUST-005', 2000, 'op-pay-clear');
    expect(clearing.ok).toBe(true);
    if (clearing.ok) {
      expect(clearing.data.outstandingBalance).toBe(24500);
      expect(clearing.data.status).toBe('ACTIVE'); // 24500 + 4605 = 29105 <= 30000
    }
  });
});
