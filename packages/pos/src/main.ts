import './style.css';
import { createOrder, deserializeOrder, formatAmount, isValidMerchant, OrderWatcher, serializeOrder, TezgahError } from '@tezgah/core';
import type { Order, SyncInfo } from '@tezgah/core';
import { keypad, keypadStroops } from './format.js';
import { setLang } from './i18n.js';
import type { Key } from './i18n.js';
import { drawQr } from './qr.js';
import { loadCursor, loadOrders, loadSettings, MAX_ORDERS, saveCursor, saveOrders, saveSettings } from './storage.js';
import type { Settings } from './storage.js';
import { bind, render } from './views.js';
import type { ViewState } from './views.js';

let settings = loadSettings();
setLang(settings.lang);

// Without a valid merchant (none saved and none baked into the build) the app opens on Settings;
// the demo build has a default merchant and opens on the register.
const state: ViewState = {
  screen: isValidMerchant(settings.merchant) ? 'register' : 'settings',
  amountText: '',
  currentOrderId: null,
  online: navigator.onLine,
  checking: false,
  recoveredAt: null,
  attentionOnly: false,
};

// The orders live in the watcher; there is one per valid merchant.
let watcher: OrderWatcher | null = null;
let creating = false;
// Ledger time minus device time, learned from the watcher's root reads.
let clockOffset = 0;

const RECOVERED_BANNER_MS = 5_000;

function deviceSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

// Ledger time, estimated with the device clock and the last root read. It only drives the countdown
// and when the request is taken down; the order's state never depends on it.
function nowLedgerEstimate(): number {
  return deviceSeconds() + clockOffset;
}

// The merchant's watched orders, newest first.
function orders(): Order[] {
  return (watcher?.orders() ?? []).sort((a, b) => b.createdLedger - a.createdLedger);
}

function currentOrder(): Order | null {
  return orders().find((o) => o.id === state.currentOrderId) ?? null;
}

function update(): void {
  render(state, settings, orders(), nowLedgerEstimate());
}

// Stores the orders newest first. Beyond MAX_ORDERS the oldest are dropped and no longer watched.
function storeOrders(): void {
  const list = orders();
  for (const dropped of list.slice(MAX_ORDERS)) watcher?.untrack(dropped.id);
  saveOrders(settings.merchant, list.slice(0, MAX_ORDERS).map(serializeOrder));
}

function synced(info: SyncInfo): void {
  if (info.cursor !== '') saveCursor(settings.merchant, info.cursor);
  if (info.ledgerCloseTime !== undefined) clockOffset = info.ledgerCloseTime - deviceSeconds();
  const wasOffline = !state.online || state.checking;
  state.online = info.online;
  state.checking = false;
  if (info.online && wasOffline) {
    const at = Date.now();
    state.recoveredAt = at;
    setTimeout(() => {
      if (state.recoveredAt !== at) return;
      state.recoveredAt = null;
      update();
    }, RECOVERED_BANNER_MS);
  }
  update();
}

// Watches the merchant's payments: its stored orders are tracked again and the watcher resumes from
// its stored cursor, so payments that landed while the app was closed or offline are read too.
function startWatcher(): void {
  watcher?.stop();
  watcher = null;
  if (!isValidMerchant(settings.merchant)) return;
  const { merchant, horizonUrl } = settings;
  const current: OrderWatcher = new OrderWatcher({
    merchant,
    horizonUrl,
    cursor: loadCursor(merchant) ?? '',
    // A poll of a watcher that was replaced meanwhile (settings saved) is ignored.
    onOrderChange: () => {
      if (watcher !== current) return;
      storeOrders();
      update();
    },
    onSync: (info) => {
      if (watcher === current) synced(info);
    },
  });
  for (const text of loadOrders(merchant)) {
    try {
      current.track(deserializeOrder(text));
    } catch {
      // An entry that does not parse is left out; the next save drops it.
    }
  }
  watcher = current;
  // The first poll's error (offline, wrong network) has already reached onSync, and the loop keeps
  // running and recovers on its own.
  current.start().catch(() => undefined);
}

