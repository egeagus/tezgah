import { TezgahError } from './errors.js';

// Digits, then at most 7 decimals. No sign, no exponent, no spaces, no commas.
const AMOUNT_PATTERN = /^(\d+)(?:\.(\d{1,7}))?$/;
const STROOPS_PER_UNIT = 10_000_000n;
const INT64_MAX = 9223372036854775807n;

// "12.5" -> 125000000n. Every total, comparison and state decision works on these bigints.
export function parseAmount(text: string): bigint {
  const match = AMOUNT_PATTERN.exec(text);
  if (match === null) {
    throw new TezgahError('INVALID_AMOUNT', `"${text}" is not a Stellar amount (digits, at most 7 decimals)`);
  }
  const [, whole = '', fraction = ''] = match;
  const stroops = BigInt(whole) * STROOPS_PER_UNIT + BigInt(fraction.padEnd(7, '0'));
  if (stroops > INT64_MAX) {
    throw new TezgahError('INVALID_AMOUNT', `"${text}" is above the largest Stellar amount`);
  }
  return stroops;
}

// 125000000n -> "12.5"; 1n -> "0.0000001"; 0n -> "0". The canonical form SEP-7 requests carry.
export function formatAmount(stroops: bigint): string {
  if (stroops < 0n) {
    throw new TezgahError('INVALID_AMOUNT', `${stroops} is negative`);
  }
  const whole = stroops / STROOPS_PER_UNIT;
  const fraction = (stroops % STROOPS_PER_UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  return fraction === '' ? whole.toString() : `${whole}.${fraction}`;
}
