import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, FormsModule, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { planFefoAllocation } from '../../core/domain/allocation';
import { computeOrderTotal, validateCreditForAmount } from '../../core/domain/credit';
import { PriceResolution, auditOrderItemPricing, resolveUnitPrice } from '../../core/domain/pricing';
import { I18nService } from '../../core/i18n/i18n.service';
import { Order, OrderStatus } from '../../core/models/models';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

@Component({
  selector: 'app-orders-page',
  imports: [FormsModule, ReactiveFormsModule, DecimalPipe, RouterLink],
  templateUrl: './orders-page.component.html',
  styleUrl: './orders-page.component.css',
})
export class OrdersPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly fb = inject(FormBuilder);

  readonly search = signal('');
  readonly statusFilter = signal<OrderStatus | 'ALL'>('ALL');

  readonly showNewOrderModal = signal(false);
  readonly newOrderForm = this.fb.group({
    customerId: ['CUST-002', Validators.required],
    requestedDeliveryDate: ['2026-12-05', Validators.required],
    allowInsufficientStock: [false],
    lines: this.fb.array([
      this.fb.group({
        productId: ['P-005', Validators.required],
        quantity: [10, [Validators.required, Validators.min(1)]],
      }),
    ]),
  });
  private readonly newOrderFormValue = toSignal(this.newOrderForm.valueChanges, {
    initialValue: this.newOrderForm.getRawValue(),
  });

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const orderId = params.get('orderId');
      if (orderId) {
        void this.router.navigate(['/orders', orderId]);
        return;
      }
      const status = params.get('status') as OrderStatus | 'ALL' | null;
      if (status) this.onStatusFilterChange(status);
    });
  }

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  get draftLinesArray(): FormArray {
    return this.newOrderForm.get('lines') as FormArray;
  }

  onSearchChange(value: string): void {
    this.search.set(value);
    const st = this.statusFilter();
    void this.store.fetchFilteredOrders({ search: value, status: st === 'ALL' ? undefined : st });
  }

  onStatusFilterChange(value: OrderStatus | 'ALL'): void {
    this.statusFilter.set(value);
    void this.store.fetchFilteredOrders({ search: this.search(), status: value === 'ALL' ? undefined : value });
  }

  readonly filteredOrders = computed(() => {
    const asyncList = this.store.filteredOrders();
    if (asyncList !== null) return asyncList;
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

  readonly draftOrderPreview = computed(() => {
    const catalog = this.store.catalog();
    const val = this.newOrderFormValue();
    const customer = this.store.customerMap().get(val.customerId ?? '');
    if (!catalog || !customer) return null;

    const refDate = this.store.referenceDate();
    const deliveryDate = val.requestedDeliveryDate || refDate;
    const products = this.store.productMap();
    const batches = this.store.batches();

    const lines = (val.lines ?? []).map((line, idx) => {
      const qty = Math.max(0, Number(line?.quantity ?? 0));
      const product = products.get(line?.productId ?? '');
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
            item: { id: `DRAFT-${idx}`, productId: product.id, requestedQty: qty },
            alreadyAllocatedQty: 0,
            ctx: { deliveryDate, referenceDate: refDate, basis: this.store.shelfLifeBasis() },
          })
        : null;
      const lineTotal = price ? Math.round(price.unitPrice * qty * 100) / 100 : 0;
      return { line, product, price, plan, lineTotal };
    });

    const totalAmount = Math.round(lines.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
    const creditCheck = validateCreditForAmount(customer, this.store.orders(), totalAmount);
    const hasShortfall = lines.some((l) => (l.plan?.shortfallQty ?? 0) > 0);

    return { customer, lines, totalAmount, creditCheck, hasShortfall, allowShortfall: Boolean(val.allowInsufficientStock) };
  });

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

  statusBadgeClass(status: string): string {
    switch (status) {
      case 'ALLOCATED':
      case 'FULFILLED':
        return 'badge badge-success';
      case 'PARTIALLY_FULFILLED':
        return 'badge badge-info';
      case 'PENDING_REVIEW':
        return 'badge badge-warning';
      case 'ON_HOLD':
      case 'CANCELLED':
        return 'badge badge-danger';
      default:
        return 'badge badge-neutral';
    }
  }

  openNewOrderModal(): void {
    const firstActive = this.store.customers().find((c) => c.status === 'ACTIVE');
    this.draftLinesArray.clear();
    this.draftLinesArray.push(
      this.fb.group({
        productId: ['P-005', Validators.required],
        quantity: [10, [Validators.required, Validators.min(1)]],
      }),
    );
    this.newOrderForm.patchValue({
      customerId: firstActive?.id ?? 'CUST-002',
      requestedDeliveryDate: '2026-12-05',
      allowInsufficientStock: false,
    });
    this.showNewOrderModal.set(true);
  }

  addDraftLine(): void {
    const used = new Set(this.draftLinesArray.controls.map((c) => c.get('productId')?.value as string));
    const nextProd = (this.store.catalog()?.products ?? []).find((p) => p.active && !used.has(p.id));
    if (!nextProd) return;
    this.draftLinesArray.push(
      this.fb.group({
        productId: [nextProd.id, Validators.required],
        quantity: [10, [Validators.required, Validators.min(1)]],
      }),
    );
  }

  removeDraftLine(index: number): void {
    this.draftLinesArray.removeAt(index);
  }

  async submitNewOrder(): Promise<void> {
    if (this.newOrderForm.invalid) return;
    const val = this.newOrderForm.getRawValue();
    const res = await this.store.createOrder({
      customerId: val.customerId ?? '',
      requestedDeliveryDate: val.requestedDeliveryDate ?? '',
      items: (val.lines ?? []).map((l) => ({
        productId: l?.productId ?? '',
        quantity: Number(l?.quantity ?? 0),
      })),
      allowInsufficientStock: Boolean(val.allowInsufficientStock),
    });
    if (res.ok) {
      this.showNewOrderModal.set(false);
      void this.router.navigate(['/orders', res.data.id]);
    }
  }
}
