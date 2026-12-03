import { TestBed } from '@angular/core/testing';
import { FreshFlowApi } from '../api/fresh-flow-api';
import { MockApiService } from '../api/mock-api.service';
import { I18nService } from '../i18n/i18n.service';
import { FreshFlowStore } from './fresh-flow.store';

describe('FreshFlowStore', () => {
  let store: FreshFlowStore;
  let api: MockApiService;

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [FreshFlowStore, { provide: FreshFlowApi, useExisting: MockApiService }],
    });
    api = TestBed.inject(MockApiService);
    api.configure({ readMs: 0, writeMs: 0 });
    await api.reset();
    store = TestBed.inject(FreshFlowStore);
    await store.loadAll();
  });

  it('loads seed catalog, orders, customers, batches, and computes KPIs', () => {
    expect(store.orders().length).toBe(20);
    expect(store.customers().length).toBe(8);
    expect(store.batches().length).toBe(60);
    expect(store.pendingSubstitutionsCount()).toBe(1);
    expect(store.atRiskBatches().length).toBeGreaterThan(0);
  });

  it('surfaces VERSION_CONFLICT modal on B-001 (EVT-001) and recovers cleanly when retried', async () => {
    const ord1001 = store.orders().find((o) => o.id === 'ORD-1001')!;
    const item = ord1001.items[0]; // P-001

    const res = await store.allocateBatch({
      orderId: ord1001.id,
      orderItemId: item.id,
      batchId: 'B-001',
      quantity: 25,
      expectedBatchVersion: 3,
    });

    expect(res.ok).toBe(false);
    expect(store.conflict()).not.toBeNull();
    expect(store.conflict()!.currentBatch?.version).toBe(4);

    // Retry via conflict prompt clamps 25 -> 20 available and succeeds at v4 -> v5
    await store.conflict()!.retryAction();
    expect(store.conflict()).toBeNull();
    const b001 = store.batches().find((b) => b.id === 'B-001')!;
    expect(b001.version).toBe(5);
    expect(b001.receivedQty - b001.allocatedQty).toBe(0);
  });

  it('supports idempotent retry on NETWORK failure without double-allocating', async () => {
    await store.armNextWriteFailure();
    const ord1001 = store.orders().find((o) => o.id === 'ORD-1001')!;
    const item = ord1001.items[0];

    const failed = await store.allocateBatch({
      orderId: ord1001.id,
      orderItemId: item.id,
      batchId: 'B-002',
      quantity: 10,
      expectedBatchVersion: 2,
    });
    expect(failed.ok).toBe(false);
    expect(store.banner()?.code).toBe('NETWORK');
    expect(store.banner()?.retryAction).toBeDefined();

    await store.banner()!.retryAction!();
    const b002 = store.batches().find((b) => b.id === 'B-002')!;
    expect(b002.allocatedQty).toBe(30); // 20 + 10 once
  });

  it('discards slower stale filter responses so older searches never overwrite newer results (scenario 9)', async () => {
    // Slow first request (120ms) vs fast second request (10ms)
    const origGetOrders = api.getOrders.bind(api);
    let call = 0;
    api.getOrders = async (filter) => {
      call++;
      const delay = call === 1 ? 120 : 5;
      await new Promise((r) => setTimeout(r, delay));
      return origGetOrders(filter);
    };

    const olderSlow = store.fetchFilteredOrders({ status: 'ON_HOLD' });
    const newerFast = store.fetchFilteredOrders({ search: 'ORD-1001' });

    await Promise.all([olderSlow, newerFast]);
    const list = store.filteredOrders()!;
    expect(list.length).toBe(1);
    expect(list[0].id).toBe('ORD-1001');
  });

  it('reloads authoritative state on re-entry rather than keeping stale client data (scenario 12)', async () => {
    // Simulate another operator mutating B-002 on server behind the store's back
    api.simulateConcurrentAllocation('B-002', 15);
    expect(store.batches().find((b) => b.id === 'B-002')!.allocatedQty).toBe(20);

    await store.loadAll(true);
    expect(store.batches().find((b) => b.id === 'B-002')!.allocatedQty).toBe(35);
    expect(store.batches().find((b) => b.id === 'B-002')!.version).toBe(3);
  });

  it('localizes pop-up errors, confirmations, and cancel dialogs dynamically in EN and AR', async () => {
    const i18n = TestBed.inject(I18nService);
    const ord1005 = store.orders().find((o) => o.id === 'ORD-1005')!; // CUST-005 ON_HOLD

    await store.allocateBatch({
      orderId: ord1005.id,
      orderItemId: ord1005.items[0].id,
      batchId: 'B-004',
      quantity: 5,
      expectedBatchVersion: 1,
    });

    expect(store.banner()?.message).toContain('ACCOUNT_ON_HOLD');
    i18n.setLang('ar');
    expect(store.banner()?.message).toContain('حساب العميل موقوف');

    store.requestCancelOrder(ord1005);
    expect(store.confirmDialog()?.title).toBe('تأكيد الإجراء');
    expect(store.confirmDialog()?.message).toContain('ORD-1005');

    await store.acceptConfirm();
    expect(store.confirmDialog()).toBeNull();
    expect(store.orders().find((o) => o.id === 'ORD-1005')!.status).toBe('CANCELLED');
    expect(store.banner()?.message).toContain('تم إلغاء الطلب ORD-1005');
  });
});
