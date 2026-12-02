import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AllocationPlan, planFefoAllocation, remainingItemQty } from '../../core/domain/allocation';
import { computeOrderTotal, evaluateCreditExposure, validateCreditForAmount } from '../../core/domain/credit';
import { BatchEligibility, availableQty, evaluateBatch } from '../../core/domain/eligibility';
import { PriceAuditResult, PriceResolution, auditOrderItemPricing, resolveUnitPrice } from '../../core/domain/pricing';
import { InventoryBatch, Order, OrderItem, OrderStatus } from '../../core/models/models';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

interface BatchRowView {
  batch: InventoryBatch;
  eligibility: BatchEligibility;
  fefoRank: number | null;
  sessionAllocatedQty: number;
}

interface LineView {
  item: OrderItem;
  productName: string;
  productSku: string;
  unit: string;
  fulfilledQty: number;
  sessionAllocatedQty: number;
  remainingNeeded: number;
  plan: AllocationPlan;
  priceAudit: PriceAuditResult | null;
  batches: BatchRowView[];
}

interface DraftOrderLine {
  productId: string;
  quantity: number;
}

@Component({
  selector: 'app-orders-page',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './orders-page.component.html',
  styleUrl: './orders-page.component.css',
})
export class OrdersPageComponent {
  readonly store = inject(FreshFlowStore);

  readonly search = signal('');
  readonly statusFilter = signal<OrderStatus | 'ALL'>('ALL');
  readonly selectedOrderId = signal<string>('ORD-1001');

  // Inline manual batch allocation qty map (`${orderItemId}:${batchId}` -> number)
  readonly manualAllocQty = signal<Record<string, number>>({});
  // Inline dispatch qty map (`orderItemId` -> number)
  readonly dispatchQty = signal<Record<string, number>>({});

  // New Order Modal state
  readonly showNewOrderModal = signal(false);
  readonly newOrderCustomerId = signal('CUST-002');
  readonly newOrderDeliveryDate = signal('2026-12-05');
  readonly newOrderAllowShortfall = signal(false);
  readonly newOrderLines = signal<DraftOrderLine[]>([{ productId: 'P-005', quantity: 10 }]);

  // Propose Substitution Modal state
  readonly subModalTarget = signal<{ order: Order; item: OrderItem } | null>(null);
  readonly subProposedProductId = signal('');
  readonly subProposedQty = signal(1);
  readonly subReason = signal('Insufficient eligible stock on requested product');

  readonly filteredOrders = computed(() => {
    const q = this.search().trim().toLowerCase();
    const st = this.statusFilter();
    const custMap = this.store.customerMap();
    return this.store.orders().filter((o) => {
      if (st !== 'ALL' && o.status !== st) return false;
      if (q) {
        const custName = custMap.get(o.customerId)?.name.toLowerCase() ?? '';
        if (!o.id.toLowerCase().includes(q) && !custName.includes(q)) return false;
      }
      return true;
    });
  });

  readonly selectedOrder = computed<Order | null>(() => {
    const orders = this.store.orders();
    return orders.find((o) => o.id === this.selectedOrderId()) ?? this.filteredOrders().at(0) ?? null;
  });

  readonly selectedCustomer = computed(() => {
    const order = this.selectedOrder();
    return order ? this.store.customerMap().get(order.customerId) ?? null : null;
  });

  readonly selectedCustomerExposure = computed(() => {
    const c = this.selectedCustomer();
    return c ? evaluateCreditExposure(c, this.store.orders()) : null;
  });

  readonly selectedOrderFulfillments = computed(() => {
    const id = this.selectedOrder()?.id;
    return id ? this.store.fulfillments().filter((f) => f.orderId === id) : [];
  });

  readonly selectedOrderSubstitutions = computed(() => {
    const id = this.selectedOrder()?.id;
    return id ? this.store.substitutions().filter((s) => s.orderId === id) : [];
  });

