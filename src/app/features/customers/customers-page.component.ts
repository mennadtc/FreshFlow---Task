import { DecimalPipe } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { evaluateCreditExposure } from '../../core/domain/credit';
import { resolveUnitPrice } from '../../core/domain/pricing';
import { Customer } from '../../core/models/models';
import { FreshFlowStore } from '../../core/state/fresh-flow.store';

@Component({
  selector: 'app-customers-page',
  imports: [FormsModule, DecimalPipe],
  templateUrl: './customers-page.component.html',
  styleUrl: './customers-page.component.css',
})
export class CustomersPageComponent {
  readonly store = inject(FreshFlowStore);

  readonly paymentAmounts = signal<Record<string, number>>({});

  // Interactive Pricing Simulator
  readonly simCustomerId = signal('CUST-002');
  readonly simProductId = signal('P-005');
  readonly simDate = signal('2026-12-01');

  readonly customerRows = computed(() => {
    const orders = this.store.orders();
    return this.store.customers().map((customer) => ({
      customer,
      exposure: evaluateCreditExposure(customer, orders),
    }));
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
    return this.paymentAmounts()[customerId] ?? 5000;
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
