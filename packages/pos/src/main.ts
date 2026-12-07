import './style.css';
import { createOrder, formatAmount, isValidMerchant, TezgahError } from '@tezgah/core';
import type { Order } from '@tezgah/core';
import { keypad, keypadStroops } from './format.js';
import { setLang } from './i18n.js';
import type { Key } from './i18n.js';
import { drawQr } from './qr.js';
import { requestAmount } from './request.js';
import { loadSettings, saveSettings } from './storage.js';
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
  recoveredAt: null,
};

// The open order, in memory.
let order: Order | null = null;
let creating = false;

// Ledger time, estimated with the device clock. It only decides when the request is taken down;
// the order's state never depends on it.
function nowLedgerEstimate(): number {
  return Math.floor(Date.now() / 1000);
}

function update(): void {
  render(state, settings, order, order === null ? null : requestAmount(order, nowLedgerEstimate()));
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
      state.currentOrderId = order.id;
      state.amountText = '';
      state.screen = 'order';
      update();
      return null;
    },
    useMemo() {
      // Saved, so every later order on this device is a memo order; the open order is redrawn as
      // G + memo. Matching ignores the mode, so a payment to either form still counts.
      store({ ...settings, memoMode: true });
      if (order !== null) order.mode = 'memo';
      update();
    },
    saveSettings(next) {
      if (!isValidMerchant(next.merchant)) return 'error.INVALID_ADDRESS';
      if (!isHttpUrl(next.horizonUrl)) return 'error.INVALID_HORIZON_URL';
      store(next);
      state.screen = 'register';
      update();
      return null;
    },
  },
  () => settings,
);

window.addEventListener('online', () => {
  state.online = true;
  update();
});
window.addEventListener('offline', () => {
  state.online = false;
  update();
});
window.addEventListener('resize', () => {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-uri]');
  if (canvas !== null) void drawQr(canvas, canvas.dataset.uri!);
});

update();

// Fetch the wallet SDK chunk while the shopkeeper types, so the first QR does not wait for it.
const idle = window.requestIdleCallback ?? ((callback: () => void) => setTimeout(callback, 1000));
idle(() => void import('@stellar/typescript-wallet-sdk').catch(() => undefined));
