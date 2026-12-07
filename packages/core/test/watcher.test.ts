import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NETWORK_PASSPHRASE, USDC_ASSET } from '../src/constants.js';
import { TezgahError } from '../src/errors.js';
import { cursorAfterLedger } from '../src/horizon.js';
import type { HorizonPaymentRecord } from '../src/horizon.js';
import { isLate } from '../src/state.js';
import type { Order } from '../src/types.js';
import { OrderWatcher } from '../src/watcher.js';
import type { SyncInfo, WatcherOptions } from '../src/watcher.js';

// The R1 research merchant, public testnet data.
const MERCHANT = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX';
const HORIZON = 'https://horizon.example.org';
const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

// A real record: 5 USDC to M(1042), ledger 6124797, closed 2026-12-07T12:47:14Z. Every record in
// these tests is this one with its id, ledger, order key and amount changed.
const TEMPLATE: HorizonPaymentRecord = JSON.parse(
  readFileSync(new URL('./fixtures/muxed-usdc-1042.json', import.meta.url), 'utf8'),
)._embedded.records[0];
const L0 = 6124797;
const T0 = 1796647634;

// The fake chain closes one ledger every 5 seconds.
function closeTime(ledger: number): number {
  return T0 + 5 * (ledger - L0);
}

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
}

// Horizon's operation id: ledger << 32 | transaction index << 12 | operation index.
function token(ledger: number, tx = 1): string {
  return ((BigInt(ledger) << 32n) | (BigInt(tx) << 12n) | 1n).toString();
}

function ledgerOf(record: HorizonPaymentRecord): number {
  return Number(BigInt(record.paging_token) >> 32n);
}

function usdc(orderId: bigint, amount: string, ledger: number, tx = 1): HorizonPaymentRecord {
  const id = token(ledger, tx);
  return { ...TEMPLATE, id, paging_token: id, created_at: iso(closeTime(ledger)), to_muxed_id: orderId.toString(), amount };
}

function memoId(orderId: bigint, amount: string, ledger: number): HorizonPaymentRecord {
  const { to_muxed_id: _muxed, ...record } = usdc(orderId, amount, ledger);
  return { ...record, transaction: { ...record.transaction, memo_type: 'id', memo: orderId.toString() } };
}

function order(id: bigint, amount: bigint, createdLedger: number, ttlSeconds = 900): Order {
  const createdAt = closeTime(createdLedger);
  return {
    id,
    merchant: MERCHANT,
    amount,
    mode: 'muxed',
    createdLedger,
    createdAt,
    expiresAt: createdAt + ttlSeconds,
    payments: [],
    state: 'WAITING',
    finalized: false,
  };
}

// A Horizon that serves only ledgers it has ingested (up to `latest`) and pages by cursor.
class FakeHorizon {
  latest = L0;
  records: HorizonPaymentRecord[] = [];
  passphrase = NETWORK_PASSPHRASE;
  down = false;
  replay = false;            // serve every record whatever the cursor
  ingestPerRequest = 0;      // ledgers ingested after each request
  gate: Promise<void> | undefined;
  urls: string[] = [];
  times: number[] = [];

  readonly fetch = vi.fn(async (url: string, _init?: RequestInit): Promise<Response> => {
    this.urls.push(url);
    this.times.push(Date.now());
    await this.gate;
    try {
      if (this.down) throw new TypeError('fetch failed');
      if (url === `${HORIZON}/`) {
        return json({
          network_passphrase: this.passphrase,
          history_latest_ledger: this.latest,
          history_latest_ledger_closed_at: iso(closeTime(this.latest)),
        });
      }
      const match = /^(.*)\/accounts\/(G[A-Z2-7]{55})\/payments\?cursor=(\d+)&order=asc&limit=200&join=transactions$/.exec(url);
      if (match === null || match[1] !== HORIZON || match[2] !== MERCHANT) return json({ status: 404 }, 404);
      const cursor = BigInt(match[3]!);
      const records = this.records
        .filter((r) => ledgerOf(r) <= this.latest && (this.replay || BigInt(r.paging_token) > cursor))
        .sort((a, b) => (BigInt(a.paging_token) < BigInt(b.paging_token) ? -1 : 1))
        .slice(0, 200);
      return json({ _embedded: { records } });
    } finally {
      this.latest += this.ingestPerRequest;
    }
  });

