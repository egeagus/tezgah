import { Account, MuxedAccount, StrKey } from '@stellar/stellar-sdk';
import { TezgahError } from './errors.js';

// How an order is identified on chain. There is no third method and no detection.
export type IdentificationMode = 'muxed' | 'memo';

// Generated ids have 8 digits so a customer can type one as a memo by hand.
export const ORDER_ID_MIN = 10_000_000n;
export const ORDER_ID_MAX = 99_999_999n;

const UINT64_MAX = (1n << 64n) - 1n;
const ORDER_ID_SPAN = 90_000_000;
// Draws at or above this are rejected so every id in the span is equally likely.
const ACCEPT_BELOW = Math.floor(2 ** 32 / ORDER_ID_SPAN) * ORDER_ID_SPAN;

// Uniform in [ORDER_ID_MIN, ORDER_ID_MAX]. No counter, no storage.
export function randomOrderId(): bigint {
  const draw = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(draw);
    const r = draw[0]!;
    if (r < ACCEPT_BELOW) {
      return ORDER_ID_MIN + BigInt(r % ORDER_ID_SPAN);
    }
  }
}

// True for a G… public key. Used by the POS settings screen.
export function isValidMerchant(address: string): boolean {
  return StrKey.isValidEd25519PublicKey(address);
}

function checkTarget(merchant: string, orderId: bigint): void {
  if (!isValidMerchant(merchant)) {
    throw new TezgahError('INVALID_ADDRESS', `"${merchant}" is not a G… public key`);
  }
  if (orderId < 0n || orderId > UINT64_MAX) {
    throw new TezgahError('INVALID_ORDER_ID', `${orderId} is outside uint64`);
  }
}

// The merchant's G-address with the order id as its muxed id (SEP-23), as an M… address.
export function muxedAddress(merchant: string, orderId: bigint): string {
  checkTarget(merchant, orderId);
  return new MuxedAccount(new Account(merchant, '0'), orderId.toString()).accountId();
}

export interface PaymentTarget {
  destination: string;
  memo?: string; // the decimal order id
}

export function paymentTarget(merchant: string, orderId: bigint, mode: IdentificationMode): PaymentTarget {
  if (mode === 'muxed') {
    return { destination: muxedAddress(merchant, orderId) };
  }
  checkTarget(merchant, orderId);
  return { destination: merchant, memo: orderId.toString() };
}
