// @tezgah/core against the real testnet Horizon: every D1 outcome observed by createOrder and
// OrderWatcher on chain. Local only, not run in CI.
//
//   pnpm --filter @tezgah/core run build
//   set -a && source "$TEZGAH_SECRETS_DIR/local-ci.env" && set +a
//   pnpm exec vitest run --config tests/vitest.config.ts core-testnet
//
// The local test customer (TEZGAH_TEST_CUSTOMER_SECRET) pays the CI merchant (TEZGAH_TEST_MERCHANT)
// small amounts, under 1 USDC and 2 XLM per run. Every transaction hash is printed with its
// stellar.expert link as it lands and again in a list at the end.

import { Asset, Memo, Operation } from '@stellar/stellar-sdk';
import { createOrder, formatAmount, isLate, needsRefund, OrderWatcher, parseAmount, paymentTarget, USDC_ASSET } from '@tezgah/core';
import type { Order, OrderState, SyncInfo } from '@tezgah/core';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { EXPLORER, format7, horizon, HORIZON_URL, keypairFromEnv, submitClassic, USDC } from './lib/testnet.ts';

const MERCHANT = process.env.TEZGAH_TEST_MERCHANT ?? '';
if (!MERCHANT) throw new Error('missing environment variable TEZGAH_TEST_MERCHANT');
const customer = keypairFromEnv('TEZGAH_TEST_CUSTOMER_SECRET');

const POLL_MS = 2_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const landed: string[] = [];
let watchers: OrderWatcher[] = [];

afterEach(() => {
  for (const watcher of watchers) watcher.stop();
  watchers = [];
  vi.restoreAllMocks();
});

afterAll(() => {
  console.log(`core-testnet: ${landed.length} transactions\n${landed.join('\n')}`);
});

function record(label: string, hash: string): string {
  const line = `${label}: ${hash} ${EXPLORER}/tx/${hash}`;
  landed.push(line);
  console.log(line);
  return hash;
}

// Pays `amount` (a decimal string) of `asset` to the order's target in the given mode.
async function pay(label: string, order: Order, amount: string, asset = USDC, memo?: 'text' | 'id'): Promise<string> {
  const target = paymentTarget(order.merchant, order.id, memo === undefined ? 'muxed' : 'memo');
  const op = Operation.payment({ destination: target.destination, asset, amount: format7(parseAmount(amount)) });
  const txMemo = memo === 'text' ? Memo.text(target.memo!) : memo === 'id' ? Memo.id(target.memo!) : undefined;
  const { hash } = await submitClassic(customer, [op], txMemo);
  return record(label, hash);
}

// A watcher on the merchant that polls the real Horizon every 2 s, open or idle.
function watcher(syncs: SyncInfo[] = []): OrderWatcher {
  const w = new OrderWatcher({
    merchant: MERCHANT,
    pollIntervalMs: POLL_MS,
    idlePollIntervalMs: POLL_MS,
    onOrderChange: () => {},
    onSync: (info) => syncs.push(info),
  });
  watchers.push(w);
  return w;
}

// The watcher updates the tracked order in place; this waits until it reaches `state`.
async function until(order: Order, state: OrderState, payments: number, timeoutMs = 120_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (order.state !== state || order.payments.length < payments) {
    if (Date.now() > deadline) {
      throw new Error(`order ${order.id}: still ${order.state} with ${order.payments.length} payments after ${timeoutMs} ms, waiting for ${state}`);
    }
    await sleep(500);
  }
}

