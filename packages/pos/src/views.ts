import { formatAmount, isLate, needsRefund, paymentTarget, receivedUsdc, USDC_CODE, USDC_ISSUER } from '@tezgah/core';
import type { Order, OrderState, Payment } from '@tezgah/core';
import { version } from '../package.json';
import { formatDateTime, formatMoney, formatTyped, keypadStroops } from './format.js';
import type { KeypadKey } from './format.js';
import { getLang, t } from './i18n.js';
import type { Key, Lang } from './i18n.js';
import { drawQr } from './qr.js';
import { assetLabel, paymentTags, receiptLines, receiptPng, receiptTime, saveReceipt, shareReceipt, shortAddress } from './receipt.js';
import { paymentUri, requestAmount } from './request.js';
import type { Settings } from './storage.js';

// The app is one index.html with a header and five <section> screens; only the shown screen is
// visible. There is no router. All text comes from t().

export type Screen = 'register' | 'order' | 'receipt' | 'orders' | 'settings';

export interface ViewState {
  screen: Screen;
  amountText: string;           // canonical dot-decimal, '' = empty
  currentOrderId: bigint | null;
  online: boolean;              // from the watcher's onSync; the window's offline event sets it early
  checking: boolean;            // back online, the first poll after the drop is running
  recoveredAt: number | null;   // ms timestamp of the offline -> online switch (5 s banner)
  attentionOnly: boolean;       // the Orders screen's "Needs attention" filter
}

export interface Actions {
  go(screen: Screen): void;
  setLang(lang: Lang): void;
  key(key: KeypadKey): void;
  // Creates the order for the typed amount and opens it. Returns the error to show, or null.
  create(): Promise<Key | null>;
  // "Use memo instead": this device switches to memo mode and the open order is shown as G + memo.
  useMemo(): void;
  openOrder(orderId: bigint): void;
  toggleAttention(): void;
  // Returns the error to show, or null once the settings are saved.
  saveSettings(next: Settings): Key | null;
}

const SCREENS: readonly Screen[] = ['register', 'order', 'receipt', 'orders', 'settings'];
const DIGITS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as const;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// The screen, language and open request (or receipt text) the sections were last built for. A
// render with the same three only updates what changes in place, so typing in Settings or on the
// keypad keeps focus and input.
let built: { screen: Screen; lang: Lang; request: string } | null = null;
// Bumped on every rebuild, so a request URI that arrives after its screen was replaced is dropped.
let builds = 0;
// The receipt on screen: its text, and its PNG, drawn when the receipt was built.
let receipt: { lines: string[]; file: Promise<File> } | null = null;

// `orders` are the merchant's watched orders, newest first; `now` is the ledger time estimate (unix
// seconds). It only drives the countdown and when the request is taken down; the state never
// depends on it.
export function render(state: ViewState, settings: Settings, orders: readonly Order[], now: number): void {
  const lang = getLang();
  const showsOrder = state.screen === 'order' || state.screen === 'receipt';
  const order = showsOrder ? (orders.find((o) => o.id === state.currentOrderId) ?? null) : null;
  // The amount the request asks for now; null means no QR, no link and no copy button.
  const request = order === null || state.screen !== 'order' ? null : requestAmount(order, now);
  // The receipt is rebuilt, and its PNG redrawn, whenever its text changes (a late payment).
  const lines = order === null || state.screen !== 'receipt' ? null : receiptLines(order, lang);
  const requestKey = order === null ? '' : lines !== null ? lines.join('\n') : `${order.id}:${order.mode}:${request}`;
  if (built === null || built.screen !== state.screen || built.lang !== lang || built.request !== requestKey) {
    builds += 1;
    renderHeader();
    for (const screen of SCREENS) {
      const section = $(`#screen-${screen}`);
      section.hidden = screen !== state.screen;
      if (screen !== state.screen) section.innerHTML = '';
      else if (screen === 'order' && order !== null) section.innerHTML = orderScreen(order, request);
      else if (screen === 'receipt' && order !== null && lines !== null) section.innerHTML = receiptScreen(order, lines);
      else section.innerHTML = BUILDERS[screen]();
    }
    if (state.screen === 'settings') fillSettings(settings);
    if (state.screen === 'order' && order !== null && request !== null) fillRequest(order, request);
    receipt = order !== null && lines !== null ? { lines, file: receiptPng(order, lang) } : null;
    built = { screen: state.screen, lang, request: requestKey };
  }
  updateNet(state);
  if (state.screen === 'register') updateAmount(state.amountText);
  if (state.screen === 'order' && order !== null) updateOrder(order, now);
  if (state.screen === 'orders') updateOrders(orders, state.attentionOnly);
}

