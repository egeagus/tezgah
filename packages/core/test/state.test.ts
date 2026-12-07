import { describe, expect, it } from 'vitest';
import { USDC_ASSET } from '../src/constants.js';
import {
  addPayment,
  deserializeOrder,
  evaluateState,
  finalize,
  isLate,
  isUsdc,
  needsRefund,
  receivedUsdc,
  serializeOrder,
} from '../src/state.js';
import { ORDER_STATES } from '../src/types.js';
import type { Order, Payment } from '../src/types.js';

// Public testnet accounts from the R1 and R4 research runs.
const MERCHANT = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX';
const CUSTOMER = 'GD7ID4XIIA4EKPWNO7OFHGTGB36UIVSXMU6A73IYX2FFVYCHQOJS47JW';
const OTHER_ISSUER = 'GB3W3YVX2ACPXFQEKJ7PXB53AGDZLJDKCZ3OLWGYIZVPRNJH4NINSYMZ';

const CREATED_AT = 1_796_647_000;
const E = CREATED_AT + 900;
const TEN = 100_000_000n; // 10 USDC in stroops

function newOrder(amount = TEN): Order {
  return {
    id: 12_345_678n,
    merchant: MERCHANT,
    amount,
    mode: 'muxed',
    createdLedger: 6_124_840,
    createdAt: CREATED_AT,
    expiresAt: E,
    payments: [],
    state: 'WAITING',
    finalized: false,
  };
}

let nextId = 26_305_991_788_199_936n;

function pay(amount: bigint, options: { asset?: string; at?: number } = {}): Payment {
  const id = (nextId++).toString();
  return {
    id,
    txHash: id.padStart(64, '0'),
    ledgerCloseTime: options.at ?? CREATED_AT + 60,
    from: CUSTOMER,
    kind: 'payment',
    asset: options.asset ?? USDC_ASSET,
    amount,
    matchedBy: 'muxed',
  };
}

const xlm = (amount: bigint, at?: number) => pay(amount, { asset: 'XLM', at });

function orderWith(...payments: Payment[]): Order {
  const order = newOrder();
  for (const p of payments) addPayment(order, p);
  return order;
}

function permutations<T>(items: T[]): T[][] {
  if (items.length <= 1) return [items];
  return items.flatMap((item, i) =>
    permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]),
  );
}

