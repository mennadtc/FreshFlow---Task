import { Customer, Order, OrderStatus } from '../models/models';
import { roundCurrency } from './pricing';

const RESERVING_STATUSES: ReadonlySet<OrderStatus> = new Set([
  'PENDING_REVIEW',
  'ALLOCATED',
  'PARTIALLY_FULFILLED',
  'ON_HOLD',
]);

export interface CreditExposure {
  customerId: string;
  creditLimit: number;
  outstandingBalance: number;
  activeReservations: number;
  totalExposure: number;
  availableCredit: number;
  utilizationPercent: number;
  overLimit: boolean;
  onHold: boolean;
}

export interface CreditCheckResult {
  allowed: boolean;
  code?: 'ACCOUNT_ON_HOLD' | 'CREDIT_BLOCK';
  message?: string;
  exposure: CreditExposure;
  projectedExposure: number;
  shortfall: number;
}

export const computeOrderTotal = (order: Pick<Order, 'items'>): number =>
  roundCurrency(order.items.reduce((sum, item) => sum + item.requestedQty * item.unitPriceSnapshot, 0));

export const computeOrderRemainingValue = (order: Pick<Order, 'items'>): number =>
  roundCurrency(
    order.items.reduce(
      (sum, item) => sum + Math.max(0, item.requestedQty - (item.fulfilledQty ?? 0)) * item.unitPriceSnapshot,
      0,
    ),
  );

export function evaluateCreditExposure(customer: Customer, orders: Order[]): CreditExposure {
  const activeReservations = roundCurrency(
    orders
      .filter((o) => o.customerId === customer.id && RESERVING_STATUSES.has(o.status))
      .reduce((sum, o) => sum + o.creditReservation, 0),
  );
  const totalExposure = roundCurrency(customer.outstandingBalance + activeReservations);
  const availableCredit = roundCurrency(customer.creditLimit - totalExposure);
  const utilizationPercent =
    customer.creditLimit > 0 ? roundCurrency((totalExposure / customer.creditLimit) * 100) : 100;

  return {
    customerId: customer.id,
    creditLimit: customer.creditLimit,
    outstandingBalance: customer.outstandingBalance,
    activeReservations,
    totalExposure,
    availableCredit,
    utilizationPercent,
    overLimit: totalExposure > customer.creditLimit,
    onHold: customer.status === 'ON_HOLD',
  };
}

/**
 * Checks whether a new order (or incremental reservation delta) fits within the customer's credit limit.
 */
export function validateCreditForAmount(
  customer: Customer,
  orders: Order[],
  incrementalAmount: number,
): CreditCheckResult {
  const exposure = evaluateCreditExposure(customer, orders);
  const projectedExposure = roundCurrency(exposure.totalExposure + incrementalAmount);
  const shortfall = roundCurrency(Math.max(0, projectedExposure - customer.creditLimit));

  if (customer.status === 'ON_HOLD') {
    return {
      allowed: false,
      code: 'ACCOUNT_ON_HOLD',
      message: `${customer.name} is ON HOLD. Credit transactions are blocked.`,
      exposure,
      projectedExposure,
      shortfall,
    };
  }

  if (projectedExposure > customer.creditLimit) {
    return {
      allowed: false,
      code: 'CREDIT_BLOCK',
      message: `${customer.name} would exceed credit limit (${projectedExposure} / ${customer.creditLimit} EGP; shortfall ${shortfall} EGP).`,
      exposure,
      projectedExposure,
      shortfall,
    };
  }

  return {
    allowed: true,
    exposure,
    projectedExposure,
    shortfall: 0,
  };
}

/**
 * Checks whether allocating stock to an existing order is permitted under customer status and credit limits.
 * Accounts for whichever is larger between the order's creditReservation and its remaining unfulfilled value.
 */
export function validateCreditForAllocation(customer: Customer, orders: Order[], targetOrder: Order): CreditCheckResult {
  const otherReservations = roundCurrency(
    orders
      .filter((o) => o.customerId === customer.id && o.id !== targetOrder.id && RESERVING_STATUSES.has(o.status))
      .reduce((sum, o) => sum + o.creditReservation, 0),
  );
  const exposure = evaluateCreditExposure(customer, orders);
  const remainingValue = computeOrderRemainingValue(targetOrder);
  const effectiveTargetReservation = Math.max(targetOrder.creditReservation, remainingValue);
  const projectedExposure = roundCurrency(customer.outstandingBalance + otherReservations + effectiveTargetReservation);
  const shortfall = roundCurrency(Math.max(0, projectedExposure - customer.creditLimit));

  if (customer.status === 'ON_HOLD') {
    return {
      allowed: false,
      code: 'ACCOUNT_ON_HOLD',
      message: `${customer.name} is on hold. Allocation is blocked.`,
      exposure,
      projectedExposure,
      shortfall,
    };
  }

  if (projectedExposure > customer.creditLimit) {
    return {
      allowed: false,
      code: 'CREDIT_BLOCK',
      message: `${customer.name} exceeds credit limit (${projectedExposure} / ${customer.creditLimit} EGP).`,
      exposure,
      projectedExposure,
      shortfall,
    };
  }

  return {
    allowed: true,
    exposure,
    projectedExposure,
    shortfall: 0,
  };
}
