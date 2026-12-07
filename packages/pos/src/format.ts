import { formatAmount, parseAmount } from '@tezgah/core';
import type { Lang } from './i18n.js';

// Amounts are dot-decimal strings and bigint stroops everywhere; only what is shown on screen goes
// through the local separators (Turkish 1.234,50, English 1,234.50).

const SEPARATORS: Record<Lang, { group: string; decimal: string }> = {
  tr: { group: '.', decimal: ',' },
  en: { group: ',', decimal: '.' },
};

const MAX_WHOLE_DIGITS = 9;
const MAX_DECIMALS = 2;

function localize(whole: string, fraction: string | undefined, lang: Lang): string {
  const { group, decimal } = SEPARATORS[lang];
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return fraction === undefined ? grouped : `${grouped}${decimal}${fraction}`;
}

// 12345000000n -> "1.234,50" (tr) or "1,234.50" (en): at least 2 decimals, more only when the
// amount has them (a path payment can deliver 0.1234567).
export function formatMoney(stroops: bigint, lang: Lang): string {
  const [whole = '0', fraction = ''] = formatAmount(stroops).split('.');
  return localize(whole, fraction.padEnd(MAX_DECIMALS, '0'), lang);
}

// The keypad text as typed, with the local separators: "12.5" -> "12,5" (tr); "" -> "0".
export function formatTyped(amountText: string, lang: Lang): string {
  if (amountText === '') return '0';
  const [whole = '0', fraction] = amountText.split('.');
  return localize(whole, fraction, lang);
}

// Ledger close time (unix seconds) as a local date and time, e.g. "7 Ara 2026 15:00:00".
export function formatDateTime(unixSeconds: number, lang: Lang): string {
  return new Intl.DateTimeFormat(lang === 'tr' ? 'tr-TR' : 'en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(new Date(unixSeconds * 1000));
}

export type KeypadKey = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9' | 'decimal' | 'back' | 'clear';

// Builds the canonical dot-decimal amount one key at a time. The decimal key is "," in Turkish and
// "." in English on screen; both add a dot here. A key that would break a rule leaves the text as
// it was: at most 2 decimals, at most 9 whole digits, one separator, no leading zeros.
export function keypad(amountText: string, key: KeypadKey): string {
  if (key === 'clear') return '';
  if (key === 'back') return amountText.slice(0, -1);
  const [whole = '', fraction] = amountText.split('.');
  if (key === 'decimal') {
    if (fraction !== undefined) return amountText;
    return whole === '' ? '0.' : `${amountText}.`;
  }
  if (fraction !== undefined) {
    return fraction.length < MAX_DECIMALS ? amountText + key : amountText;
  }
  if (whole === '0') return key === '0' ? amountText : key;
  return whole.length < MAX_WHOLE_DIGITS ? amountText + key : amountText;
}

// The keypad text in stroops: "" -> 0n, "12." -> 120000000n. The Create QR button needs > 0.
export function keypadStroops(amountText: string): bigint {
  const text = amountText.replace(/\.$/, '');
  return text === '' ? 0n : parseAmount(text);
}
