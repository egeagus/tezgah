import { MuxedAccount } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import { TezgahError } from '../src/errors.js';
import { ORDER_ID_MAX, ORDER_ID_MIN, isValidMerchant, muxedAddress, paymentTarget, randomOrderId } from '../src/ids.js';

// The R1 research merchant and its muxed address for order 1042, both public testnet data.
const MERCHANT = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX';
const MUXED_1042 = 'MDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSAAAAAAAAAAECI3HK';
const UINT64_MAX = (1n << 64n) - 1n;

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof TezgahError) return error.code;
    throw error;
  }
  return undefined;
}

describe('ids', () => {
  it('random order ids are 8-digit and within uint64', () => {
    for (let i = 0; i < 10_000; i++) {
      const id = randomOrderId();
      expect(typeof id).toBe('bigint');
      expect(id >= ORDER_ID_MIN && id <= ORDER_ID_MAX, id.toString()).toBe(true);
      expect(id.toString()).toHaveLength(8);
    }
  });

  it('muxed address round-trips to merchant and id', () => {
    expect(muxedAddress(MERCHANT, 1042n)).toBe(MUXED_1042);
    for (const id of [1042n, ORDER_ID_MIN, ORDER_ID_MAX, 0n, UINT64_MAX]) {
      const muxed = MuxedAccount.fromAddress(muxedAddress(MERCHANT, id), '0');
      expect(muxed.baseAccount().accountId()).toBe(MERCHANT);
      expect(muxed.id()).toBe(id.toString());
    }
  });

  it('payment target is M in muxed mode and G plus decimal memo in memo mode', () => {
    expect(paymentTarget(MERCHANT, 1042n, 'muxed')).toStrictEqual({ destination: MUXED_1042 });
    expect(paymentTarget(MERCHANT, 1042n, 'memo')).toStrictEqual({ destination: MERCHANT, memo: '1042' });
  });

  it('rejects a non-G merchant and an id outside uint64', () => {
    expect(isValidMerchant(MERCHANT)).toBe(true);
    const badMerchants = [
      MUXED_1042,
      MERCHANT.toLowerCase(),
      MERCHANT.slice(0, -1),
      MERCHANT.slice(0, -1) + 'A', // checksum no longer matches
      '',
    ];
    for (const merchant of badMerchants) {
      expect(isValidMerchant(merchant), merchant).toBe(false);
      expect(errorCode(() => muxedAddress(merchant, 1042n)), merchant).toBe('INVALID_ADDRESS');
      expect(errorCode(() => paymentTarget(merchant, 1042n, 'memo')), merchant).toBe('INVALID_ADDRESS');
    }
    for (const id of [1n << 64n, -1n]) {
      expect(errorCode(() => muxedAddress(MERCHANT, id)), id.toString()).toBe('INVALID_ORDER_ID');
      expect(errorCode(() => paymentTarget(MERCHANT, id, 'muxed')), id.toString()).toBe('INVALID_ORDER_ID');
      expect(errorCode(() => paymentTarget(MERCHANT, id, 'memo')), id.toString()).toBe('INVALID_ORDER_ID');
    }
  });
});