describe('core-testnet', () => {
  it('confirmed by a muxed payment', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const w = watcher();
    w.track(order);
    await w.start();
    const hash = await pay('muxed', order, '0.1');

    await until(order, 'CONFIRMED', 1);
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]).toMatchObject({ txHash: hash, matchedBy: 'muxed', kind: 'payment', asset: USDC_ASSET, amount: 1_000_000n });
  });

  it('underpaid, then topped up to confirmed', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const w = watcher();
    w.track(order);
    await w.start();

    const under = await pay('underpaid', order, '0.075');
    await until(order, 'UNDERPAID', 1);
    const topup = await pay('top-up', order, '0.025');
    await until(order, 'CONFIRMED', 2);

    expect(order.payments.map((p) => [p.txHash, p.amount])).toStrictEqual([
      [under, 750_000n],
      [topup, 250_000n],
    ]);
  });

  it('overpaid', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const w = watcher();
    w.track(order);
    await w.start();
    const hash = await pay('overpaid', order, '0.125');

    await until(order, 'OVERPAID', 1);
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]).toMatchObject({ txHash: hash, asset: USDC_ASSET, amount: 1_250_000n });
  });

  it('wrong asset: XLM only', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const w = watcher();
    w.track(order);
    await w.start();
    const hash = await pay('xlm', order, '1', Asset.native());

    await until(order, 'WRONG_ASSET', 1);
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]).toMatchObject({ txHash: hash, asset: 'XLM', amount: 10_000_000n });
    expect(needsRefund(order.payments[0]!)).toBe(true);
  });

  it('path payment XLM to exact USDC confirms', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const w = watcher();
    w.track(order);
    await w.start();

    // XLM in, exactly 0.1 USDC out: strict-receive over the best quoted path, send-max 1.5x the quote.
    const quote = await horizon.strictReceivePaths([Asset.native()], USDC, format7(order.amount)).call();
    const best = quote.records
      .filter((r) => r.source_asset_type === 'native')
      .sort((a, b) => (parseAmount(a.source_amount) < parseAmount(b.source_amount) ? -1 : 1))[0];
    if (!best) throw new Error('no XLM->USDC path on testnet (has the AMM gone? plan R-05)');
    const sendMax = (parseAmount(best.source_amount) * 3n + 1n) / 2n;
    const { destination } = paymentTarget(MERCHANT, order.id, 'muxed');
    const { hash } = await submitClassic(customer, [
      Operation.pathPaymentStrictReceive({
        sendAsset: Asset.native(),
        sendMax: format7(sendMax),
        destination,
        destAsset: USDC,
        destAmount: format7(order.amount),
        path: best.path.map((p) => (p.asset_type === 'native' ? Asset.native() : new Asset(p.asset_code, p.asset_issuer))),
      }),
    ]);
    record('path', hash);

    await until(order, 'CONFIRMED', 1);
    const payment = order.payments[0]!;
    expect(payment).toMatchObject({ txHash: hash, kind: 'path_payment_strict_receive', sourceAsset: 'XLM', asset: USDC_ASSET, amount: order.amount });
    console.log(`path: sent ${formatAmount(payment.sourceAmount!)} XLM, merchant received ${formatAmount(payment.amount)} USDC`);
  });

  it('memo text and memo id both confirm', async () => {
    const byText = await createOrder({ merchant: MERCHANT, amount: '0.1', mode: 'memo' });
    const byId = await createOrder({ merchant: MERCHANT, amount: '0.1', mode: 'memo' });
    const w = watcher();
    w.track(byText);
    w.track(byId);
    await w.start();
    const textHash = await pay('memo text', byText, '0.1', USDC, 'text');
    const idHash = await pay('memo id', byId, '0.1', USDC, 'id');

    await until(byText, 'CONFIRMED', 1);
    await until(byId, 'CONFIRMED', 1);
    expect(byText.payments[0]).toMatchObject({ txHash: textHash, matchedBy: 'memo' });
    expect(byId.payments[0]).toMatchObject({ txHash: idHash, matchedBy: 'memo' });
    const memos = await Promise.all([textHash, idHash].map((h) => horizon.transactions().transaction(h).call()));
    expect(memos.map((t) => [t.memo_type, t.memo])).toStrictEqual([
      ['text', byText.id.toString()],
      ['id', byId.id.toString()],
    ]);
  });

  it('expiry with a 60 s TTL, then a late payment is listed and not counted', async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1', ttlSeconds: 60 });
    expect(order.expiresAt).toBe(order.createdAt + 60);
    const w = watcher();
    w.track(order);
    await w.start();

    await until(order, 'EXPIRED', 0, 180_000);
    expect(order.finalized).toBe(true);
    expect(order.payments).toHaveLength(0);

    const hash = await pay('late', order, '0.1');
    await until(order, 'EXPIRED', 1);
    const payment = order.payments[0]!;
    expect(payment.txHash).toBe(hash);
    expect(payment.ledgerCloseTime).toBeGreaterThan(order.expiresAt);
    expect(isLate(order, payment)).toBe(true);
    expect(order.state).toBe('EXPIRED');
  });

  it("recovery: a payment while the watcher's fetch is made to fail is read on the next poll", async () => {
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const syncs: SyncInfo[] = [];
    // Not started: each poll is a pollNow() below, so the outage covers exactly one poll.
    const w = watcher(syncs);
    w.track(order);

    // The real fetch. While `down` is set, the watcher's requests (the Horizon root and the merchant's
    // payments) fail like a dropped network; the customer's own requests still go through.
    const realFetch = globalThis.fetch;
    let down = false;
    const failed: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (down && (url === `${HORIZON_URL}/` || url.startsWith(`${HORIZON_URL}/accounts/${MERCHANT}/payments`))) {
        failed.push(url);
        return Promise.reject(new TypeError('fetch failed (network down)'));
      }
      return realFetch(input, init);
    });

    await w.pollNow();
    expect(syncs.at(-1)!.online).toBe(true);
    const before = syncs.at(-1)!.cursor;

    down = true;
    const hash = await pay('recovery', order, '0.1');
    await w.pollNow();
    expect(syncs.at(-1)).toMatchObject({ online: false, cursor: before });
    expect(failed.length).toBeGreaterThan(0);
    expect(order.state).toBe('WAITING');

    down = false;
    await w.pollNow();
    expect(syncs.at(-1)!.online).toBe(true);
    expect(order.state).toBe('CONFIRMED');
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]!.txHash).toBe(hash);
    expect(BigInt(syncs.at(-1)!.cursor)).toBeGreaterThan(BigInt(before));
  });
});
