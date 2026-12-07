import { DEFAULT_HORIZON_URL, IDLE_POLL_INTERVAL_MS, POLL_INTERVAL_MS } from './constants.js';
import { TezgahError } from './errors.js';
import { classifyRecord, cursorAfterLedger, fetchJson, readRoot } from './horizon.js';
import type { HorizonPaymentRecord } from './horizon.js';
import { addPayment, finalize } from './state.js';
import type { Order } from './types.js';

const PAGE_LIMIT = 200;
const MAX_BACKOFF_MS = 60_000;

export interface SyncInfo {
  online: boolean;
  cursor: string;            // '' until the first root read has fixed the start cursor
  ledgerCloseTime?: number;  // the root's latest ledger close time, when this poll read the root
}

export interface WatcherOptions {
  merchant: string;
  horizonUrl?: string;                    // default DEFAULT_HORIZON_URL
  cursor?: string;                        // the resume point the caller stored; '' counts as none
  pollIntervalMs?: number;                // default POLL_INTERVAL_MS
  idlePollIntervalMs?: number;            // default IDLE_POLL_INTERVAL_MS
  onOrderChange: (order: Order) => void;  // called after payments, state or finalized changed
  onSync?: (info: SyncInfo) => void;      // called after every poll attempt
}

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// Watches the merchant's payments on Horizon and keeps the tracked orders up to date. One cursor per
// merchant: every record is read once, in ledger order, and the cursor moves only past records that
// were processed. A failed poll leaves the cursor where it was, so the next successful poll re-reads
// whatever landed during the outage. The loop never throws: a failure is onSync({ online: false }).
export class OrderWatcher {
  private readonly merchant: string;
  private readonly horizonUrl: string;
  private readonly pollIntervalMs: number;
  private readonly idlePollIntervalMs: number;
  private readonly onOrderChange: (order: Order) => void;
  private readonly onSync: ((info: SyncInfo) => void) | undefined;
  private readonly tracked = new Map<bigint, Order>();
  private cursor: string | undefined;
  private networkChecked = false;
  private offset = 0;               // ledger time minus device time, seconds
  private consecutiveFailures = 0;
  private lastError: unknown;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: Promise<void> | undefined;
  private rerun: Promise<void> | undefined;

  constructor(options: WatcherOptions) {
    this.merchant = options.merchant;
    this.horizonUrl = (options.horizonUrl ?? DEFAULT_HORIZON_URL).replace(/\/+$/, '');
    this.cursor = options.cursor || undefined;
    this.pollIntervalMs = options.pollIntervalMs ?? POLL_INTERVAL_MS;
    this.idlePollIntervalMs = options.idlePollIntervalMs ?? IDLE_POLL_INTERVAL_MS;
    this.onOrderChange = options.onOrderChange;
    this.onSync = options.onSync;
  }

  // Adds the order, or replaces the tracked order with the same id.
  track(order: Order): void {
    this.tracked.set(order.id, order);
  }

  untrack(orderId: bigint): void {
    this.tracked.delete(orderId);
  }

  orders(): Order[] {
    return [...this.tracked.values()];
  }

  // Reads the root (network check, clock offset), fixes the start cursor, polls once and keeps
  // polling. Rejects with the first poll's error (WRONG_NETWORK, HORIZON_UNAVAILABLE) so the app can
  // show the reason; the loop keeps running either way and recovers on its own.
  async start(): Promise<void> {
    this.running = true;
    await this.pollNow();
    if (this.lastError !== undefined) throw this.lastError;
  }

  // Polls now. While a poll is in flight, schedules exactly one more run after it, shared by every
  // call made in the meantime.
  pollNow(): Promise<void> {
    if (this.inFlight === undefined) return this.run();
    this.rerun ??= this.inFlight.then(() => {
      this.rerun = undefined;
      return this.run();
    });
    return this.rerun;
  }

  stop(): void {
    this.running = false;
    this.clearTimer();
  }

  private run(): Promise<void> {
    this.clearTimer();
    this.inFlight = this.poll().finally(() => {
      this.inFlight = undefined;
      this.schedule();
    });
    return this.inFlight;
  }

  private clearTimer(): void {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
  }

  private schedule(): void {
    if (!this.running) return;
    const open = this.orders().some((o) => !o.finalized);
    const interval = open ? this.pollIntervalMs : this.idlePollIntervalMs;
    const k = this.consecutiveFailures;
    const delay = k === 0 ? interval : Math.min(interval * 2 ** k, MAX_BACKOFF_MS);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.inFlight === undefined) void this.run();
    }, delay);
  }

  // One poll. The root is read BEFORE draining whenever an order is due (D-05): once Horizon reports a
  // latest ledger closed at T, every earlier ledger is already ingested, so the drain that follows
  // returns every payment closed at or before T, and an order with T > expiresAt can be made final.
  private async poll(): Promise<void> {
    const changed = new Set<Order>();
    let ledgerCloseTime: number | undefined;
    let online = false;
    try {
      const now = nowSeconds() + this.offset;
      const due = this.orders().some((o) => !o.finalized && now >= o.expiresAt);
      let candidates: Order[] = [];
      if (due || !this.networkChecked || this.cursor === undefined) {
        const root = await readRoot(this.horizonUrl);
        this.networkChecked = true;
        ledgerCloseTime = root.latestLedgerCloseTime;
        this.offset = ledgerCloseTime - nowSeconds();
        candidates = this.orders().filter((o) => !o.finalized);
        this.cursor ??= cursorAfterLedger(
          candidates.length > 0 ? Math.min(...candidates.map((o) => o.createdLedger)) : root.latestLedger,
        );
      }

      let records: HorizonPaymentRecord[];
      do {
        records = await this.fetchPage(this.cursor!);
        for (const record of records) {
          for (const { orderId, payment } of classifyRecord(record, this.merchant)) {
            const order = this.tracked.get(orderId);
            if (order !== undefined && addPayment(order, payment)) changed.add(order);
          }
          this.cursor = record.paging_token;
        }
      } while (records.length === PAGE_LIMIT);

      if (ledgerCloseTime !== undefined) {
        for (const order of candidates) {
          if (ledgerCloseTime > order.expiresAt && finalize(order)) changed.add(order);
        }
      }
      online = true;
      this.consecutiveFailures = 0;
      this.lastError = undefined;
    } catch (error) {
      this.consecutiveFailures += 1;
      this.lastError = error;
    } finally {
      for (const order of changed) this.onOrderChange(order);
      this.onSync?.({ online, cursor: this.cursor ?? '', ledgerCloseTime });
    }
  }

  // Always the base G…: Horizon answers 400 for an M… address. include_failed is never sent.
  private async fetchPage(cursor: string): Promise<HorizonPaymentRecord[]> {
    const url = `${this.horizonUrl}/accounts/${this.merchant}/payments?cursor=${cursor}&order=asc&limit=${PAGE_LIMIT}&join=transactions`;
    const page = (await fetchJson(url)) as { _embedded?: { records?: unknown } } | null;
    const records = page?._embedded?.records;
    if (!Array.isArray(records)) {
      throw new TezgahError('HORIZON_UNAVAILABLE', `${url}: not a Horizon payments page`);
    }
    return records as HorizonPaymentRecord[];
  }
}