  paymentCursors(): string[] {
    return this.urls.filter((u) => u.includes('/payments?')).map((u) => /cursor=(\d+)/.exec(u)![1]!);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function setup(options: Partial<WatcherOptions> = {}) {
  const horizon = new FakeHorizon();
  vi.stubGlobal('fetch', horizon.fetch);
  const changes: Order[] = [];
  const syncs: SyncInfo[] = [];
  const watcher = new OrderWatcher({
    merchant: MERCHANT,
    horizonUrl: HORIZON,
    onOrderChange: (o) => changes.push(o),
    onSync: (info) => syncs.push(info),
    ...options,
  });
  return { horizon, watcher, changes, syncs };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('OrderWatcher', () => {
  it('confirms an order on the poll that sees its payment', async () => {
    const { horizon, watcher, changes, syncs } = setup();
    const o = order(1042n, 50_000_000n, L0);
    watcher.track(o);
    horizon.latest = L0 + 2;
    await watcher.pollNow();
    expect(changes).toStrictEqual([]);
    expect(syncs.at(-1)?.online).toBe(true);

    horizon.records.push(usdc(1042n, '5.0000000', L0 + 3));
    horizon.latest = L0 + 3;
    await watcher.pollNow();
    expect(changes).toHaveLength(1);
    expect(changes[0]).toBe(o);
    expect(o.state).toBe('CONFIRMED');
    expect(o.payments).toStrictEqual([
      expect.objectContaining({ id: token(L0 + 3), asset: USDC_ASSET, amount: 50_000_000n, matchedBy: 'muxed' }),
    ]);
    expect(watcher.orders()).toStrictEqual([o]);
  });

  it('follows pages of 200 records', async () => {
    const { horizon, watcher, syncs } = setup({ cursor: cursorAfterLedger(L0) });
    const o = order(1042n, 1n, L0);
    watcher.track(o);
    // 449 payments to another order, then the tracked order's payment as record 450.
    for (let tx = 1; tx <= 449; tx++) horizon.records.push(usdc(7n, '0.0000001', L0 + 1, tx));
    horizon.records.push(usdc(1042n, '0.0000001', L0 + 1, 450));
    horizon.latest = L0 + 1;

    await watcher.pollNow();
    expect(horizon.paymentCursors()).toStrictEqual([cursorAfterLedger(L0), token(L0 + 1, 200), token(L0 + 1, 400)]);
    expect(syncs.at(-1)?.cursor).toBe(token(L0 + 1, 450));
    expect(o.state).toBe('CONFIRMED');
  });

  it('reports the cursor for persistence', async () => {
    const first = setup();
    first.horizon.latest = L0 + 1;
    first.horizon.records.push(usdc(9n, '1', L0 + 2));
    await first.watcher.pollNow();
    // No cursor was given and nothing is tracked: start after the latest ledger.
    expect(first.syncs).toStrictEqual([{ online: true, cursor: cursorAfterLedger(L0 + 1), ledgerCloseTime: closeTime(L0 + 1) }]);

    first.horizon.latest = L0 + 2;
    await first.watcher.pollNow();
    const stored = first.syncs.at(-1)!.cursor;
    expect(stored).toBe(token(L0 + 2));

    // A watcher given the stored cursor resumes from it.
    const second = setup({ cursor: stored });
    second.horizon.latest = L0 + 2;
    await second.watcher.pollNow();
    expect(second.horizon.paymentCursors()).toStrictEqual([stored]);
    expect(second.syncs.at(-1)?.cursor).toBe(stored);
  });

  it('routes records by key and deduplicates by paging token', async () => {
    const { horizon, watcher, changes } = setup({ cursor: cursorAfterLedger(L0) });
    const byMuxed = order(1042n, 50_000_000n, L0);
    const byMemo = order(1043n, 35_000_000n, L0);
    watcher.track(byMuxed);
    watcher.track(byMemo);
    horizon.records.push(usdc(1042n, '5', L0 + 1), memoId(1043n, '3.5', L0 + 2));
    horizon.latest = L0 + 2;
    horizon.replay = true; // Horizon serves the same records again on the next poll

    await watcher.pollNow();
    await watcher.pollNow();
    expect(byMuxed.payments.map((p) => [p.id, p.matchedBy])).toStrictEqual([[token(L0 + 1), 'muxed']]);
    expect(byMemo.payments.map((p) => [p.id, p.matchedBy])).toStrictEqual([[token(L0 + 2), 'memo']]);
    expect(byMuxed.state).toBe('CONFIRMED');
    expect(byMemo.state).toBe('CONFIRMED');
    expect(changes).toStrictEqual([byMuxed, byMemo]);
  });

  it('goes offline on a failed poll and re-reads the missed payment after it', async () => {
    const { horizon, watcher, changes, syncs } = setup();
    const o = order(1042n, 50_000_000n, L0);
    watcher.track(o);
    horizon.latest = L0 + 1;
    await watcher.pollNow();
    const before = syncs.at(-1)!.cursor;

    // The payment lands while the device is offline.
    horizon.down = true;
    horizon.records.push(usdc(1042n, '5', L0 + 2));
    horizon.latest = L0 + 2;
    await watcher.pollNow();
    expect(syncs.at(-1)).toMatchObject({ online: false, cursor: before });
    expect(o.state).toBe('WAITING');

    horizon.down = false;
    await watcher.pollNow();
    expect(horizon.paymentCursors().at(-1)).toBe(before);
    expect(syncs.at(-1)).toMatchObject({ online: true, cursor: token(L0 + 2) });
    expect(o.state).toBe('CONFIRMED');
    expect(changes).toStrictEqual([o]);
  });

  it('backs off after consecutive failures', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 1) * 1000 });
    const { horizon, watcher } = setup();
    watcher.track(order(1042n, 1n, L0)); // open, so the base interval is 5 s
    horizon.latest = L0 + 1;
    await watcher.start();

    horizon.down = true;
    await vi.advanceTimersByTimeAsync(5_000 + 10_000 + 20_000 + 40_000 + 60_000 + 60_000);
    horizon.down = false;
    await vi.advanceTimersByTimeAsync(60_000 + 5_000);
    const gaps = horizon.times.slice(1).map((t, i) => t - horizon.times[i]!);
    // start reads the root and drains (2 requests); then each poll is one payments request.
    expect(gaps).toStrictEqual([0, 5_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000, 5_000]);
    watcher.stop();
  });