// Sets an element's markup only when it changed, so a poll that changes nothing neither replaces a
// focused button nor makes a live region announce again.
const shownHtml = new WeakMap<Element, string>();

function setHtml(element: HTMLElement, html: string): void {
  if (shownHtml.get(element) === html) return;
  shownHtml.set(element, html);
  element.innerHTML = html;
}

function langButtons(): string {
  const lang = getLang();
  return (['tr', 'en'] as const)
    .map((l) => `<button type="button" class="chip" data-action="lang" data-lang="${l}" aria-pressed="${l === lang}">${l.toUpperCase()}</button>`)
    .join('');
}

// The Tezgah mark: an ink receipt slip with a torn bottom edge and two bars, on a 100 x 100 grid.
const LOGO = `<span class="tile"><svg viewBox="0 0 100 100" aria-hidden="true" focusable="false"><path d="M24 12H76V84L67.3 77 58.7 84 50 77 41.3 84 32.7 77 24 84Z" fill="none" stroke="currentColor" stroke-width="7" stroke-linejoin="round"/><path d="M37 34H63M37 52H55" stroke="currentColor" stroke-width="7" stroke-linecap="round"/></svg></span>`;

function renderHeader(): void {
  $('#topbar').innerHTML = `
    <button type="button" class="brand" data-action="go" data-screen="register" aria-label="${esc(t('nav.register'))}">${LOGO}${esc(t('app.name'))}</button>
    <span class="net" data-net><span class="dot" aria-hidden="true"></span><span data-net-text></span></span>
    <span class="lang" role="group" aria-label="${esc(t('nav.language'))}">${langButtons()}</span>
    <nav class="nav">
      <button type="button" data-action="go" data-screen="orders">${esc(t('nav.orders'))}</button>
      <button type="button" data-action="go" data-screen="settings">${esc(t('nav.settings'))}</button>
    </nav>
    <p class="banner" role="status" data-banner hidden></p>`;
}

const BANNER_ICONS = { 'net.offline': '⚠', 'net.checking': '↻', 'net.recovered': '✓' } as const;

