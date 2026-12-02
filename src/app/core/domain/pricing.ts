import { Customer, PricingAgreement, Product, Promotion } from '../models/models';

export type PriceSource = 'BASE' | 'CONTRACT' | 'PROMOTION' | 'CONTRACT_PLUS_PROMO';

export interface PriceResolution {
  unitPrice: number;
  basePrice: number;
  source: PriceSource;
  appliedAgreement?: PricingAgreement;
  appliedPromotion?: Promotion;
  stackingAllowed: boolean;
  ignoredPromotionReason?: string;
  savingsPerUnit: number;
}

export interface PriceAuditResult {
  matches: boolean;
  snapshotPrice: number;
  expectedPrice: number;
  deltaPerUnit: number;
  resolution: PriceResolution;
}

export const roundCurrency = (amount: number): number => Math.round(amount * 100) / 100;

const isDateInRange = (dateIso: string, fromIso: string, toIso: string): boolean => {
  const day = dateIso.slice(0, 10);
  return day >= fromIso.slice(0, 10) && day <= toIso.slice(0, 10);
};

/**
 * Resolves the authoritative unit price for a customer + product on a given date.
 * Precedence:
 *  1. Active customer-specific PricingAgreement (highest priority, then lowest price, then ID).
 *  2. Active product Promotion (highest discountPercent, then ID).
 *  3. Stacking occurs ONLY when BOTH customer and agreement explicitly allow stacking.
 */
export function resolveUnitPrice(params: {
  product: Product;
  customer: Customer;
  agreements: PricingAgreement[];
  promotions: Promotion[];
  asOfDate: string;
}): PriceResolution {
  const { product, customer, agreements, promotions, asOfDate } = params;

  const matchingAgreements = agreements
    .filter(
      (a) =>
        a.customerId === customer.id &&
        a.productId === product.id &&
        isDateInRange(asOfDate, a.validFrom, a.validTo),
    )
    .sort((a, b) => b.priority - a.priority || a.unitPrice - b.unitPrice || a.id.localeCompare(b.id));

  const matchingPromotions = promotions
    .filter((p) => p.active && p.productId === product.id && isDateInRange(asOfDate, p.validFrom, p.validTo))
    .sort((a, b) => b.discountPercent - a.discountPercent || a.id.localeCompare(b.id));

  const agreement = matchingAgreements[0];
  const promotion = matchingPromotions[0];

  if (agreement) {
    const stackingAllowed = Boolean(customer.allowContractPromotionStacking && agreement.allowPromotionStacking);
    if (promotion && stackingAllowed) {
      const unitPrice = roundCurrency(agreement.unitPrice * (1 - promotion.discountPercent / 100));
      return {
        unitPrice,
        basePrice: product.basePrice,
        source: 'CONTRACT_PLUS_PROMO',
        appliedAgreement: agreement,
        appliedPromotion: promotion,
        stackingAllowed: true,
        savingsPerUnit: roundCurrency(product.basePrice - unitPrice),
      };
    }

    const ignoredPromotionReason = promotion
      ? !customer.allowContractPromotionStacking
        ? `Customer ${customer.name} disallows contract + promotion stacking`
        : `Agreement ${agreement.id} disallows promotion stacking`
      : undefined;

    return {
      unitPrice: roundCurrency(agreement.unitPrice),
      basePrice: product.basePrice,
      source: 'CONTRACT',
      appliedAgreement: agreement,
      appliedPromotion: undefined,
      stackingAllowed,
      ignoredPromotionReason,
      savingsPerUnit: roundCurrency(product.basePrice - agreement.unitPrice),
    };
  }

  if (promotion) {
    const unitPrice = roundCurrency(product.basePrice * (1 - promotion.discountPercent / 100));
    return {
      unitPrice,
      basePrice: product.basePrice,
      source: 'PROMOTION',
      appliedPromotion: promotion,
      stackingAllowed: false,
      savingsPerUnit: roundCurrency(product.basePrice - unitPrice),
    };
  }

  return {
    unitPrice: roundCurrency(product.basePrice),
    basePrice: product.basePrice,
    source: 'BASE',
    stackingAllowed: false,
    savingsPerUnit: 0,
  };
}

/**
 * Compares a historical OrderItem snapshot against what the pricing rules compute
 * on the order's creation date (highlights discrepancies without mutating snapshots).
 */
export function auditOrderItemPricing(params: {
  snapshotPrice: number;
  orderCreatedAt: string;
  product: Product;
  customer: Customer;
  agreements: PricingAgreement[];
  promotions: Promotion[];
}): PriceAuditResult {
  const resolution = resolveUnitPrice({
    product: params.product,
    customer: params.customer,
    agreements: params.agreements,
    promotions: params.promotions,
    asOfDate: params.orderCreatedAt.slice(0, 10),
  });
  const deltaPerUnit = roundCurrency(params.snapshotPrice - resolution.unitPrice);
  return {
    matches: Math.abs(deltaPerUnit) < 0.01,
    snapshotPrice: params.snapshotPrice,
    expectedPrice: resolution.unitPrice,
    deltaPerUnit,
    resolution,
  };
}
