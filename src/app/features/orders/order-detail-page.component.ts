import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { AllocationPlan, planFefoAllocation, remainingItemQty } from '../../core/domain/allocation';
import { evaluateCreditExposure } from '../../core/domain/credit';
import { BatchEligibility, evaluateBatch } from '../../core/domain/eligibility';
import { PriceAuditResult, auditOrderItemPricing, resolveUnitPrice } from '../../core/domain/pricing';
import { I18nService } from '../../core/i18n/i18n.service';
import { InventoryBatch, Order, OrderItem } from '../../core/models/models';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

export type OrderDetailTab = 'allocation' | 'fulfillment' | 'substitutions';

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

@Component({
  selector: 'app-order-detail-page',
  imports: [FormsModule, ReactiveFormsModule, DecimalPipe, RouterLink],
  templateUrl: './order-detail-page.component.html',
  styleUrl: './order-detail-page.component.css',
})
export class OrderDetailPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(FormBuilder);

  readonly orderId = signal<string>('');
  readonly activeTab = signal<OrderDetailTab>('allocation');
  readonly manualAllocQty = signal<Record<string, number>>({});
  readonly dispatchQty = signal<Record<string, number>>({});

  readonly subModalTarget = signal<{ order: Order; item: OrderItem } | null>(null);
  readonly subForm = this.fb.group({
    proposedProductId: ['', Validators.required],
    proposedQty: [1, [Validators.required, Validators.min(1)]],
    reason: ['Insufficient eligible stock on requested product'],
  });
  private readonly subFormValue = toSignal(this.subForm.valueChanges, {
    initialValue: this.subForm.getRawValue(),
  });

  constructor() {
    this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const id = params.get('id');
      if (id) this.orderId.set(id);
    });
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const tab = params.get('tab');
      if (tab === 'allocation' || tab === 'fulfillment' || tab === 'substitutions') {
        this.activeTab.set(tab);
      }
    });
  }

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  readonly order = computed<Order | null>(
    () => this.store.orders().find((o) => o.id === this.orderId()) ?? null,
  );

  readonly customer = computed(() => {
    const o = this.order();
    return o ? this.store.customerMap().get(o.customerId) ?? null : null;
  });

  readonly exposure = computed(() => {
    const c = this.customer();
    return c ? evaluateCreditExposure(c, this.store.orders()) : null;
  });

  readonly fulfillments = computed(() => {
    const id = this.order()?.id;
    return id ? this.store.fulfillments().filter((f) => f.orderId === id) : [];
  });

  readonly substitutions = computed(() => {
    const id = this.order()?.id;
    return id ? this.store.substitutions().filter((s) => s.orderId === id) : [];
  });

  readonly lines = computed<LineView[]>(() => {
    const order = this.order();
    const customer = this.customer();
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
    const order = this.order();
    if (!order) return false;
    const hasSessionAllocs = this.store.allocations().some((a) => a.orderId === order.id);
    return order.status === 'ALLOCATED' && !hasSessionAllocs;
  });

  readonly canDispatchAny = computed(() => {
    const order = this.order();
    if (!order || order.status === 'ON_HOLD' || order.status === 'CANCELLED' || order.status === 'FULFILLED') {
      return false;
    }
    if (this.isLegacyPreAllocated()) return true;
    return this.lines().some((l) => l.sessionAllocatedQty > 0);
  });

  readonly subPreviewPrice = computed(() => {
    const target = this.subModalTarget();
    const catalog = this.store.catalog();
    const product = this.store.productMap().get(this.subFormValue().proposedProductId ?? '');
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

  getManualQty(line: LineView, row: BatchRowView): number {
    const key = `${line.item.id}:${row.batch.id}`;
    const existing = this.manualAllocQty()[key];
    return existing !== undefined ? existing : Math.max(0, Math.min(line.remainingNeeded, row.eligibility.availableQty));
  }

  setManualQty(itemId: string, batchId: string, val: number): void {
    this.manualAllocQty.update((m) => ({ ...m, [`${itemId}:${batchId}`]: Number(val) }));
  }

  async onManualAllocate(order: Order, line: LineView, row: BatchRowView): Promise<void> {
    await this.store.allocateBatch({
      orderId: order.id,
      orderItemId: line.item.id,
      batchId: row.batch.id,
      quantity: this.getManualQty(line, row),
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

  maxDispatchable(line: LineView): number {
    if (this.isLegacyPreAllocated()) return Math.max(0, line.item.requestedQty - line.fulfilledQty);
    return line.sessionAllocatedQty;
  }

  getDispatchQty(line: LineView): number {
    const val = this.dispatchQty()[line.item.id];
    return val !== undefined ? val : this.maxDispatchable(line);
  }

  setDispatchQty(itemId: string, val: number): void {
    this.dispatchQty.update((m) => ({ ...m, [itemId]: Number(val) }));
  }

  async onDispatchShipment(order: Order): Promise<void> {
    const items = this.lines()
      .map((line) => ({ orderItemId: line.item.id, quantity: this.getDispatchQty(line) }))
      .filter((i) => i.quantity > 0);
    if (items.length === 0) return;
    const res = await this.store.dispatchFulfillment(order, items);
    if (res.ok) this.dispatchQty.set({});
  }

  openSubModal(order: Order, item: OrderItem): void {
    const product = this.store.productMap().get(item.productId);
    const allProducts = (this.store.catalog()?.products ?? []).filter((p) => p.active && p.id !== item.productId);
    const preferred = product?.substitutableWith.find((id) => id !== item.productId);
    this.subForm.reset({
      proposedProductId: preferred ?? allProducts[0]?.id ?? '',
      proposedQty: Math.max(1, item.requestedQty - (item.fulfilledQty ?? 0)),
      reason: 'Insufficient eligible stock on requested product',
    });
    this.subModalTarget.set({ order, item });
  }

  async submitSubstitution(): Promise<void> {
    const target = this.subModalTarget();
    if (!target || this.subForm.invalid) return;
    const v = this.subForm.getRawValue();
    const res = await this.store.proposeSubstitution({
      orderId: target.order.id,
      orderItemId: target.item.id,
      proposedProductId: v.proposedProductId ?? '',
      proposedQty: Number(v.proposedQty ?? 1),
      reason: v.reason ?? undefined,
    });
    if (res.ok) {
      this.subModalTarget.set(null);
      this.activeTab.set('substitutions');
    }
  }

  availableSubstituteProducts(currentProductId: string) {
    const current = this.store.productMap().get(currentProductId);
    const recommended = new Set(current?.substitutableWith ?? []);
    return (this.store.catalog()?.products ?? [])
      .filter((p) => p.active && p.id !== currentProductId)
      .map((p) => ({ product: p, recommended: recommended.has(p.id) }))
      .sort((a, b) => Number(b.recommended) - Number(a.recommended) || a.product.name.localeCompare(b.product.name));
  }
}