// The dot and the banner. Offline, the banner stays until a poll succeeds: the QR stays up (the
// customer's wallet pays over its own network), the countdown runs and the state never changes
// because of the drop. Back online it says the missed payments are being checked, then for 5 s that
// they were.
function updateNet(state: ViewState): void {
  const net = $('[data-net]');
  net.dataset.online = String(state.online);
  $('[data-net-text]').textContent = t(state.online ? 'net.online' : 'net.offlineShort');
  const key = state.checking ? 'net.checking' : !state.online ? 'net.offline' : state.recoveredAt !== null ? 'net.recovered' : null;
  const banner = $('[data-banner]');
  banner.hidden = key === null;
  banner.dataset.kind = key ?? '';
  setHtml(banner, key === null ? '' : `<span aria-hidden="true">${BANNER_ICONS[key]}</span> ${esc(t(key))}`);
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
        <button type="button" class="primary" id="create" data-action="create" disabled>${esc(t('keypad.create'))}</button>
      </div>
      <p class="message" role="alert" data-register-message></p>`;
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
    <button type="button" class="chip" data-action="attention" data-attention aria-pressed="false">${esc(t('orders.attention'))}</button>
    <ul class="orders" data-orders></ul>`,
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

const shortIssuer = `${USDC_ISSUER.slice(0, 8)}…${USDC_ISSUER.slice(-6)}`;

// The order screen. The state, countdown, payments and actions are filled in by updateOrder on every
// render. While the order asks for an amount the screen also shows the request (filled in by
// fillRequest) and the payment details, each with a Copy button, for wallets that cannot scan or
// open the request; the copied amount is the canonical dot-decimal a wallet accepts. When it asks
// for nothing (paid, or expired) neither is shown.
function orderScreen(order: Order, request: bigint | null): string {
  const lang = getLang();
  const head = `
    <h1>${esc(t('order.title'))}</h1>
    <p class="amount">${esc(formatMoney(order.amount, lang))} <span class="unit">USDC</span></p>
    <p>${esc(t('order.number'))} <span class="mono" data-order-id>${order.id}</span></p>
    <div class="status" role="status" aria-live="polite" data-status></div>
    <p class="countdown" data-countdown></p>`;
  const tail = `
    <p class="received" data-received></p>
    <ul class="payments" data-payments></ul>
    <div class="order-actions" data-order-actions></div>`;
  if (request === null) return head + tail;
  const target = paymentTarget(order.merchant, order.id, order.mode);
  const remaining = request !== order.amount; // UNDERPAID: the request asks for the rest
  const row = (label: string, shown: string, value: string) => `
    <dt>${esc(label)}</dt>
    <dd><span class="mono">${esc(shown)}</span>
      <button type="button" data-action="copy" data-copy="${esc(value)}">${esc(t('order.copy'))}</button></dd>`;
  return `${head}
    ${remaining ? `<p><strong>${esc(t('order.remaining'))}: ${esc(formatMoney(request, lang))} USDC</strong></p>` : ''}
    <div class="request" data-request></div>
    <dl class="details">
      ${row(t('order.payTo'), target.destination, target.destination)}
      ${row(remaining ? t('order.remaining') : USDC_CODE, formatMoney(request, lang), formatAmount(request))}
      ${row(t('settings.issuer'), shortIssuer, USDC_ISSUER)}
      ${target.memo === undefined ? '' : row(t('order.memo'), target.memo, target.memo)}
    </dl>
    ${order.mode === 'muxed'
      ? `<button type="button" data-action="use-memo">${esc(t('order.useMemo'))}</button>`
      : `<p>${esc(t('order.memoOn'))}</p>`}${tail}`;
}

const STATE_ICONS: Record<OrderState, string> = {
  WAITING: '⏳',
  CONFIRMED: '✓',
  UNDERPAID: '!',
  OVERPAID: '!',
  WRONG_ASSET: '✕',
  EXPIRED: '⌛',
};

function stateLabel(state: OrderState): string {
  return t(`state.${state}` as Key);
}

const EXPLORER_TX = 'https://stellar.expert/explorer/testnet/tx/';

// One payment: amount and asset, ledger time, the full transaction hash linked to the explorer, and
// its flags. A refund-flagged or late payment is listed but never counted.
function paymentRow(order: Order, p: Payment): string {
  const lang = getLang();
  const tags = paymentTags(order, p, lang);
  return `<li>
    <span class="pay-amount">${esc(formatMoney(p.amount, lang))} ${esc(assetLabel(p.asset))}</span>
    <span class="pay-time">${esc(formatDateTime(p.ledgerCloseTime, lang))}</span>
    <a class="mono hash" href="${EXPLORER_TX}${esc(p.txHash)}" target="_blank" rel="noopener">${esc(p.txHash)}</a>
    ${tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}
  </li>`;
}

// The receipt: order number, expected amount, USDC received, state (label and code), every payment
// with its full hash, the ledger date and time, the network and the merchant. Share, Save (PNG)
// and Copy text work on the same lines; Back returns to the order.
function receiptScreen(order: Order, lines: readonly string[]): string {
  const lang = getLang();
  return `
    <h1>${esc(t('receipt.title'))}</h1>
    <p>${esc(t('order.number'))} <span class="mono" data-order-id>${order.id}</span></p>
    <p class="amount">${esc(formatMoney(order.amount, lang))} <span class="unit">USDC</span></p>
    <p class="received">${esc(t('order.received'))}: ${esc(formatMoney(receivedUsdc(order), lang))} USDC</p>
    <div class="status" data-status data-state="${order.state}">
      <span class="icon" aria-hidden="true">${STATE_ICONS[order.state]}</span>
      <span class="label">${esc(stateLabel(order.state))}</span>
      <span class="code mono" data-state-code>${order.state}</span>
    </div>
    <ul class="payments">${order.payments.map((p) => paymentRow(order, p)).join('')}</ul>
    <p>${esc(formatDateTime(receiptTime(order), lang))}</p>
    <p>${esc(t('settings.network'))}</p>
    <p>${esc(t('settings.merchant'))}: <span class="mono">${esc(shortAddress(order.merchant))}</span></p>
    <div class="order-actions">
      <button type="button" class="primary" data-action="share-receipt">${esc(t('receipt.share'))}</button>
      <button type="button" data-action="save-receipt">${esc(t('receipt.save'))}</button>
      <button type="button" data-action="copy" data-copy="${esc(lines.join('\n'))}">${esc(t('receipt.copyText'))}</button>
      <button type="button" class="secondary" data-action="go" data-screen="order">${esc(t('receipt.back'))}</button>
    </div>`;
}

// Time left in ledger time; once expiry is reached, "checking the ledger" until core has read a
// ledger closed after it and made the order final.
function countdown(order: Order, now: number): string {
  if (order.finalized) return '';
  const left = order.expiresAt - now;
  if (left <= 0) return t('order.checking');
  return `${t('order.expiresIn')}: ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

function updateOrder(order: Order, now: number): void {
  const lang = getLang();
  const status = $('[data-status]');
  status.dataset.state = order.state;
  setHtml(status, `
    <span class="icon" aria-hidden="true">${STATE_ICONS[order.state]}</span>
    <span class="label">${esc(stateLabel(order.state))}</span>
    <span class="code mono" data-state-code>${order.state}</span>`);
  $('[data-countdown]').textContent = countdown(order, now);
  setHtml($('[data-received]'), order.payments.length === 0
    ? ''
    : `${esc(t('order.received'))}: ${esc(formatMoney(receivedUsdc(order), lang))} USDC`);
  setHtml($('[data-payments]'), order.payments.map((p) => paymentRow(order, p)).join(''));
  setHtml($('[data-order-actions]'), order.state === 'WAITING' ? '' : `
    <button type="button" data-action="go" data-screen="receipt">${esc(t('order.receipt'))}</button>
    <button type="button" class="primary" data-action="go" data-screen="register">${esc(t('order.newSale'))}</button>`);
}

// "Listed for the shopkeeper to resolve": an order with a refund-flagged or a late payment.
function needsAttention(order: Order): boolean {
  return order.payments.some((p) => needsRefund(p) || isLate(order, p));
}

function updateOrders(orders: readonly Order[], attentionOnly: boolean): void {
  const lang = getLang();
  $('[data-attention]').setAttribute('aria-pressed', String(attentionOnly));
  const shown = attentionOnly ? orders.filter(needsAttention) : orders;
  setHtml($('[data-orders]'), orders.length === 0
    ? `<li class="empty">${esc(t('orders.empty'))}</li>`
    : shown.map((o) => `<li>
      <button type="button" class="order-row" data-action="open-order" data-order-id="${o.id}">
        <span>${esc(formatDateTime(o.createdAt, lang))}</span>
        <span class="mono">${o.id}</span>
        <span>${esc(formatMoney(o.amount, lang))} USDC</span>
        <span class="state" data-state="${o.state}">${esc(stateLabel(o.state))}</span>
        ${needsAttention(o) ? `<span class="badge">${esc(t('orders.attention'))}</span>` : ''}
      </button></li>`).join(''));
}

// The QR, the "Open in wallet" link and the "Copy payment request" button carry the one URI built
// for `request`, and are added together once Sep7Pay (loaded on demand) has built it.
function fillRequest(order: Order, request: bigint): void {
  const build = builds;
  void paymentUri(paymentTarget(order.merchant, order.id, order.mode), request).then((uri) => {
    if (build !== builds) return; // the screen was rebuilt meanwhile
    const box = $('[data-request]');
    box.innerHTML = `
      <canvas class="qr"></canvas>
      <a href="${esc(uri)}" data-request-link>${esc(t('order.openWallet'))}</a>
      <button type="button" data-action="copy" data-copy="${esc(uri)}" data-request-copy>${esc(t('order.copyRequest'))}</button>`;
    return drawQr(box.querySelector('canvas')!, uri);
  });
}

function copy(button: HTMLElement): void {
  // navigator.clipboard is missing outside a secure context (plain http on a LAN address).
  void navigator.clipboard?.writeText(button.dataset.copy ?? '').then(
    () => {
      button.textContent = t('order.copied');
    },
    () => undefined,
  );
}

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
    else if (action === 'use-memo') actions.useMemo();
    else if (action === 'open-order') actions.openOrder(BigInt(target.dataset.orderId!));
    else if (action === 'attention') actions.toggleAttention();
    else if (action === 'copy') copy(target);
    else if (action === 'save-receipt') void receipt?.file.then(saveReceipt);
    else if (action === 'share-receipt' && receipt !== null) {
      const { lines } = receipt;
      void receipt.file.then((file) => shareReceipt(file, lines));
    }
    else if (action === 'create') {
      void actions.create().then((error) => {
        const message = document.querySelector<HTMLElement>('[data-register-message]');
        if (message !== null) message.textContent = error === null ? '' : t(error);
      });
    }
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