function isHttpUrl(text: string): boolean {
  try {
    const { protocol } = new URL(text);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function store(next: Settings): void {
  settings = next;
  saveSettings(settings);
}

bind(
  {
    go(screen) {
      state.screen = screen;
      update();
    },
    setLang(lang) {
      setLang(lang);
      store({ ...settings, lang });
      update();
    },
    key(key) {
      state.amountText = keypad(state.amountText, key);
      update();
    },
    async create() {
      if (creating) return null;
      creating = true;
      let order: Order;
      try {
        order = await createOrder({
          merchant: settings.merchant,
          amount: formatAmount(keypadStroops(state.amountText)),
          mode: settings.memoMode ? 'memo' : 'muxed',
          horizonUrl: settings.horizonUrl,
        });
      } catch (error) {
        // The POS passes no ttl or id, so every code createOrder can throw here has a message.
        if (!(error instanceof TezgahError)) throw error;
        return `error.${error.code}` as Key;
      } finally {
        creating = false;
      }
      // createOrder accepted the merchant, so the watcher exists. The order is watched and stored
      // before its request is shown, and polled at once.
      watcher!.track(order);
      storeOrders();
      state.currentOrderId = order.id;
      state.amountText = '';
      state.screen = 'order';
      update();
      void watcher!.pollNow();
      return null;
    },
    useMemo() {
      // Saved, so every later order on this device is a memo order; the open order is redrawn as
      // G + memo. Matching ignores the mode, so a payment to either form still counts.
      store({ ...settings, memoMode: true });
      const order = currentOrder();
      if (order !== null) {
        order.mode = 'memo';
        storeOrders();
      }
      update();
    },
    openOrder(orderId) {
      state.currentOrderId = orderId;
      state.screen = 'order';
      update();
    },
    toggleAttention() {
      state.attentionOnly = !state.attentionOnly;
      update();
    },
    saveSettings(next) {
      if (!isValidMerchant(next.merchant)) return 'error.INVALID_ADDRESS';
      if (!isHttpUrl(next.horizonUrl)) return 'error.INVALID_HORIZON_URL';
      const changed = next.merchant !== settings.merchant || next.horizonUrl !== settings.horizonUrl;
      store(next);
      if (changed) {
        // Orders and the cursor are kept per merchant: another merchant has its own.
        state.currentOrderId = null;
        startWatcher();
      }
      state.screen = 'register';
      update();
      return null;
    },
  },
  () => settings,
);

// The watcher's onSync decides online or offline. The window's events only show the banner early
// and poll at once: navigator.onLine can say true in a WebView without a connection.
window.addEventListener('online', () => {
  if (watcher === null) state.online = true;
  else if (!state.online) state.checking = true;
  update();
  void watcher?.pollNow();
});
window.addEventListener('offline', () => {
  state.online = false;
  state.checking = false;
  update();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void watcher?.pollNow();
});
// The countdown, and taking the request down at expiry.
setInterval(() => {
  if (state.screen === 'order') update();
}, 1000);
window.addEventListener('resize', () => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-uri]');
  if (canvas !== null) void drawQr(canvas, canvas.dataset.uri!);
});

startWatcher();
// An order still waiting for payment when the app was closed (a reload, a crash) opens again. Its
// countdown goes on from its ledger-time expiry.
const newest = orders()[0];
if (newest !== undefined && !newest.finalized && ['WAITING', 'UNDERPAID', 'WRONG_ASSET'].includes(newest.state)) {
  state.currentOrderId = newest.id;
  state.screen = 'order';
}
update();

// Fetch the wallet SDK chunk while the shopkeeper types, so the first QR does not wait for it.
const idle = window.requestIdleCallback ?? ((callback: () => void) => setTimeout(callback, 1000));
idle(() => void import('@stellar/typescript-wallet-sdk').catch(() => undefined));