  it('finalizes only after Horizon shows a ledger closed after expiry', async () => {
    const { horizon, watcher, changes, syncs } = setup();
    const o = order(1042n, 50_000_000n, L0, 50); // expires when ledger L0 + 10 closes
    watcher.track(o);
    vi.useFakeTimers({ now: (o.expiresAt + 30) * 1000, toFake: ['Date'] });

    horizon.latest = L0 + 10; // T = E
    await watcher.pollNow();
    expect(syncs.at(-1)?.ledgerCloseTime).toBe(o.expiresAt);
    expect(o.finalized).toBe(false);
    expect(o.state).toBe('WAITING');

    horizon.latest = L0 + 11; // T = E + 5
    await watcher.pollNow();
    expect(syncs.at(-1)?.ledgerCloseTime).toBe(o.expiresAt + 5);
    expect(o.finalized).toBe(true);
    expect(o.state).toBe('EXPIRED');
    expect(changes).toStrictEqual([o]);
  });

  it('reads the root before draining when an order is due', async () => {
    const { horizon, watcher } = setup({ cursor: cursorAfterLedger(L0) });
    const o = order(1042n, 50_000_000n, L0, 50); // expires when ledger L0 + 10 closes
    watcher.track(o);
    vi.useFakeTimers({ now: closeTime(L0 + 5) * 1000, toFake: ['Date'] });
    horizon.latest = L0 + 5;
    await watcher.pollNow(); // first poll: the network check
    horizon.urls = [];

    // Not due: payments only, no root.
    await watcher.pollNow();
    expect(horizon.urls.map((u) => (u === `${HORIZON}/` ? 'root' : 'payments'))).toStrictEqual(['payments']);

    // A payment in the ledger that closes exactly at expiry. Horizon ingests two ledgers after every
    // request, so draining first and reading the root second would see T > E without that payment
    // and freeze the order EXPIRED.
    horizon.records.push(usdc(1042n, '5', L0 + 10));
    horizon.latest = L0 + 9;
    horizon.ingestPerRequest = 2;
    vi.setSystemTime(closeTime(L0 + 10) * 1000);
    horizon.urls = [];
    await watcher.pollNow();
    expect(horizon.urls.map((u) => (u === `${HORIZON}/` ? 'root' : 'payments'))).toStrictEqual(['root', 'payments']);
    expect(o.finalized).toBe(false);
    expect(o.state).toBe('CONFIRMED');

    // That root was 5 s behind the device clock; 10 s later the order is due again.
    vi.setSystemTime(closeTime(L0 + 12) * 1000);
    await watcher.pollNow();
    expect(o.finalized).toBe(true);
    expect(o.state).toBe('CONFIRMED');
    expect(isLate(o, o.payments[0]!)).toBe(false);
  });

  it('lists a payment that lands after finalization as late', async () => {
    const { horizon, watcher, changes } = setup({ cursor: cursorAfterLedger(L0) });
    const o = order(1042n, 50_000_000n, L0, 50);
    watcher.track(o);
    vi.useFakeTimers({ now: closeTime(L0 + 11) * 1000, toFake: ['Date'] });
    horizon.latest = L0 + 11;
    await watcher.pollNow();
    expect(o.state).toBe('EXPIRED');
    expect(changes).toStrictEqual([o]);

    horizon.records.push(usdc(1042n, '5', L0 + 12));
    horizon.latest = L0 + 12;
    await watcher.pollNow();
    expect(changes).toStrictEqual([o, o]);
    expect(o.payments).toHaveLength(1);
    expect(isLate(o, o.payments[0]!)).toBe(true);
    expect(o.state).toBe('EXPIRED');
  });

