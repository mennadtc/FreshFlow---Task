import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject } from '@angular/core';
import { RouterLink } from '@angular/router';
import { computeOrderTotal, evaluateCreditExposure } from '../../core/domain/credit';
import { I18nService } from '../../core/i18n/i18n.service';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

@Component({
  selector: 'app-overview-page',
  imports: [RouterLink, DecimalPipe],
  templateUrl: './overview-page.component.html',
  styleUrl: './overview-page.component.css',
})
export class OverviewPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  readonly attentionOrders = computed(() =>
    this.store
      .orders()
      .filter((o) => o.status === 'PENDING_REVIEW' || o.status === 'ON_HOLD')
      .slice(0, 6)
      .map((order) => ({
        order,
        customerName: this.store.customerMap().get(order.customerId)?.name ?? order.customerId,
        total: computeOrderTotal(order),
      })),
  );

  readonly expiringPreview = computed(() => this.store.atRiskBatches().slice(0, 6));

  readonly pendingSubs = computed(() =>
    this.store.substitutions().filter((s) => s.status === 'PENDING_CUSTOMER_APPROVAL'),
  );

  readonly riskCustomers = computed(() => {
    const orders = this.store.orders();
    return this.store
      .customers()
      .map((customer) => ({ customer, exposure: evaluateCreditExposure(customer, orders) }))
      .filter((r) => r.exposure.onHold || r.exposure.overLimit || r.exposure.utilizationPercent >= 85);
  });

  readonly readyDispatchCount = computed(
    () =>
      this.store
        .orders()
        .filter((o) => o.status === 'ALLOCATED' || o.status === 'PARTIALLY_FULFILLED').length,
  );
}
