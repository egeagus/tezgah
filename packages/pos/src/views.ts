import { USDC_ISSUER } from '@tezgah/core';
import { version } from '../package.json';
import { formatTyped, keypadStroops } from './format.js';
import type { KeypadKey } from './format.js';
import { getLang, t } from './i18n.js';
import type { Key, Lang } from './i18n.js';
import type { Settings } from './storage.js';

// The app is one index.html with a header and five <section> screens; only the shown screen is
// visible. There is no router. All text comes from t().

export type Screen = 'register' | 'order' | 'receipt' | 'orders' | 'settings';

export interface ViewState {
  screen: Screen;
  amountText: string;           // canonical dot-decimal, '' = empty
  currentOrderId: bigint | null;
  online: boolean;
  recoveredAt: number | null;   // ms timestamp of the offline -> online switch
}

export interface Actions {
  go(screen: Screen): void;
  setLang(lang: Lang): void;
  key(key: KeypadKey): void;
  // Returns the error to show, or null once the settings are saved.
  saveSettings(next: Settings): Key | null;
}

const SCREENS: readonly Screen[] = ['register', 'order', 'receipt', 'orders', 'settings'];
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// The screen and language the sections were last built for. A render with the same pair only
// updates what changes in place, so typing in Settings or on the keypad keeps focus and input.
let built: { screen: Screen; lang: Lang } | null = null;

export function render(state: ViewState, settings: Settings): void {
  const lang = getLang();
  if (built === null || built.screen !== state.screen || built.lang !== lang) {
    renderHeader();
    for (const screen of SCREENS) {
      const section = $(`#screen-${screen}`);
      section.hidden = screen !== state.screen;
      section.innerHTML = screen === state.screen ? BUILDERS[screen]() : '';
    }
    if (state.screen === 'settings') fillSettings(settings);
    built = { screen: state.screen, lang };
  }
  updateNet(state.online);
  if (state.screen === 'register') updateAmount(state.amountText);
}

function langButtons(): string {
  const lang = getLang();
  return (['tr', 'en'] as const)
    .map((l) => `<button type="button" class="chip" data-action="lang" data-lang="${l}" aria-pressed="${l === lang}">${l.toUpperCase()}</button>`)
    .join('');
}

function renderHeader(): void {
  $('#topbar').innerHTML = `
    <button type="button" class="brand" data-action="go" data-screen="register" aria-label="${esc(t('nav.register'))}">${esc(t('app.name'))}</button>
    <span class="net" data-net><span class="dot" aria-hidden="true"></span><span data-net-text></span></span>
    <span class="lang" role="group" aria-label="${esc(t('nav.language'))}">${langButtons()}</span>
    <nav class="nav">
      <button type="button" data-action="go" data-screen="orders">${esc(t('nav.orders'))}</button>
      <button type="button" data-action="go" data-screen="settings">${esc(t('nav.settings'))}</button>
    </nav>`;
}

function updateNet(online: boolean): void {
  const net = $('[data-net]');
  net.dataset.online = String(online);
  $('[data-net-text]').textContent = t(online ? 'net.online' : 'net.offlineShort');
}

function updateAmount(amountText: string): void {
  $('[data-amount]').textContent = formatTyped(amountText, getLang());
  $<HTMLButtonElement>('#create').disabled = keypadStroops(amountText) <= 0n;
}