  readonly selectedOrderLines = computed<LineView[]>(() => {
    const order = this.selectedOrder();
    const customer = this.selectedCustomer();
    const catalog = this.store.catalog();
    if (!order || !customer || !catalog) return [];

    const ctx = this.store.eligibilityContextFor(order.requestedDeliveryDate);
    const allBatches = this.store.batches();
    const allAllocs = this.store.allocations();
    const products = this.store.productMap();

    return order.items.map((item) => {
      const product = products.get(item.productId);
      const lineAllocs = allAllocs.filter((a) => a.orderId === order.id && a.orderItemId === item.id);
      const sessionAllocatedQty = lineAllocs.reduce((s, a) => s + a.quantity, 0);
      const fulfilledQty = item.fulfilledQty ?? 0;
      const remainingNeeded = remainingItemQty(item, sessionAllocatedQty);

      const plan = planFefoAllocation({
        batches: allBatches,
        customer,
        item,
        alreadyAllocatedQty: sessionAllocatedQty,
        ctx,
      });

      const priceAudit = product
        ? auditOrderItemPricing({
            snapshotPrice: item.unitPriceSnapshot,
            orderCreatedAt: order.createdAt,
            product,
            customer,
            agreements: catalog.pricingAgreements,
            promotions: catalog.promotions,
          })
        : null;

      const productBatches = allBatches
        .filter((b) => b.productId === item.productId)
        .sort((a, b) => a.expiryDate.localeCompare(b.expiryDate) || a.id.localeCompare(b.id));

      let rankCounter = 1;
      const batches: BatchRowView[] = productBatches.map((batch) => {
        const eligibility = evaluateBatch(batch, customer, ctx);
        const fefoRank = eligibility.eligible ? rankCounter++ : null;
        const sessAlloc = lineAllocs.find((a) => a.batchId === batch.id)?.quantity ?? 0;
        return { batch, eligibility, fefoRank, sessionAllocatedQty: sessAlloc };
      });

      return {
        item,
        productName: product?.name ?? item.productId,
        productSku: product?.sku ?? '',
        unit: product?.unit ?? '',
        fulfilledQty,
        sessionAllocatedQty,
        remainingNeeded,
        plan,
        priceAudit,
        batches,
      };
    });
  });

  readonly isLegacyPreAllocated = computed(() => {
    const order = this.selectedOrder();
    if (!order) return false;
    const hasSessionAllocs = this.store.allocations().some((a) => a.orderId === order.id);
    return order.status === 'ALLOCATED' && !hasSessionAllocs;
  });

  readonly canDispatchAny = computed(() => {
    const order = this.selectedOrder();
    if (!order || order.status === 'ON_HOLD' || order.status === 'CANCELLED' || order.status === 'FULFILLED') {
      return false;
    }
    if (this.isLegacyPreAllocated()) return true;
    return this.selectedOrderLines().some((l) => l.sessionAllocatedQty > 0);
  });

  // Live preview for New Order Modal
  readonly draftOrderPreview = computed(() => {
    const catalog = this.store.catalog();
    const customer = this.store.customerMap().get(this.newOrderCustomerId());
    if (!catalog || !customer) return null;

    const refDate = this.store.referenceDate();
    const deliveryDate = this.newOrderDeliveryDate();
    const products = this.store.productMap();
    const batches = this.store.batches();

    const lines = this.newOrderLines().map((line, idx) => {
      const product = products.get(line.productId);
      const price: PriceResolution | null = product
        ? resolveUnitPrice({
            product,
            customer,
            agreements: catalog.pricingAgreements,
            promotions: catalog.promotions,
            asOfDate: refDate,
          })
        : null;
      const plan = product
        ? planFefoAllocation({
            batches,
            customer,
            item: { id: `DRAFT-${idx}`, productId: product.id, requestedQty: Math.max(0, line.quantity) },
            alreadyAllocatedQty: 0,
            ctx: { deliveryDate, referenceDate: refDate, basis: this.store.shelfLifeBasis() },
          })
        : null;
      const lineTotal = price ? Math.round(price.unitPrice * Math.max(0, line.quantity) * 100) / 100 : 0;
      return { line, product, price, plan, lineTotal };
    });

    const totalAmount = Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
    const creditCheck = validateCreditForAmount(customer, this.store.orders(), totalAmount);
    const hasShortfall = lines.some((l) => (l.plan?.shortfallQty ?? 0) > 0);

    return { customer, lines, totalAmount, creditCheck, hasShortfall };
  });

