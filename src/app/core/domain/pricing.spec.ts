import seed from '../data/seed-data.json';
import { SeedData } from '../models/models';
import { auditOrderItemPricing, resolveUnitPrice } from './pricing';

const data = seed as unknown as SeedData;

const customer = (id: string) => data.customers.find((c) => c.id === id)!;
const product = (id: string) => data.products.find((p) => p.id === id)!;

describe('pricing engine', () => {
  it('applies contract agreement without stacking promo when stacking is disallowed (CUST-001 + P-001)', () => {
    const res = resolveUnitPrice({
      product: product('P-001'),
      customer: customer('CUST-001'),
      agreements: data.pricingAgreements,
      promotions: data.promotions,
      asOfDate: '2026-12-01',
    });

    expect(res.source).toBe('CONTRACT');
    expect(res.unitPrice).toBe(85);
    expect(res.appliedAgreement?.id).toBe('AGR-001');
    expect(res.appliedPromotion).toBeUndefined();
    expect(res.ignoredPromotionReason).toContain('stacking');
  });

  it('stacks promotion on top of contract price when BOTH customer and agreement allow stacking (CUST-002 + P-005)', () => {
    const res = resolveUnitPrice({
      product: product('P-005'),
      customer: customer('CUST-002'),
      agreements: data.pricingAgreements,
      promotions: data.promotions,
      asOfDate: '2026-12-01',
    });

    expect(res.source).toBe('CONTRACT_PLUS_PROMO');
    expect(res.unitPrice).toBe(35.15); // 37 * 0.95
    expect(res.appliedAgreement?.id).toBe('AGR-003');
    expect(res.appliedPromotion?.id).toBe('PROMO-002');
  });

  it('does not stack promo if agreement allows it but customer disallows it', () => {
    const c = { ...customer('CUST-006'), allowContractPromotionStacking: false };
    const agr = { ...data.pricingAgreements.find((a) => a.id === 'AGR-005')!, allowPromotionStacking: true };
    const promo = {
      id: 'PROMO-X',
      productId: 'P-009',
      discountPercent: 10,
      validFrom: '2026-12-01',
      validTo: '2026-12-10',
      active: true,
    };

    const res = resolveUnitPrice({
      product: product('P-009'),
      customer: c,
      agreements: [agr],
      promotions: [promo],
      asOfDate: '2026-12-01',
    });

    expect(res.source).toBe('CONTRACT');
    expect(res.unitPrice).toBe(195);
    expect(res.stackingAllowed).toBe(false);
  });

  it('applies active promotion over base price when no contract agreement exists (CUST-003 + P-008)', () => {
    const res = resolveUnitPrice({
      product: product('P-008'),
      customer: customer('CUST-003'),
      agreements: data.pricingAgreements,
      promotions: data.promotions,
      asOfDate: '2026-12-01',
    });

    expect(res.source).toBe('PROMOTION');
    expect(res.unitPrice).toBe(108); // 120 * 0.90
    expect(res.appliedPromotion?.id).toBe('PROMO-003');
  });

  it('falls back to basePrice when agreements and promotions are expired or absent', () => {
    const res = resolveUnitPrice({
      product: product('P-008'),
      customer: customer('CUST-003'),
      agreements: data.pricingAgreements,
      promotions: data.promotions,
      asOfDate: '2026-12-20',
    });

    expect(res.source).toBe('BASE');
    expect(res.unitPrice).toBe(120);
  });

  it('picks highest-priority agreement when multiple agreements overlap', () => {
    const res = resolveUnitPrice({
      product: product('P-001'),
      customer: customer('CUST-001'),
      agreements: [
        ...data.pricingAgreements,
        {
          id: 'AGR-999',
          customerId: 'CUST-001',
          productId: 'P-001',
          unitPrice: 78,
          validFrom: '2026-12-01',
          validTo: '2026-12-10',
          priority: 200,
          allowPromotionStacking: false,
        },
      ],
      promotions: data.promotions,
      asOfDate: '2026-12-01',
    });

    expect(res.appliedAgreement?.id).toBe('AGR-999');
    expect(res.unitPrice).toBe(78);
  });

  it('audits historical order snapshots and flags missed promotion/contract pricing (ORD-1014 OI-14-2)', () => {
    const ord1014 = data.orders.find((o) => o.id === 'ORD-1014')!;
    const item = ord1014.items.find((i) => i.id === 'OI-14-2')!; // P-008 at snapshot 120 on 2026-11-29 while PROMO-003 active
    const audit = auditOrderItemPricing({
      snapshotPrice: item.unitPriceSnapshot,
      orderCreatedAt: ord1014.createdAt,
      product: product('P-008'),
      customer: customer(ord1014.customerId),
      agreements: data.pricingAgreements,
      promotions: data.promotions,
    });

    expect(audit.matches).toBe(false);
    expect(audit.snapshotPrice).toBe(120);
    expect(audit.expectedPrice).toBe(108);
    expect(audit.deltaPerUnit).toBe(12);
  });
});