describe('order state', () => {
  it('a new order is WAITING', () => {
    const order = newOrder();
    expect(evaluateState(order)).toBe('WAITING');
    expect(receivedUsdc(order)).toBe(0n);
  });

  it('exact USDC is CONFIRMED', () => {
    const order = orderWith(pay(TEN));
    expect(order.state).toBe('CONFIRMED');
    expect(evaluateState(order)).toBe('CONFIRMED');
    expect(receivedUsdc(order)).toBe(TEN);
  });

  it('one stroop under is UNDERPAID and one over is OVERPAID', () => {
    expect(orderWith(pay(TEN - 1n)).state).toBe('UNDERPAID');
    expect(orderWith(pay(TEN + 1n)).state).toBe('OVERPAID');
  });

  it('a top-up turns UNDERPAID into CONFIRMED', () => {
    const order = orderWith(pay(60_000_000n));
    expect(order.state).toBe('UNDERPAID');
    expect(addPayment(order, pay(40_000_000n))).toBe(true);
    expect(order.state).toBe('CONFIRMED');
    expect(receivedUsdc(order)).toBe(TEN);
  });

  it('an extra payment turns CONFIRMED into OVERPAID', () => {
    const order = orderWith(pay(TEN));
    expect(order.state).toBe('CONFIRMED');
    addPayment(order, pay(1n));
    expect(order.state).toBe('OVERPAID');
  });

  it('only XLM is WRONG_ASSET', () => {
    const order = orderWith(xlm(TEN));
    expect(order.state).toBe('WRONG_ASSET');
    expect(receivedUsdc(order)).toBe(0n);
    expect(needsRefund(order.payments[0]!)).toBe(true);
  });

  it('XLM plus exact USDC is CONFIRMED with the XLM flagged for refund', () => {
    const order = orderWith(xlm(TEN), pay(TEN));
    expect(order.state).toBe('CONFIRMED');
    expect(order.payments.map(needsRefund)).toStrictEqual([true, false]);
    expect(order.payments.map(isUsdc)).toStrictEqual([false, true]);
    expect(receivedUsdc(order)).toBe(TEN);
  });

  it('only foreign-issuer USDC is WRONG_ASSET', () => {
    const foreign = pay(TEN, { asset: `USDC:${OTHER_ISSUER}` });
    const order = orderWith(foreign);
    expect(order.state).toBe('WRONG_ASSET');
    expect(isUsdc(foreign)).toBe(false);
    expect(needsRefund(foreign)).toBe(true);
  });

  it('state is independent of arrival order', () => {
    const sets: [Payment[], string][] = [
      [[xlm(TEN), pay(40_000_000n), pay(60_000_000n), pay(TEN, { at: E + 1 })], 'CONFIRMED'],
      [[xlm(TEN), pay(40_000_000n), pay(TEN, { at: E + 1 })], 'UNDERPAID'],
      [[pay(TEN), pay(1n), xlm(TEN)], 'OVERPAID'],
      [[xlm(TEN), pay(TEN, { asset: `USDC:${OTHER_ISSUER}` }), pay(TEN, { at: E + 5 })], 'WRONG_ASSET'],
    ];
    for (const [payments, expected] of sets) {
      for (const arrival of permutations(payments)) {
        const order = orderWith(...arrival);
        expect(order.state).toBe(expected);
        expect(receivedUsdc(order)).toBe(receivedUsdc(orderWith(...payments)));
      }
    }
  });

  it('several payments are all listed', () => {
    const counted = pay(TEN);
    const refund = xlm(5_000_000n);
    const late = pay(TEN, { at: E + 1 });
    const order = orderWith(counted, refund, late);
    expect(order.payments).toStrictEqual([counted, refund, late]);
    expect(order.payments.map(needsRefund)).toStrictEqual([false, true, false]);
    expect(order.payments.map((p) => isLate(order, p))).toStrictEqual([false, false, true]);
    expect(receivedUsdc(order)).toBe(TEN);
    expect(order.state).toBe('CONFIRMED');
  });

  it('a payment in the ledger that closes exactly at expiry counts', () => {
    const order = orderWith(pay(TEN, { at: E }));
    expect(isLate(order, order.payments[0]!)).toBe(false);
    expect(order.state).toBe('CONFIRMED');
    finalize(order);
    expect(order.state).toBe('CONFIRMED');
  });

  it('a late payment is listed and not counted', () => {
    const order = orderWith(pay(40_000_000n));
    expect(order.state).toBe('UNDERPAID');
    const late = pay(60_000_000n, { at: E + 1 });
    expect(addPayment(order, late)).toBe(true);
    expect(order.payments).toContain(late);
    expect(isLate(order, late)).toBe(true);
    expect(receivedUsdc(order)).toBe(40_000_000n);
    expect(order.state).toBe('UNDERPAID');
  });

  it('WAITING at finality becomes EXPIRED', () => {
    const order = newOrder();
    expect(finalize(order)).toBe(true);
    expect(order.finalized).toBe(true);
    expect(order.state).toBe('EXPIRED');
  });

  it('UNDERPAID at finality stays UNDERPAID', () => {
    const order = orderWith(pay(TEN - 1n));
    expect(finalize(order)).toBe(true);
    expect(order.state).toBe('UNDERPAID');
  });

  it('late-only payments leave the order EXPIRED and listed', () => {
    const late = [pay(TEN, { at: E + 1 }), xlm(TEN, E + 30)];
    const order = orderWith(...late);
    expect(order.state).toBe('WAITING');
    finalize(order);
    expect(order.state).toBe('EXPIRED');
    expect(order.payments).toStrictEqual(late);
  });

  it('a finalized order never changes state', () => {
    const cases: [Payment[], string][] = [
      [[], 'EXPIRED'],
      [[pay(TEN)], 'CONFIRMED'],
      [[pay(TEN - 1n)], 'UNDERPAID'],
      [[pay(TEN + 1n)], 'OVERPAID'],
      [[xlm(TEN)], 'WRONG_ASSET'],
    ];
    for (const [payments, expected] of cases) {
      const order = orderWith(...payments);
      finalize(order);
      expect(order.state).toBe(expected);
      for (const later of [pay(TEN, { at: E + 1 }), pay(1n, { at: E + 600 }), xlm(TEN, E + 5)]) {
        expect(addPayment(order, later)).toBe(true);
        expect(order.state).toBe(expected);
        expect(evaluateState(order)).toBe(expected);
      }
      expect(finalize(order)).toBe(false);
      expect(order.state).toBe(expected);
      expect(order.payments).toHaveLength(payments.length + 3);
    }
  });

  it('the same payment twice is listed once', () => {
    const p = pay(60_000_000n);
    const order = orderWith(p);
    expect(addPayment(order, p)).toBe(false);
    expect(addPayment(order, { ...p })).toBe(false);
    expect(order.payments).toHaveLength(1);
    expect(receivedUsdc(order)).toBe(60_000_000n);
    expect(order.state).toBe('UNDERPAID');
  });

  it('serialize and deserialize round-trip bigints', () => {
    const order = newOrder(9_223_372_036_854_775_807n);
    order.id = (1n << 64n) - 1n;
    const path: Payment = {
      ...pay(12_345_678n),
      kind: 'path_payment_strict_receive',
      matchedBy: 'memo',
      sourceAsset: 'XLM',
      sourceAmount: 5_099_372n,
    };
    addPayment(order, pay(9_007_199_254_740_993n));
    addPayment(order, path);
    addPayment(order, xlm(TEN, E + 1));
    finalize(order);

    const json = serializeOrder(order);
    expect(JSON.parse(json)).toMatchObject({ id: '18446744073709551615', amount: '9223372036854775807' });
    expect(JSON.parse(json).payments[0].amount).toBe('9007199254740993');
    expect(JSON.parse(json).payments[1].sourceAmount).toBe('5099372');
    const back = deserializeOrder(json);
    expect(back).toStrictEqual(order);
  });

  it('ORDER_STATES has exactly the six states in order', () => {
    expect(ORDER_STATES).toStrictEqual(['WAITING', 'CONFIRMED', 'UNDERPAID', 'OVERPAID', 'WRONG_ASSET', 'EXPIRED']);
  });
});