  readonly subPreviewPrice = computed(() => {
    const target = this.subModalTarget();
    const catalog = this.store.catalog();
    const product = this.store.productMap().get(this.subProposedProductId());
    if (!target || !catalog || !product) return null;
    const customer = this.store.customerMap().get(target.order.customerId);
    if (!customer) return null;
    return resolveUnitPrice({
      product,
      customer,
      agreements: catalog.pricingAgreements,
      promotions: catalog.promotions,
      asOfDate: this.store.referenceDate(),
    });
  });

  // ---------- Order list helpers ----------

  orderTotal(order: Order): number {
    return computeOrderTotal(order);
  }

  orderHasPendingSub(orderId: string): boolean {
    return this.store.substitutions().some((s) => s.orderId === orderId && s.status === 'PENDING_CUSTOMER_APPROVAL');
  }

  orderHasPricingDiff(order: Order): boolean {
    const catalog = this.store.catalog();
    const customer = this.store.customerMap().get(order.customerId);
    const products = this.store.productMap();
    if (!catalog || !customer) return false;
    return order.items.some((item) => {
      const product = products.get(item.productId);
      if (!product) return false;
      return !auditOrderItemPricing({
        snapshotPrice: item.unitPriceSnapshot,
        orderCreatedAt: order.createdAt,
        product,
        customer,
        agreements: catalog.pricingAgreements,
        promotions: catalog.promotions,
      }).matches;
    });
  }

  selectOrder(orderId: string): void {
    this.selectedOrderId.set(orderId);
  }

  statusBadgeClass(status: string): string {
    switch (status) {
      case 'ALLOCATED':
      case 'FULFILLED':
      case 'APPROVED':
        return 'badge badge-success';
      case 'PARTIALLY_FULFILLED':
      case 'PENDING_CUSTOMER_APPROVAL':
        return 'badge badge-info';
      case 'PENDING_REVIEW':
        return 'badge badge-warning';
      case 'ON_HOLD':
      case 'CANCELLED':
      case 'REJECTED':
        return 'badge badge-danger';
      default:
        return 'badge badge-neutral';
    }
  }

  // ---------- Batch allocation actions ----------

  allocInputKey(itemId: string, batchId: string): string {
    return `${itemId}:${batchId}`;
  }

  getManualQty(line: LineView, row: BatchRowView): number {
    const key = this.allocInputKey(line.item.id, row.batch.id);
    const existing = this.manualAllocQty()[key];
    if (existing !== undefined) return existing;
    return Math.max(0, Math.min(line.remainingNeeded, row.eligibility.availableQty));
  }

  setManualQty(itemId: string, batchId: string, val: number): void {
    const key = this.allocInputKey(itemId, batchId);
    this.manualAllocQty.update((m) => ({ ...m, [key]: Number(val) }));
  }

  async onManualAllocate(order: Order, line: LineView, row: BatchRowView): Promise<void> {
    const qty = this.getManualQty(line, row);
    await this.store.allocateBatch({
      orderId: order.id,
      orderItemId: line.item.id,
      batchId: row.batch.id,
      quantity: qty,
      expectedBatchVersion: row.batch.version,
    });
  }

  async onReleaseAllocation(order: Order, line: LineView, row: BatchRowView): Promise<void> {
    if (row.sessionAllocatedQty <= 0) return;
    await this.store.releaseAllocation(
      order.id,
      line.item.id,
      row.batch.id,
      row.sessionAllocatedQty,
      row.batch.version,
    );
  }

  // ---------- Fulfillment dispatch ----------

  maxDispatchable(line: LineView): number {
    if (this.isLegacyPreAllocated()) {
      return Math.max(0, line.item.requestedQty - line.fulfilledQty);
    }
    return line.sessionAllocatedQty;
  }

