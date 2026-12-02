import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { ExpiryUrgency, classifyBatchExpiry } from '../../core/domain/allocation';
import { availableQty, evaluateBatch } from '../../core/domain/eligibility';
import { BatchStatus, InventoryBatch } from '../../core/models/models';
import { I18nService } from '../../core/i18n/i18n.service';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

@Component({
  selector: 'app-inventory-page',
  imports: [FormsModule, DecimalPipe, RouterLink],
  templateUrl: './inventory-page.component.html',
  styleUrl: './inventory-page.component.css',
})
export class InventoryPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly route = inject(ActivatedRoute);

  readonly search = signal('');
  readonly warehouseFilter = signal('ALL');
  readonly urgencyFilter = signal<ExpiryUrgency | 'ALL'>('ALL');
  readonly statusFilter = signal<BatchStatus | 'ALL'>('ALL');

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const urg = params.get('urgency');
      if (urg === 'EXPIRED' || urg === 'CRITICAL' || urg === 'URGENT' || urg === 'WARNING' || urg === 'HEALTHY') {
        this.urgencyFilter.set(urg);
      } else if (urg === 'ALL') {
        this.urgencyFilter.set('ALL');
      }
    });
  }

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  readonly enrichedBatches = computed(() => {
    const ref = this.store.referenceDate();
    const products = this.store.productMap();
    const customers = this.store.customerMap();
    const orders = this.store.orders().filter(
      (o) => o.status === 'PENDING_REVIEW' || o.status === 'PARTIALLY_FULFILLED',
    );
    const basis = this.store.shelfLifeBasis();

    return this.store
      .batches()
      .map((batch) => {
        const product = products.get(batch.productId);
        const expiry = classifyBatchExpiry(batch, ref, product);

        // Find open orders needing this product where this batch passes shelf-life/delivery rules
        const matchingOrders = orders
          .filter((o) => {
            const cust = customers.get(o.customerId);
            if (!cust || cust.status === 'ON_HOLD') return false;
            const needsProduct = o.items.some(
              (i) => i.productId === batch.productId && i.requestedQty - (i.fulfilledQty ?? 0) > 0,
            );
            if (!needsProduct) return false;
            return evaluateBatch(batch, cust, {
              deliveryDate: o.requestedDeliveryDate,
              referenceDate: ref,
              basis,
            }).eligible;
          })
          .map((o) => o.id);

        return {
          batch,
          productName: product?.name ?? batch.productId,
          productSku: product?.sku ?? '',
          unit: product?.unit ?? '',
          expiry,
          available: availableQty(batch),
          matchingOrders,
        };
      })
      .sort((a, b) => a.expiry.daysToExpiry - b.expiry.daysToExpiry || a.batch.id.localeCompare(b.batch.id));
  });

  readonly filteredBatches = computed(() => {
    const q = this.search().trim().toLowerCase();
    const wh = this.warehouseFilter();
    const urg = this.urgencyFilter();
    const st = this.statusFilter();

    return this.enrichedBatches().filter((row) => {
      if (wh !== 'ALL' && row.batch.warehouseId !== wh) return false;
      if (urg !== 'ALL' && row.expiry.urgency !== urg) return false;
      if (st !== 'ALL' && row.batch.status !== st) return false;
      if (q) {
        const match =
          row.batch.id.toLowerCase().includes(q) ||
          row.productName.toLowerCase().includes(q) ||
          row.productSku.toLowerCase().includes(q);
        if (!match) return false;
      }
      return true;
    });
  });

  readonly totalAvailableUnits = computed(() =>
    this.enrichedBatches().reduce((s, r) => s + r.available, 0),
  );

  readonly quarantinedCount = computed(
    () => this.store.batches().filter((b) => b.status !== 'AVAILABLE').length,
  );

  urgencyBadgeClass(u: ExpiryUrgency): string {
    switch (u) {
      case 'EXPIRED':
      case 'CRITICAL':
        return 'badge badge-danger';
      case 'URGENT':
      case 'WARNING':
        return 'badge badge-warning';
      default:
        return 'badge badge-success';
    }
  }

  onStatusChange(batch: InventoryBatch, event: Event): void {
    const status = (event.target as HTMLSelectElement).value as BatchStatus;
    if (status === batch.status) return;
    void this.store.updateBatchStatus(batch, status);
  }
}
