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
});