  getDispatchQty(line: LineView): number {
    const val = this.dispatchQty()[line.item.id];
    if (val !== undefined) return val;
    return this.maxDispatchable(line);
  }

  setDispatchQty(itemId: string, val: number): void {
    this.dispatchQty.update((m) => ({ ...m, [itemId]: Number(val) }));
  }

  async onDispatchShipment(order: Order): Promise<void> {
    const items = this.selectedOrderLines()
      .map((line) => ({
        orderItemId: line.item.id,
        quantity: this.getDispatchQty(line),
      }))
      .filter((i) => i.quantity > 0);
    if (items.length === 0) return;

    const res = await this.store.dispatchFulfillment(order, items);
    if (res.ok) {
      this.dispatchQty.set({});
    }
  }

  // ---------- Substitutions ----------

  openSubModal(order: Order, item: OrderItem): void {
    const product = this.store.productMap().get(item.productId);
    const allProducts = (this.store.catalog()?.products ?? []).filter((p) => p.active && p.id !== item.productId);
    const preferred = product?.substitutableWith.find((id) => id !== item.productId);
    this.subProposedProductId.set(preferred ?? allProducts[0]?.id ?? '');
    this.subProposedQty.set(Math.max(1, item.requestedQty - (item.fulfilledQty ?? 0)));
    this.subReason.set('Insufficient eligible stock on requested product');
    this.subModalTarget.set({ order, item });
  }

  async submitSubstitution(): Promise<void> {
    const target = this.subModalTarget();
    if (!target) return;
    const res = await this.store.proposeSubstitution({
      orderId: target.order.id,
      orderItemId: target.item.id,
      proposedProductId: this.subProposedProductId(),
      proposedQty: Number(this.subProposedQty()),
      reason: this.subReason(),
    });
    if (res.ok) this.subModalTarget.set(null);
  }

  availableSubstituteProducts(currentProductId: string) {
    const current = this.store.productMap().get(currentProductId);
    const recommended = new Set(current?.substitutableWith ?? []);
    return (this.store.catalog()?.products ?? [])
      .filter((p) => p.active && p.id !== currentProductId)
      .map((p) => ({ product: p, recommended: recommended.has(p.id) }))
      .sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.product.name.localeCompare(b.product.name));
  }

  // ---------- New Order Modal ----------

  openNewOrderModal(): void {
    const firstActive = this.store.customers().find((c) => c.status === 'ACTIVE');
    if (firstActive) this.newOrderCustomerId.set(firstActive.id);
    this.newOrderDeliveryDate.set('2026-12-05');
    this.newOrderAllowShortfall.set(false);
    this.newOrderLines.set([{ productId: 'P-005', quantity: 10 }]);
    this.showNewOrderModal.set(true);
  }

  addDraftLine(): void {
    const used = new Set(this.newOrderLines().map((l) => l.productId));
    const nextProd = (this.store.catalog()?.products ?? []).find((p) => p.active && !used.has(p.id));
    if (!nextProd) return;
    this.newOrderLines.update((lines) => [...lines, { productId: nextProd.id, quantity: 10 }]);
  }

  removeDraftLine(index: number): void {
    this.newOrderLines.update((lines) => lines.filter((_, i) => i !== index));
  }

  updateDraftLine(index: number, patch: Partial<DraftOrderLine>): void {
    this.newOrderLines.update((lines) =>
      lines.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    );
  }

  async submitNewOrder(): Promise<void> {
    const res = await this.store.createOrder({
      customerId: this.newOrderCustomerId(),
      requestedDeliveryDate: this.newOrderDeliveryDate(),
      items: this.newOrderLines().map((l) => ({ productId: l.productId, quantity: Number(l.quantity) })),
      allowInsufficientStock: this.newOrderAllowShortfall(),
    });
    if (res.ok) {
      this.showNewOrderModal.set(false);
      this.selectedOrderId.set(res.data.id);
    }
  }

  batchAvailable(b: InventoryBatch): number {
    return availableQty(b);
  }
}
