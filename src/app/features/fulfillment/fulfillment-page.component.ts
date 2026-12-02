import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { I18nService } from '../../core/i18n/i18n.service';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

export type FulfillmentTab = 'ready' | 'history' | 'subs';

@Component({
  selector: 'app-fulfillment-page',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './fulfillment-page.component.html',
  styleUrl: './fulfillment-page.component.css',
})
export class FulfillmentPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly route = inject(ActivatedRoute);

  readonly activeTab = signal<FulfillmentTab>('ready');

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const tab = params.get('tab');
      if (tab === 'ready' || tab === 'history' || tab === 'subs') {
        this.activeTab.set(tab);
      }
    });
  }

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  readonly readyOrders = computed(() => {
    const allocs = this.store.allocations();
    return this.store
      .orders()
      .filter((o) => {
        if (o.status === 'ALLOCATED' || o.status === 'PARTIALLY_FULFILLED') return true;
        return allocs.some((a) => a.orderId === o.id) && o.status !== 'CANCELLED' && o.status !== 'FULFILLED';
      })
      .map((order) => {
        const customerName = this.store.customerMap().get(order.customerId)?.name ?? order.customerId;
        const requested = order.items.reduce((s, i) => s + i.requestedQty, 0);
        const fulfilled = order.items.reduce((s, i) => s + (i.fulfilledQty ?? 0), 0);
        const sessionAlloc = allocs.filter((a) => a.orderId === order.id).reduce((s, a) => s + a.quantity, 0);
        return { order, customerName, requested, fulfilled, sessionAlloc };
      });
  });

  readonly allFulfillments = computed(() =>
    [...this.store.fulfillments()].sort((a, b) => b.dispatchedAt.localeCompare(a.dispatchedAt)),
  );

  readonly allSubstitutions = computed(() => this.store.substitutions());

  orderVersion(orderId: string): number {
    return this.store.orders().find((o) => o.id === orderId)?.version ?? 1;
  }

  statusBadgeClass(status: string): string {
    switch (status) {
      case 'ALLOCATED':
      case 'APPROVED':
      case 'DISPATCHED':
        return 'badge badge-success';
      case 'PARTIALLY_FULFILLED':
      case 'PENDING_CUSTOMER_APPROVAL':
        return 'badge badge-info';
      case 'REJECTED':
        return 'badge badge-danger';
      default:
        return 'badge badge-neutral';
    }
  }
}
