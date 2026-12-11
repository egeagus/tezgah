import { formatAmount, isLate, isValidMerchant, needsRefund, paymentTarget, receivedUsdc, USDC_ISSUER } from '@tezgah/core';
import type { Order, OrderState, Payment } from '@tezgah/core';
import { version } from '../package.json';
import { formatDateTime, formatMoney, formatTyped, keypadStroops } from './format.js';
import type { KeypadKey } from './format.js';
import { getLang, t } from './i18n.js';
import type { Key, Lang } from './i18n.js';
import { drawQr } from './qr.js';
import { assetLabel, canShareFiles, paymentFlags, receiptLines, receiptPng, receiptTime, saveReceipt, shareReceipt, shortAddress } from './receipt.js';
import type { PaymentFlag } from './receipt.js';
import { paymentUri, requestAmount } from './request.js';
import type { Settings } from './storage.js';

// The app is one index.html with a header and five <section> screens; only the shown screen is
// visible. There is no router. All text comes from t(). Each screen has at most one primary action;
// Orders, Settings and the language sit behind the header menu.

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
const LONG_PRESS_MS = 600;
const COPY_FEEDBACK_MS = 2_000;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

function esc(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// A mark or icon from the sprite in index.html.
function icon(id: string, className = 'ic'): string {
  return `<svg class="${className}" aria-hidden="true" focusable="false"><use href="#${id}"/></svg>`;
}

// The screen, language and open request (or receipt text) the sections were last built for. A
// render with the same three only updates what changes in place, so typing in Settings or on the
// keypad keeps focus and input.
let built: { screen: Screen; lang: Lang; request: string } | null = null;
// Bumped on every rebuild, so a request URI that arrives after its screen was replaced is dropped.
let builds = 0;
// The receipt on screen: its text, and its PNG, drawn when the receipt was built.
let receipt: { lines: string[]; file: Promise<File> } | null = null;

// A paid or final order is shown as a full-width state panel, readable across the counter; until
// then the order screen is the payment screen (QR and pay-by-hand rows while it asks for an amount).
// CONFIRMED and OVERPAID ask for nothing more even before expiry.
function isSettled(order: Order): boolean {
  return order.finalized || order.state === 'CONFIRMED' || order.state === 'OVERPAID';
}

// `orders` are the merchant's watched orders, newest first; `now` is the ledger time estimate (unix
// seconds). It only drives the countdown and when the request is taken down; the state never
// depends on it.
export function render(state: ViewState, settings: Settings, orders: readonly Order[], now: number): void {
  const lang = getLang();
  const showsOrder = state.screen === 'order' || state.screen === 'receipt';
  const order = showsOrder ? (orders.find((o) => o.id === state.currentOrderId) ?? null) : null;
  // The amount the request asks for now; null means no QR and no copy of the request.
  const request = order === null || state.screen !== 'order' ? null : requestAmount(order, now);
  const settled = order !== null && isSettled(order);
  // The receipt is rebuilt, and its PNG redrawn, whenever its text changes (a late payment).
  const lines = order === null || state.screen !== 'receipt' ? null : receiptLines(order, lang);
  const requestKey = order === null ? '' : lines !== null ? lines.join('\n') : `${order.id}:${order.mode}:${request}:${settled}`;
  if (built === null || built.screen !== state.screen || built.lang !== lang || built.request !== requestKey) {
    builds += 1;
    renderHeader(state.screen);
    for (const screen of SCREENS) {
      const section = $(`#screen-${screen}`);
      section.hidden = screen !== state.screen;
      if (screen !== state.screen) section.innerHTML = '';
      else if (screen === 'order' && order !== null) section.innerHTML = orderScreen(order, request, settled);
      else if (screen === 'receipt' && order !== null && lines !== null) section.innerHTML = receiptScreen(order, lines);
      else section.innerHTML = BUILDERS[screen](settings);
    }
    if (state.screen === 'settings') fillSettings(settings);
    if (state.screen === 'order' && order !== null && request !== null) fillRequest(order, request);
    receipt = order !== null && lines !== null ? { lines, file: receiptPng(order, lang) } : null;
    built = { screen: state.screen, lang, request: requestKey };
  }
  updateNet(state);
  if (state.screen === 'register') updateAmount(state.amountText);
  if (state.screen === 'order' && order !== null) updateOrder(order, now, settled);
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

// One row at 360 px: the lockup (back to the register), a quiet TESTNET label and the menu with
// Orders, Settings and the language. The receipt has a back arrow instead. The banner sits under it.
function renderHeader(screen: Screen): void {
  const start = screen === 'receipt'
    ? `<button type="button" class="icob" data-action="go" data-screen="order" aria-label="${esc(t('receipt.back'))}">${icon('i-back')}</button>
       <span class="a-title">${esc(t('order.receipt'))}</span>`
    : `<button type="button" class="lockup" data-action="go" data-screen="register" aria-label="${esc(t('nav.register'))}">${LOGO}${esc(t('app.name'))}</button>`;
  const menu = screen === 'receipt' ? '' : `
      <div class="menu-wrap">
        <button type="button" class="icob" data-action="menu" aria-expanded="false" aria-controls="menu" aria-label="${esc(t('nav.menu'))}">${icon('i-menu')}</button>
        <div class="menu" id="menu" hidden>
          <button type="button" data-action="go" data-screen="orders">${esc(t('nav.orders'))}</button>
          <button type="button" data-action="go" data-screen="settings">${esc(t('nav.settings'))}</button>
          <span class="lang" role="group" aria-label="${esc(t('nav.language'))}">${langButtons()}</span>
        </div>
      </div>`;
  $('#topbar').innerHTML = `
    <div class="a-h">
      ${start}
      <span class="eb testnet">${esc(t('app.testnet'))}</span>${menu}
    </div>
    <p class="a-ban" role="status" data-banner hidden></p>`;
}

function setMenu(open: boolean): void {
  const menu = document.querySelector<HTMLElement>('#menu');
  if (menu === null) return;
  menu.hidden = !open;
  $('[data-action="menu"]').setAttribute('aria-expanded', String(open));
}

const BANNER_MARKS = { 'net.offline': 'm-cross', 'net.checking': 'm-clock', 'net.recovered': 'm-check' } as const;

// The banner under the header; online, nothing is shown. Offline, it stays until a poll succeeds:
// the QR stays up (the customer's wallet pays over its own network), the countdown runs and the
// state never changes because of the drop. Back online it says the missed payments are being
// checked, then for 5 s that they were. Only "offline" is red; the other two are neutral.
function updateNet(state: ViewState): void {
  const key = state.checking ? 'net.checking' : !state.online ? 'net.offline' : state.recoveredAt !== null ? 'net.recovered' : null;
  const banner = $('[data-banner]');
  banner.hidden = key === null;
  banner.dataset.kind = key ?? '';
  setHtml(banner, key === null ? '' : `${icon(BANNER_MARKS[key])}<span>${esc(t(key))}</span>`);
}

function updateAmount(amountText: string): void {
  $('[data-amount]').textContent = formatTyped(amountText, getLang());
  $<HTMLButtonElement>('#create').disabled = keypadStroops(amountText) <= 0n;
}

const BUILDERS: Record<Screen, (settings: Settings) => string> = {
  // The amount at the top, the keypad and Create QR at the bottom, in thumb reach. Clear is a quiet
  // link under the amount and a long-press on backspace.
  register: () => {
    const decimal = getLang() === 'tr' ? ',' : '.';
    const key = (k: KeypadKey, label: string, aria?: string) =>
      `<button type="button" class="a-key" data-action="key" data-key="${k}"${aria ? ` aria-label="${esc(aria)}"` : ''}>${label}</button>`;
    return `
      <div class="a-body register">
        <p class="help" id="amount-hint">${esc(t('keypad.hint'))}</p>
        <output class="a-amt" aria-live="polite" aria-labelledby="amount-hint"><span data-amount></span><span class="u">USDC</span></output>
        <button type="button" class="btn-t" data-action="key" data-key="clear">${esc(t('keypad.clear'))}</button>
        <div class="spacer"></div>
        <div class="a-keys">
          ${DIGITS.map((d) => key(d, d)).join('')}
          ${key('decimal', decimal, t('keypad.decimal'))}
          ${key('0', '0')}
          ${key('back', icon('i-bksp'), t('keypad.back'))}
        </div>
        <button type="button" class="btn btn-p big" id="create" data-action="create" disabled>${esc(t('keypad.create'))}</button>
        <p class="message" role="alert" data-register-message></p>
      </div>`;
  },
  order: () => `
    <div class="a-body">
      <h1>${esc(t('order.title'))}</h1>
      <p class="help">${esc(t('order.empty'))}</p>
      <button type="button" class="btn btn-p big" data-action="go" data-screen="register">${esc(t('nav.register'))}</button>
    </div>`,
  receipt: () => `
    <div class="a-body">
      <h1>${esc(t('receipt.title'))}</h1>
      <p class="help">${esc(t('receipt.empty'))}</p>
      <button type="button" class="btn btn-p big" data-action="go" data-screen="register">${esc(t('nav.register'))}</button>
    </div>`,
  orders: () => `
    <div class="a-body">
      <h1>${esc(t('orders.title'))}</h1>
      <button type="button" class="chip" data-action="attention" data-attention aria-pressed="false">${esc(t('orders.attention'))}</button>
      <ul class="orders" data-orders></ul>
    </div>`,
  settings: (settings) => `
    <div class="a-body">
      <h1>${esc(t('settings.title'))}</h1>
      ${isValidMerchant(settings.merchant) ? '' : `<p class="help">${esc(t('settings.firstRun'))}</p>`}
      <form id="settings-form" class="settings" novalidate>
        <label class="field"><span class="eb-l">${esc(t('settings.merchant'))}</span>
          <input name="merchant" class="mono" autocomplete="off" autocapitalize="characters" spellcheck="false">
        </label>
        <label class="field"><span class="eb-l">${esc(t('settings.horizon'))}</span>
          <input name="horizonUrl" type="url" class="mono" autocomplete="off" spellcheck="false">
        </label>
        <label class="switch"><input name="memoMode" type="checkbox" role="switch"> ${esc(t('settings.memoMode'))}</label>
        <div class="field"><span class="eb-l">${esc(t('settings.language'))}</span>
          <span class="lang" role="group" aria-label="${esc(t('settings.language'))}">${langButtons()}</span></div>
        <p>${esc(t('settings.network'))}</p>
        <dl class="facts">
          <dt>${esc(t('settings.issuer'))}</dt><dd class="mono">${esc(USDC_ISSUER)}</dd>
          <dt>${esc(t('settings.version'))}</dt><dd class="mono">${esc(version)}</dd>
        </dl>
        <p class="message" role="alert" data-settings-message></p>
        <button type="submit" class="btn btn-p big">${esc(t('settings.save'))}</button>
      </form>
    </div>`,
};

// An address in groups of four for reading; the Copy button copies it without spaces.
function grouped(address: string): string {
  return address.replace(/(.{4})(?!$)/g, '$1 ');
}

// A pay-by-hand row: label, value and its own Copy button.
function copyRow(label: string, shown: string, value: string, address = false): string {
  return `
    <div class="a-row"><span class="eb">${esc(label)}</span><span class="val${address ? ' addr' : ''}">${esc(shown)}</span>
      <button type="button" class="btn btn-s btn-sm" data-action="copy" data-copy="${esc(value)}">${icon('i-copy')}<span>${esc(t('order.copy'))}</span></button></div>`;
}

// The order screen. A settled order is a state panel (filled in by updateOrder) above its payments
// and actions. Otherwise it is the payment screen: amount, order number, the state line with the
// countdown and, while the order asks for an amount, the QR (filled in by fillRequest) and the
// details a customer types by hand, each with a Copy button; the copied amount is the canonical
// dot-decimal a wallet accepts. Once expiry is reached the QR and the rows are taken down.
function orderScreen(order: Order, request: bigint | null, settled: boolean): string {
  const lang = getLang();
  if (settled) {
    return `
      <div class="panel" role="status" aria-live="polite" data-status></div>
      <div class="a-body">
        <p class="a-meta"><span class="eb">${esc(t('label.order'))}</span><span class="mono" data-order-id>${order.id}</span><span class="mono c-slate">· ${esc(formatMoney(order.amount, lang))} USDC</span></p>
        <div class="pays" data-payments></div>
        <p class="help" data-help></p>
        <div class="a-act" data-order-actions></div>
      </div>`;
  }
  const head = `
    <div class="a-top">
      <p class="a-amt md">${esc(formatMoney(order.amount, lang))}<span class="u">USDC</span></p>
      <p class="a-ord"><span class="eb">${esc(t('label.order'))}</span><span class="v" data-order-id>${order.id}</span></p>
    </div>
    <div class="a-state">
      <span class="a-word" role="status" aria-live="polite" data-status></span>
      <span class="vh">${esc(t('order.expiresIn'))}</span><span class="cd" data-countdown></span>
    </div>
    <div class="a-note" data-note></div>`;
  const quiet = (withRequest: boolean) => `
    <div class="a-quiet">
      ${withRequest ? `<button type="button" class="btn-t" data-action="copy" data-request-copy hidden><span>${esc(t('order.copyRequest'))}</span></button>` : ''}
      ${withRequest && order.mode === 'muxed' ? `<button type="button" class="btn-t" data-action="use-memo">${esc(t('order.useMemo'))}</button>` : ''}
      <button type="button" class="btn-t" data-action="go" data-screen="register">${esc(t('order.newSale'))}</button>
    </div>`;
  if (request === null) return `<div class="a-body">${head}<div class="pays" data-payments></div>${quiet(false)}</div>`;
  const target = paymentTarget(order.merchant, order.id, order.mode);
  const remaining = request !== order.amount; // UNDERPAID: the request asks for the rest
  const shown = formatMoney(request, lang);
  return `
    <div class="a-body">${head}
      <div class="qr-tile" data-request role="img" aria-label="${esc(t('order.qr', { amount: shown }))}"></div>
      ${order.mode === 'memo' ? `<p class="a-memo">${esc(t('order.memoOn'))}</p>` : `<p class="help">${esc(t('order.scanHelp'))}</p>`}
      <div class="a-rows">
        ${copyRow(t('label.payTo'), grouped(target.destination), target.destination, true)}
        ${copyRow(t(remaining ? 'label.remaining' : 'label.amount'), `${shown} USDC`, formatAmount(request))}
        ${target.memo === undefined ? '' : copyRow(t('label.memo'), target.memo, target.memo)}
      </div>
      <details class="a-asset">
        <summary>${esc(t('order.assetDetails'))}</summary>
        <div class="a-rows">${copyRow(t('label.issuer'), grouped(USDC_ISSUER), USDC_ISSUER, true)}</div>
      </details>
      <div class="pays" data-payments></div>
      ${quiet(true)}
    </div>`;
}

const STATE_MARKS: Record<OrderState, string> = {
  WAITING: 'm-clock',
  CONFIRMED: 'm-check',
  UNDERPAID: 'm-minus',
  OVERPAID: 'm-plus',
  WRONG_ASSET: 'm-cross',
  EXPIRED: 'm-clock',
};

function stateLabel(state: OrderState): string {
  return t(`state.${state}` as Key);
}

// The localized label, and the code beside it only where it differs (Turkish, and WRONG ASSET), so
// the SOW's state name is on screen in both languages and English never prints it twice.
function stateWord(state: OrderState, codeClass: string): string {
  const label = stateLabel(state);
  return `<span class="label">${esc(label)}</span>${label === state ? '' : ` <span class="${codeClass}" data-state-code>${state}</span>`}`;
}

const FLAG_STYLE: Record<PaymentFlag, { tone: string; mark: string | null }> = {
  'order.refund': { tone: 'c-bad', mark: 'm-return' },
  'order.late': { tone: 'c-warn', mark: 'm-clock' },
  'order.pathPayment': { tone: 'c-slate', mark: null },
};

const EXPLORER_TX = 'https://stellar.expert/explorer/testnet/tx/';

function shortHash(hash: string): string {
  return `${hash.slice(0, 6)}…${hash.slice(-6)}`;
}

function tags(order: Order, p: Payment): string {
  const flags = paymentFlags(order, p);
  if (flags.length === 0) return '';
  return `<span class="tags">${flags.map((flag) => {
    const { tone, mark } = FLAG_STYLE[flag];
    return `<span class="tag ${tone}">${mark === null ? '' : icon(mark)}${esc(t(flag))}</span>`;
  }).join('')}</span>`;
}

// One payment: amount and asset, ledger time, its flags, and the full transaction hash linked to
// the explorer. A refund-flagged or late payment is listed but never counted.
function paymentRow(order: Order, p: Payment): string {
  const lang = getLang();
  return `<div class="pay">
    <span>${esc(formatMoney(p.amount, lang))} ${esc(assetLabel(p.asset))}</span>
    <span class="t">${esc(formatDateTime(p.ledgerCloseTime, lang))}</span>
    ${tags(order, p)}
    <a class="full" href="${EXPLORER_TX}${esc(p.txHash)}" target="_blank" rel="noopener">${esc(p.txHash)}</a>
  </div>`;
}

const PANEL_FILL: Record<OrderState, string> = {
  WAITING: 'p-ink',
  CONFIRMED: 'p-ok',
  UNDERPAID: 'p-warn',
  OVERPAID: 'p-warn',
  WRONG_ASSET: 'p-bad',
  EXPIRED: 'p-ink',
};

// The state panel: mark, state word (and code), what happened in plain words, the amounts in mono,
// and the short hash of each counted payment, big enough to match on stellar.expert.
function panel(order: Order): string {
  const lang = getLang();
  const money = (stroops: bigint) => esc(formatMoney(stroops, lang));
  const received = receivedUsdc(order);
  const inTime = order.payments.filter((p) => !isLate(order, p));
  const settle = esc(t('final.settle'));
  // Only the shown state's lines are built: the others could ask formatMoney for a negative amount.
  const details: Record<OrderState, () => string> = {
    WAITING: () => '',
    CONFIRMED: () => `<p class="p-l2">${esc(t('final.confirmed'))}</p><p class="p-amt">${money(received)} USDC</p>`,
    UNDERPAID: () => `<p class="p-amt sm">${money(received)} / ${money(order.amount)} USDC</p>
      <p class="p-l2"><b>${esc(t('final.short', { amount: formatMoney(order.amount - received, lang) }))}</b> ${settle}</p>`,
    OVERPAID: () => `<p class="p-amt">${money(received)} USDC</p>
      <p class="p-l2"><b>${esc(t('final.over', { amount: formatMoney(received - order.amount, lang) }))}</b> ${settle}</p>`,
    WRONG_ASSET: () => `<p class="p-l2">${esc(t('final.notUsdc', { paid: inTime.filter(needsRefund).map((p) => `${formatMoney(p.amount, lang)} ${assetLabel(p.asset)}`).join(', ') }))}</p>
      <p class="p-l2"><b>${esc(t('order.refund'))}.</b> ${esc(t('final.nothingCounted'))}</p>`,
    EXPIRED: () => `<p class="p-l2">${esc(t('final.expired', { minutes: String(Math.round((order.expiresAt - order.createdAt) / 60)) }))}</p>
      <p class="p-amt sm">${money(order.amount)} USDC</p>`,
  };
  return `${icon(STATE_MARKS[order.state], 'mk')}
    <p class="p-word">${stateWord(order.state, 'p-code')}</p>
    ${details[order.state]()}
    ${inTime.map((p) => `<p class="p-hash">${esc(shortHash(p.txHash))}</p>`).join('')}`;
}

// The receipt: a slip with the order number, expected amount, USDC received, state (label and
// code), every payment with its full hash, the ledger date and time, the network and the merchant.
// The main action is Share where the device shares files, else Save (PNG); Copy text is secondary.
// Back is the header arrow.
function receiptScreen(order: Order, lines: readonly string[]): string {
  const lang = getLang();
  const share = canShareFiles();
  const row = (label: string, value: string, attribute = '') =>
    `<div class="r"><span>${esc(label)}</span><span${attribute}>${esc(value)}</span></div>`;
  return `
    <div class="a-body slip-ground">
      <div class="slipw"><div class="rcpt">
        <h1>${esc(t('receipt.title'))}</h1>
        <div class="dash"></div>
        ${row(t('order.number'), order.id.toString(), ' data-order-id')}
        ${row(t('receipt.expected'), `${formatMoney(order.amount, lang)} USDC`, ' data-expected')}
        ${row(t('order.received'), `${formatMoney(receivedUsdc(order), lang)} USDC`, ' data-received')}
        <div class="dash"></div>
        <p class="st" data-status data-state="${order.state}">${icon(STATE_MARKS[order.state])}${stateWord(order.state, 'code')}</p>
        <div class="dash"></div>
        ${order.payments.map((p) => `
          ${row(`${formatMoney(p.amount, lang)} ${assetLabel(p.asset)}`, formatDateTime(p.ledgerCloseTime, lang))}
          ${tags(order, p)}
          <a class="hx" href="${EXPLORER_TX}${esc(p.txHash)}" target="_blank" rel="noopener">${esc(p.txHash)}</a>`).join('')}
        ${row(t('receipt.ledgerTime'), formatDateTime(receiptTime(order), lang))}
        <p>${esc(t('settings.network'))}</p>
        ${row(t('settings.merchant'), shortAddress(order.merchant))}
      </div></div>
      <div class="a-act">
        <button type="button" class="btn btn-p big" data-action="${share ? 'share-receipt' : 'save-receipt'}">${esc(t(share ? 'receipt.share' : 'receipt.save'))}</button>
        <button type="button" class="btn btn-s" data-action="copy" data-copy="${esc(lines.join('\n'))}"><span>${esc(t('receipt.copyText'))}</span></button>
        ${share ? `<button type="button" class="btn-t" data-action="save-receipt">${esc(t('receipt.save'))}</button>` : ''}
      </div>
    </div>`;
}

// Time left in ledger time; once expiry is reached, "checking the ledger" until core has read a
// ledger closed after it and made the order final.
function countdown(order: Order, now: number): string {
  if (order.finalized) return '';
  const left = order.expiresAt - now;
  if (left <= 0) return t('order.checking');
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

function updateOrder(order: Order, now: number, settled: boolean): void {
  const lang = getLang();
  const status = $('[data-status]');
  status.dataset.state = order.state;
  const payments = order.payments.map((p) => paymentRow(order, p)).join('');
  if (settled) {
    status.className = `panel ${PANEL_FILL[order.state]}`;
    setHtml(status, panel(order));
    setHtml($('[data-payments]'), `<span class="eb">${esc(t('label.payments'))}</span>${payments || `<p class="help none">${esc(t('final.noPayments'))}</p>`}`);
    $('[data-help]').textContent = order.state === 'OVERPAID' ? t('final.overHelp') : order.state === 'WRONG_ASSET' ? t('final.wrongHelp') : '';
    setHtml($('[data-order-actions]'), `
      <button type="button" class="btn btn-p big" data-action="go" data-screen="register">${esc(t('order.newSale'))}</button>
      ${order.payments.length === 0 ? '' : `<button type="button" class="btn btn-s" data-action="go" data-screen="receipt">${esc(t('order.receipt'))}</button>`}`);
    return;
  }
  setHtml(status, `${icon(STATE_MARKS[order.state])}${stateWord(order.state, 'scode')}`);
  $('[data-countdown]').textContent = countdown(order, now);
  const received = receivedUsdc(order);
  setHtml($('[data-note]'), order.state === 'UNDERPAID'
    ? `<div class="remain"><span class="eb">${esc(t('label.remaining'))}</span>
        <p class="a-amt">${esc(formatMoney(order.amount - received, lang))}<span class="u">USDC</span></p>
        <span class="help">${esc(t('order.receivedOf', { received: formatMoney(received, lang), amount: formatMoney(order.amount, lang) }))}</span></div>`
    : order.state === 'WRONG_ASSET' ? `<p class="c-bad">${esc(t('order.wrongAsset'))}</p>` : '');
  setHtml($('[data-payments]'), payments === '' ? '' : `<span class="eb">${esc(t('label.payments'))}</span>${payments}`);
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
    ? `<li class="help">${esc(t('orders.empty'))}</li>`
    : shown.map((o) => `<li>
      <button type="button" class="order-row" data-action="open-order" data-order-id="${o.id}">
        <span class="o-time">${esc(formatDateTime(o.createdAt, lang))}</span>
        <span class="mono">${o.id}</span>
        <span class="mono o-amt">${esc(formatMoney(o.amount, lang))} USDC</span>
        <span class="state" data-state="${o.state}">${icon(STATE_MARKS[o.state])}${esc(stateLabel(o.state))}</span>
        ${needsAttention(o) ? `<span class="tag c-warn">${esc(t('orders.attention'))}</span>` : ''}
      </button></li>`).join(''));
}

// The QR and the "Copy payment request" button carry the one URI built for `request`, and are
// filled in together once Sep7Pay (loaded on demand) has built it. Until then the QR tile is an
// empty white square of the same size, so nothing moves.
function fillRequest(order: Order, request: bigint): void {
  const build = builds;
  void paymentUri(paymentTarget(order.merchant, order.id, order.mode), request).then((uri) => {
    if (build !== builds) return; // the screen was rebuilt meanwhile
    const tile = $('[data-request]');
    tile.innerHTML = '<canvas class="qr"></canvas>';
    const copyRequest = $('[data-request-copy]');
    copyRequest.dataset.copy = uri;
    copyRequest.hidden = false;
    return drawQr(tile.querySelector('canvas')!, uri);
  });
}

// Copies the button's data-copy. Its label says "Copied" for 2 s, announced through the live region.
// Without a clipboard (plain http on a LAN address) it selects the row's value and says "Select and
// copy" instead of failing silently.
function copy(button: HTMLElement): void {
  const label = button.querySelector('span') ?? button;
  button.dataset.label ??= label.textContent ?? '';
  const feedback = (key: Key) => {
    label.textContent = t(key);
    $('[data-live]').textContent = t(key);
    setTimeout(() => {
      label.textContent = button.dataset.label ?? '';
    }, COPY_FEEDBACK_MS);
  };
  const selectValue = () => {
    const value = button.closest('.a-row')?.querySelector('.val');
    if (value) getSelection()?.selectAllChildren(value);
    feedback('order.selectCopy');
  };
  if (navigator.clipboard === undefined) return selectValue();
  navigator.clipboard.writeText(button.dataset.copy ?? '').then(() => feedback('order.copied'), selectValue);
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
  // A long-press on backspace clears the amount; the click that ends it is then ignored.
  let pressTimer: ReturnType<typeof setTimeout> | undefined;
  let longPressed = false;
  document.addEventListener('pointerdown', (event) => {
    if ((event.target as Element).closest('[data-key="back"]') === null) return;
    longPressed = false;
    pressTimer = setTimeout(() => {
      longPressed = true;
      actions.key('clear');
    }, LONG_PRESS_MS);
  });
  for (const type of ['pointerup', 'pointercancel'] as const) document.addEventListener(type, () => clearTimeout(pressTimer));

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || document.querySelector('#menu:not([hidden])') === null) return;
    setMenu(false);
    $('[data-action="menu"]').focus();
  });

  document.addEventListener('click', (event) => {
    const element = event.target as Element;
    const target = element.closest<HTMLElement>('[data-action]');
    // A tap outside the open menu, or on one of its items, closes it.
    if (element.closest('.menu-wrap') === null || target?.closest('#menu')) setMenu(false);
    if (target === null) return;
    const { action, screen, lang, key } = target.dataset;
    if (action === 'menu') setMenu(target.getAttribute('aria-expanded') !== 'true');
    else if (action === 'go') actions.go(screen as Screen);
    else if (action === 'lang') actions.setLang(lang as Lang);
    else if (action === 'key') {
      if (key === 'back' && longPressed) longPressed = false;
      else actions.key(key as KeypadKey);
    }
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
      // "Creating…" while the order is created (the wallet SDK may still be loading).
      const button = target as HTMLButtonElement;
      const restore = () => {
        button.textContent = t('keypad.create');
        button.disabled = false;
      };
      button.textContent = t('keypad.creating');
      button.disabled = true;
      void actions.create().then((error) => {
        const message = document.querySelector<HTMLElement>('[data-register-message]');
        if (message !== null) message.textContent = error === null ? '' : t(error);
        if (button.isConnected) restore();
      }, restore);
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