const BUILDERS: Record<Screen, () => string> = {
  register: () => {
    const decimal = getLang() === 'tr' ? ',' : '.';
    const key = (k: KeypadKey, label: string, aria?: string) =>
      `<button type="button" class="key" data-action="key" data-key="${k}"${aria ? ` aria-label="${esc(aria)}"` : ''}>${esc(label)}</button>`;
    return `
      <p class="hint">${esc(t('keypad.hint'))}</p>
      <output class="amount" aria-live="polite"><span data-amount></span> <span class="unit">USDC</span></output>
      <div class="keypad">
        ${DIGITS.map((d) => key(d, d)).join('')}
        ${key('decimal', decimal, t('keypad.decimal'))}
        ${key('0', '0')}
        ${key('back', '⌫', t('keypad.back'))}
      </div>
      <div class="register-actions">
        <button type="button" class="secondary" data-action="key" data-key="clear">${esc(t('keypad.clear'))}</button>
        <button type="button" class="primary" id="create" disabled>${esc(t('keypad.create'))}</button>
      </div>`;
  },
  order: () => `
    <h1>${esc(t('order.title'))}</h1>
    <p class="empty">${esc(t('order.empty'))}</p>
    <button type="button" class="secondary" data-action="go" data-screen="register">${esc(t('nav.register'))}</button>`,
  receipt: () => `
    <h1>${esc(t('receipt.title'))}</h1>
    <p class="empty">${esc(t('receipt.empty'))}</p>
    <button type="button" class="secondary" data-action="go" data-screen="register">${esc(t('receipt.back'))}</button>`,
  orders: () => `
    <h1>${esc(t('orders.title'))}</h1>
    <p class="empty">${esc(t('orders.empty'))}</p>`,
  settings: () => `
    <h1>${esc(t('settings.title'))}</h1>
    <form id="settings-form" class="settings" novalidate>
      <label>${esc(t('settings.merchant'))}
        <input name="merchant" class="mono" autocomplete="off" autocapitalize="characters" spellcheck="false">
      </label>
      <label>${esc(t('settings.horizon'))}
        <input name="horizonUrl" type="url" class="mono" autocomplete="off" spellcheck="false">
      </label>
      <label class="switch"><input name="memoMode" type="checkbox"> ${esc(t('settings.memoMode'))}</label>
      <div class="field">${esc(t('settings.language'))} <span class="lang" role="group" aria-label="${esc(t('settings.language'))}">${langButtons()}</span></div>
      <p>${esc(t('settings.network'))}</p>
      <dl>
        <dt>${esc(t('settings.issuer'))}</dt><dd class="mono">${esc(USDC_ISSUER)}</dd>
        <dt>${esc(t('settings.version'))}</dt><dd>${esc(version)}</dd>
      </dl>
      <p class="message" role="alert" data-settings-message></p>
      <button type="submit" class="primary">${esc(t('settings.save'))}</button>
    </form>`,
};

function settingsForm(): HTMLFormElement {
  return $<HTMLFormElement>('#settings-form');
}

function fillSettings(settings: Settings): void {
  const form = settingsForm();
  (form.elements.namedItem('merchant') as HTMLInputElement).value = settings.merchant;
  (form.elements.namedItem('horizonUrl') as HTMLInputElement).value = settings.horizonUrl;
  (form.elements.namedItem('memoMode') as HTMLInputElement).checked = settings.memoMode;
}

// One delegated listener per event type, bound once; screens are rebuilt without rebinding.
export function bind(actions: Actions, settings: () => Settings): void {
  document.addEventListener('click', (event) => {
    const target = (event.target as Element).closest<HTMLElement>('[data-action]');
    if (target === null) return;
    const { action, screen, lang, key } = target.dataset;
    if (action === 'go') actions.go(screen as Screen);
    else if (action === 'lang') actions.setLang(lang as Lang);
    else if (action === 'key') actions.key(key as KeypadKey);
  });
  document.addEventListener('submit', (event) => {
    const form = event.target as HTMLFormElement;
    if (form.id !== 'settings-form') return;
    event.preventDefault();
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    const error = actions.saveSettings({
      ...settings(),
      merchant: field('merchant').value.trim(),
      horizonUrl: field('horizonUrl').value.trim(),
      memoMode: field('memoMode').checked,
    });
    const message = form.querySelector<HTMLElement>('[data-settings-message]');
    if (message !== null) message.textContent = error === null ? t('settings.saved') : t(error);
  });
}
