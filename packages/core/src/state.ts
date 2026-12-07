import { USDC_ASSET } from './constants.js';
import type { Order, OrderState, Payment } from './types.js';

// Circle USDC: the code AND the issuer. USDC from any other issuer is another asset.
export function isUsdc(p: Payment): boolean {
  return p.asset === USDC_ASSET;
}

// A payment in a ledger that closed after expiry. One closing exactly at expiry is in the window.
export function isLate(order: Pick<Order, 'expiresAt'>, p: Payment): boolean {
  return p.ledgerCloseTime > order.expiresAt;
}

// Any asset other than Circle USDC is flagged for refund and never counted.
export function needsRefund(p: Payment): boolean {
  return !isUsdc(p);
}

// The USDC total received up to expiry, in stroops.
export function receivedUsdc(order: Pick<Order, 'expiresAt' | 'payments'>): bigint {
  let total = 0n;
  for (const p of order.payments) {
    if (isUsdc(p) && !isLate(order, p)) total += p.amount;
  }
  return total;
}

// The state is a pure function of the payments and the finality flag, so it does not depend on the
// order the payments arrived in. CONFIRMED is exact bigint equality: no tolerance.
export function evaluateState(order: Pick<Order, 'amount' | 'expiresAt' | 'payments' | 'finalized'>): OrderState {
  const inWindow = order.payments.filter((p) => !isLate(order, p)).length;
  if (inWindow === 0) return order.finalized ? 'EXPIRED' : 'WAITING';
  const received = receivedUsdc(order);
  if (received === 0n) return 'WRONG_ASSET';
  if (received < order.amount) return 'UNDERPAID';
  if (received > order.amount) return 'OVERPAID';
  return 'CONFIRMED';
}

// Lists a payment on the order and updates the cached state. False if this payment (by Horizon
// operation id) is already listed. Late payments are listed too; they never change the state.
export function addPayment(order: Order, payment: Payment): boolean {
  if (order.payments.some((p) => p.id === payment.id)) return false;
  order.payments.push(payment);
  order.state = evaluateState(order);
  return true;
}

// Marks the order final once a ledger closed after expiry has been drained. WAITING becomes
// EXPIRED; every other state stays as it is. False if the order was already final.
export function finalize(order: Order): boolean {
  if (order.finalized) return false;
  order.finalized = true;
  order.state = evaluateState(order);
  return true;
}

// JSON with every bigint (order id, amounts) as a decimal string.
export function serializeOrder(order: Order): string {
  return JSON.stringify(order, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value));
}

type StoredPayment = Omit<Payment, 'amount' | 'sourceAmount'> & { amount: string; sourceAmount?: string };
type StoredOrder = Omit<Order, 'id' | 'amount' | 'payments'> & { id: string; amount: string; payments: StoredPayment[] };

// The inverse of serializeOrder.
export function deserializeOrder(json: string): Order {
  const order = JSON.parse(json) as StoredOrder;
  return {
    ...order,
    id: BigInt(order.id),
    amount: BigInt(order.amount),
    payments: order.payments.map(({ amount, sourceAmount, ...p }) => ({
      ...p,
      amount: BigInt(amount),
      ...(sourceAmount === undefined ? {} : { sourceAmount: BigInt(sourceAmount) }),
    })),
  };
}