  it('ignores payments for untracked orders', async () => {
    const { horizon, watcher, changes, syncs } = setup({ cursor: cursorAfterLedger(L0) });
    const kept = order(1042n, 50_000_000n, L0);
    watcher.track(kept);
    watcher.track(order(1043n, 50_000_000n, L0));
    watcher.untrack(1043n);
    horizon.records.push(usdc(9999n, '5', L0 + 1), usdc(1043n, '5', L0 + 2));
    horizon.latest = L0 + 2;

    await watcher.pollNow();
    expect(changes).toStrictEqual([]);
    expect(watcher.orders()).toStrictEqual([kept]);
    expect(kept.payments).toStrictEqual([]);
    expect(syncs.at(-1)?.cursor).toBe(token(L0 + 2));
  });

  it('starts after the latest ledger when no cursor is given', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 50) * 1000 });
    const { horizon, watcher } = setup();
    horizon.records.push(usdc(1042n, '5', L0 + 40));
    horizon.latest = L0 + 50;
    await watcher.start();
    watcher.stop();
    expect(horizon.urls[0]).toBe(`${HORIZON}/`);
    expect(horizon.paymentCursors()).toStrictEqual([cursorAfterLedger(L0 + 50)]);
  });

  it('starts from the oldest open order when orders are tracked', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 50) * 1000 });
    const { horizon, watcher } = setup();
    const done = order(1041n, 1n, L0 + 1);
    done.finalized = true;
    watcher.track(done);
    watcher.track(order(1042n, 1n, L0 + 30));
    watcher.track(order(1043n, 1n, L0 + 20));
    horizon.latest = L0 + 50;
    await watcher.start();
    watcher.stop();
    expect(horizon.paymentCursors()).toStrictEqual([cursorAfterLedger(L0 + 20)]);

    // A stored cursor wins over both.
    const resumed = setup({ cursor: token(L0 + 25) });
    resumed.watcher.track(order(1043n, 1n, L0 + 20));
    resumed.horizon.latest = L0 + 50;
    await resumed.watcher.start();
    resumed.watcher.stop();
    expect(resumed.horizon.paymentCursors()).toStrictEqual([token(L0 + 25)]);
  });

  it('polls at the idle interval when every order is final', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 1) * 1000 });
    const { horizon, watcher } = setup();
    const done = order(1041n, 1n, L0);
    done.finalized = true;
    watcher.track(done);
    horizon.latest = L0 + 1;
    await watcher.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(horizon.paymentCursors()).toHaveLength(3); // at 0, 30 s and 60 s

    // An open order brings back the 5 s interval from the next poll on.
    watcher.track(order(1042n, 1n, L0 + 1));
    await vi.advanceTimersByTimeAsync(30_000 + 10_000);
    expect(horizon.paymentCursors()).toHaveLength(6); // 90 s, 95 s, 100 s
    watcher.stop();
  });

  it('stop clears timers and pollNow coalesces', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 1) * 1000 });
    const { horizon, watcher } = setup();
    horizon.latest = L0 + 1;
    await watcher.start();
    expect(vi.getTimerCount()).toBe(1);
    watcher.stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(horizon.urls).toHaveLength(2); // only start's root and drain

    // Three calls while a poll is in flight run exactly one more poll.
    const gate = deferred();
    horizon.gate = gate.promise;
    const first = watcher.pollNow();
    const second = watcher.pollNow();
    const third = watcher.pollNow();
    expect(third).toBe(second);
    gate.resolve();
    await Promise.all([first, second, third]);
    expect(horizon.paymentCursors()).toHaveLength(3);
    expect(vi.getTimerCount()).toBe(0); // stopped: no poll schedules another
  });

  it('start rejects with the reason and keeps polling', async () => {
    vi.useFakeTimers({ now: closeTime(L0 + 1) * 1000 });
    const { horizon, watcher, syncs } = setup();
    horizon.latest = L0 + 1;
    horizon.passphrase = MAINNET_PASSPHRASE;
    const error = await watcher.start().then(() => undefined, (e: unknown) => e);
    expect(error).toBeInstanceOf(TezgahError);
    expect((error as TezgahError).code).toBe('WRONG_NETWORK');
    // Nothing is drained from a Horizon that is not testnet.
    expect(horizon.paymentCursors()).toStrictEqual([]);
    expect(syncs).toStrictEqual([{ online: false, cursor: '', ledgerCloseTime: undefined }]);

    // The loop keeps going and recovers once the endpoint serves testnet.
    horizon.passphrase = NETWORK_PASSPHRASE;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(syncs.at(-1)).toStrictEqual({ online: true, cursor: cursorAfterLedger(L0 + 1), ledgerCloseTime: closeTime(L0 + 1) });
    watcher.stop();
  });
});
