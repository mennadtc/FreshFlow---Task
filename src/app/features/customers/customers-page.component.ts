import { DecimalPipe } from '@angular/common';
import { Component, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { evaluateCreditExposure } from '../../core/domain/credit';
import { resolveUnitPrice } from '../../core/domain/pricing';
import { Customer } from '../../core/models/models';
import { I18nService } from '../../core/i18n/i18n.service';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

@Component({
  selector: 'app-customers-page',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './customers-page.component.html',
  styleUrl: './customers-page.component.css',
})
export class CustomersPageComponent implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly route = inject(ActivatedRoute);

  readonly activeTab = signal<'credit' | 'pricing'>('credit');
  readonly onlyRisk = signal(false);
  readonly paymentAmounts = signal<Record<string, number>>({});

  // Interactive Pricing Simulator
  readonly simCustomerId = signal('CUST-002');
  readonly simProductId = signal('P-005');
  readonly simDate = signal('2026-12-01');

  constructor() {
    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      this.onlyRisk.set(params.get('filter') === 'RISK');
      const tab = params.get('tab');
      if (tab === 'credit' || tab === 'pricing') this.activeTab.set(tab);
    });
  }

  ngOnInit(): void {
    if (this.store.catalog()) void this.store.loadAll(true);
  }

  readonly customerRows = computed(() => {
    const orders = this.store.orders();
    const riskOnly = this.onlyRisk();
    return this.store
      .customers()
      .map((customer) => ({
        customer,
        exposure: evaluateCreditExposure(customer, orders),
      }))
      .filter((r) => !riskOnly || r.exposure.onHold || r.exposure.overLimit || r.exposure.utilizationPercent >= 85);
  });

  readonly simulatedPrice = computed(() => {
    const catalog = this.store.catalog();
    const customer = this.store.customerMap().get(this.simCustomerId());
    const product = this.store.productMap().get(this.simProductId());
    if (!catalog || !customer || !product) return null;

    return resolveUnitPrice({
      product,
      customer,
      agreements: catalog.pricingAgreements,
      promotions: catalog.promotions,
      asOfDate: this.simDate(),
    });
  });

  getPaymentAmount(customerId: string): number {
    const existing = this.paymentAmounts()[customerId];
    if (existing !== undefined) return existing;
    const row = this.customerRows().find((r) => r.customer.id === customerId);
    if (row?.exposure.overLimit) {
      return Math.ceil(Math.abs(row.exposure.availableCredit));
    }
    return 5000;
  }

  excessAmount(availableCredit: number): number {
    return Math.ceil(Math.max(0, -availableCredit));
  }

  setPaymentAmount(customerId: string, val: number): void {
    this.paymentAmounts.update((m) => ({ ...m, [customerId]: Number(val) }));
  }

  async onRecordPayment(customer: Customer): Promise<void> {
    const amt = this.getPaymentAmount(customer.id);
    if (amt <= 0) return;
    await this.store.recordCustomerPayment(customer.id, amt);
  }

  async onToggleHold(customer: Customer): Promise<void> {
    const next = customer.status === 'ON_HOLD' ? 'ACTIVE' : 'ON_HOLD';
    await this.store.updateCustomerStatus(customer, next);
  }
}
