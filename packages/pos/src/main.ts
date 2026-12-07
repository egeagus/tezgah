import './style.css';
import { isValidMerchant } from '@tezgah/core';
import { keypad } from './format.js';
import { setLang } from './i18n.js';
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

function update(): void {
  render(state, settings);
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

update();
