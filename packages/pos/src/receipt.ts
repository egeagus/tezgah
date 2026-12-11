import { isLate, isUsdc, needsRefund, receivedUsdc, USDC_ASSET, USDC_CODE } from '@tezgah/core';
import type { Order, Payment } from '@tezgah/core';
import { formatDateTime, formatMoney } from './format.js';
import { en, tr } from './i18n.js';
import type { Key, Lang } from './i18n.js';

// The receipt: the same lines on screen, in the PNG and in the shared or copied text. A flagged
// payment is only marked; refunding it is the shopkeeper's business (no refund code here).

const TABLES: Record<Lang, Record<Key, string>> = { tr, en };

export function assetLabel(asset: string): string {
  if (asset === USDC_ASSET) return USDC_CODE;
  if (asset === 'XLM') return asset;
  const [code = '', issuer = ''] = asset.split(':');
  return `${code} (${issuer.slice(0, 4)}…${issuer.slice(-4)})`;
}

export type PaymentFlag = 'order.refund' | 'order.late' | 'order.pathPayment';

// A payment's flags: refund needed (not Circle USDC), arrived after expiry, XLM -> USDC path payment.
export function paymentFlags(order: Order, p: Payment): PaymentFlag[] {
  const flags: PaymentFlag[] = [];
  if (needsRefund(p)) flags.push('order.refund');
  if (isLate(order, p)) flags.push('order.late');
  if (p.sourceAsset === 'XLM' && isUsdc(p)) flags.push('order.pathPayment');
  return flags;
}

export function paymentTags(order: Order, p: Payment, lang: Lang): string[] {
  return paymentFlags(order, p).map((flag) => TABLES[lang][flag]);
}

export function shortAddress(address: string): string {
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

// The ledger time the receipt is dated with: the last payment's, or the order's creation when none
// arrived.
export function receiptTime(order: Order): number {
  return order.payments.at(-1)?.ledgerCloseTime ?? order.createdAt;
}

export function receiptLines(order: Order, lang: Lang): string[] {
  const text = TABLES[lang];
  const label = text[`state.${order.state}` as Key];
  return [
    text['receipt.title'],
    `${text['order.number']}: ${order.id}`,
    `${formatMoney(order.amount, lang)} USDC`,
    `${text['order.received']}: ${formatMoney(receivedUsdc(order), lang)} USDC`,
    label === order.state ? label : `${label} (${order.state})`, // the code too, where the label is translated
    ...order.payments.flatMap((p) => [
      [`${formatMoney(p.amount, lang)} ${assetLabel(p.asset)}`, formatDateTime(p.ledgerCloseTime, lang), ...paymentTags(order, p, lang)].join(' · '),
      p.txHash,
    ]),
    formatDateTime(receiptTime(order), lang),
    text['settings.network'],
    `${text['settings.merchant']}: ${shortAddress(order.merchant)}`,
  ];
}

const WIDTH = 720;
const MIN_HEIGHT = 1080;
const MARGIN = 48;
// The app's own fonts (embedded and precached, see style.css), with system fallbacks.
const FONTS = {
  title: '700 32px "Schibsted Grotesk", system-ui, sans-serif',
  text: '24px "Schibsted Grotesk", system-ui, sans-serif',
  hash: '20px "Martian Mono", ui-monospace, Menlo, Consolas, monospace',
} as const;
const HASH = /^[0-9a-f]{64}$/;

// Breaks `text` into lines no wider than `width`; a word longer than a line (a hash) is broken
// between characters.
function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    const candidate = line === '' ? word : `${line} ${word}`;
    if (ctx.measureText(candidate).width <= width) {
      line = candidate;
      continue;
    }
    if (line !== '') lines.push(line);
    line = word;
    while (ctx.measureText(line).width > width) {
      let n = line.length - 1;
      while (n > 1 && ctx.measureText(line.slice(0, n)).width > width) n -= 1;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  lines.push(line);
  return lines;
}

// The receipt lines drawn on a 720 x 1080 canvas (taller when an order has many payments), as the
// file tezgah-<order id>.png. Drawn when the receipt opens, so a tap on Share still counts as the
// user's gesture when the share sheet opens.
export async function receiptPng(order: Order, lang: Lang): Promise<File> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = MIN_HEIGHT;
  const ctx = canvas.getContext('2d')!;
  // A canvas draws only fonts that are already loaded; without them it falls back to the system font.
  await Promise.all(Object.values(FONTS).map((font) => document.fonts.load(font))).catch(() => undefined);
  const rows: { font: string; size: number; text: string }[] = [];
  receiptLines(order, lang).forEach((line, i) => {
    const font = i === 0 ? FONTS.title : HASH.test(line) ? FONTS.hash : FONTS.text;
    ctx.font = font;
    const size = Number(/(\d+)px/.exec(font)![1]);
    for (const text of wrap(ctx, line, WIDTH - 2 * MARGIN)) rows.push({ font, size, text });
  });
  const height = rows.reduce((sum, row) => sum + row.size * 1.5, 2 * MARGIN);
  canvas.height = Math.max(MIN_HEIGHT, Math.ceil(height)); // resizing clears the canvas and its state
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#0e1116'; // ink
  ctx.textBaseline = 'top';
  let y = MARGIN;
  for (const row of rows) {
    ctx.font = row.font;
    ctx.fillText(row.text, MARGIN, y);
    y += row.size * 1.5;
  }
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (blob === null) throw new Error('the receipt image could not be drawn');
  return new File([blob], `tezgah-${order.id}.png`, { type: 'image/png' });
}

// Whether the device can share the PNG itself; when it cannot, Save is the receipt's main action.
export function canShareFiles(): boolean {
  const probe = new File([], 'tezgah.png', { type: 'image/png' });
  return navigator.canShare?.({ files: [probe] }) ?? false;
}

// Saves the PNG through a download link.
export function saveReceipt(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Shares the PNG with the text where the device shares files, else the text alone; where it cannot
// share at all (or sharing fails), saves the PNG and copies the text. Closing the share sheet is
// the shopkeeper's choice, not an error.
export async function shareReceipt(file: File, lines: readonly string[]): Promise<void> {
  const title = lines[0] ?? '';
  const text = lines.join('\n');
  try {
    if (navigator.canShare?.({ files: [file] })) return await navigator.share({ files: [file], title, text });
    if ('share' in navigator) return await navigator.share({ title, text });
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return;
  }
  saveReceipt(file);
  // navigator.clipboard is missing outside a secure context (plain http on a LAN address).
  await navigator.clipboard?.writeText(text).catch(() => undefined);
}
