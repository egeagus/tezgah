import { isValidSep7Uri, parseSep7Uri, Sep7Pay } from '@stellar/typescript-wallet-sdk';
import { evaluateState, muxedAddress, NETWORK_PASSPHRASE, paymentTarget, USDC_ASSET, USDC_ISSUER } from '@tezgah/core';
import type { Order, Payment } from '@tezgah/core';
import { describe, expect, it } from 'vitest';
import { paymentUri, percentEncodeSpaces, requestAmount } from '../src/request.js';

// A public testnet merchant from evidence/accounts.json.
const MERCHANT = 'GCLELC2CXAULABTXBTKYII7EEJFPFSXCSUT7X2AVK4H4QY3YJQOZJIMJ';
const ORDER_ID = 48_213_907n;
const AMOUNT = 125_000_000n; // 12.5 USDC

function pay(uri: string): Sep7Pay {
  const parsed = parseSep7Uri(uri);
  expect(parsed).toBeInstanceOf(Sep7Pay);
  return parsed as Sep7Pay;
}

// The query parameters exactly as written in the URI, not decoded.
function rawParams(uri: string): Map<string, string> {
  const query = uri.slice(uri.indexOf('?') + 1);
  return new Map(query.split('&').map((pair) => pair.split('=') as [string, string]));
}

const EXPIRES_AT = 1_800_000_900;
const BEFORE_EXPIRY = EXPIRES_AT - 60;

function order(payments: Payment[] = [], finalized = false): Order {
  const o: Order = {
    id: ORDER_ID,
    merchant: MERCHANT,
    amount: 2_00_000_000n, // 2 USDC
    mode: 'muxed',
    createdLedger: 1_000,
    createdAt: EXPIRES_AT - 900,
    expiresAt: EXPIRES_AT,
    payments,
    state: 'WAITING',
    finalized,
  };
  o.state = evaluateState(o);
  return o;
}

function payment(n: number, asset: string, amount: bigint): Payment {
  return {
    id: String(n),
    txHash: n.toString(16).padStart(64, '0'),
    ledgerCloseTime: BEFORE_EXPIRY,
    from: MERCHANT,
    kind: 'payment',
    asset,
    amount,
    matchedBy: 'muxed',
  };
}

describe('request', () => {
  it('muxed request fixes destination, amount and the Circle USDC issuer', async () => {
    const uri = await paymentUri(paymentTarget(MERCHANT, ORDER_ID, 'muxed'), AMOUNT);
    const parsed = pay(uri);
    expect(parsed.destination).toBe(muxedAddress(MERCHANT, ORDER_ID));
    expect(parsed.destination).toMatch(/^M/);
    expect(parsed.amount).toBe('12.5');
    expect(parsed.assetCode).toBe('USDC');
    expect(parsed.assetIssuer).toBe(USDC_ISSUER);
    expect(parsed.networkPassphrase).toBe(NETWORK_PASSPHRASE);
    expect(parsed.memo).toBeUndefined();
    expect(parsed.memoType).toBeUndefined();
  });

  it('memo request uses the G address and MEMO_TEXT with the order id', async () => {
    const uri = await paymentUri(paymentTarget(MERCHANT, ORDER_ID, 'memo'), AMOUNT);
    const parsed = pay(uri);
    expect(parsed.destination).toBe(MERCHANT);
    expect(parsed.memo).toBe('48213907');
    expect(parsed.memoType as string).toBe('MEMO_TEXT');
    expect(rawParams(uri).get('memo_type')).toBe('MEMO_TEXT');
    expect(rawParams(uri).get('memo')).toBe('48213907');
    expect(parsed.amount).toBe('12.5');
    expect(parsed.assetIssuer).toBe(USDC_ISSUER);
  });

  it('Sep7Pay accepts a muxed destination', async () => {
    const destination = muxedAddress(MERCHANT, ORDER_ID);
    const uri = await paymentUri({ destination }, AMOUNT);
    expect(isValidSep7Uri(uri)).toEqual({ result: true });
    expect(pay(uri).destination).toBe(destination);
  });

  it('raw Sep7Pay output writes spaces as + and percentEncodeSpaces turns them into %20', () => {
    // The SDK on its own writes "+": the re-encoding cannot be skipped.
    const raw = Sep7Pay.forDestination(MERCHANT);
    raw.networkPassphrase = NETWORK_PASSPHRASE as Sep7Pay['networkPassphrase'];
    const rawUri = raw.toString();
    expect(rawUri).toContain('network_passphrase=Test+SDF+Network+%3B+September+2015');

    const encoded = percentEncodeSpaces(rawUri);
    expect(encoded.slice(encoded.indexOf('?') + 1)).not.toContain('+');
    expect(encoded).toContain('network_passphrase=Test%20SDF%20Network%20%3B%20September%202015');
  });

  it('spaces are %20 and the request still parses', async () => {
    const uri = await paymentUri(paymentTarget(MERCHANT, ORDER_ID, 'muxed'), AMOUNT);
    expect(uri.slice(uri.indexOf('?') + 1)).not.toContain('+');
    expect(pay(uri).networkPassphrase).toBe(NETWORK_PASSPHRASE);
    expect(decodeURIComponent(rawParams(uri).get('network_passphrase')!)).toBe(NETWORK_PASSPHRASE);
  });

  it('the request carries no origin_domain, signature, callback or msg', async () => {
    for (const mode of ['muxed', 'memo'] as const) {
      const uri = await paymentUri(paymentTarget(MERCHANT, ORDER_ID, mode), AMOUNT);
      const names = [...rawParams(uri).keys()];
      for (const name of ['origin_domain', 'signature', 'callback', 'msg']) {
        expect(names).not.toContain(name);
      }
    }
  });

  it('percentEncodeSpaces leaves the scheme and a literal %2B alone', async () => {
    // The scheme and path exactly as Sep7Pay writes them (this package never spells them out).
    const uri = await paymentUri(paymentTarget(MERCHANT, ORDER_ID, 'muxed'), AMOUNT);
    const prefix = uri.slice(0, uri.indexOf('?'));
    expect(prefix).toContain('+');
    expect(percentEncodeSpaces(`${prefix}?memo=a%2Bb+c&x=1`)).toBe(`${prefix}?memo=a%2Bb%20c&x=1`);
    expect(percentEncodeSpaces(prefix)).toBe(prefix);
  });

  it('the QR asks for the remaining amount while UNDERPAID and for nothing once paid or expired', () => {
    const usdc = (n: number, amount: bigint) => payment(n, USDC_ASSET, amount);

    expect(requestAmount(order(), BEFORE_EXPIRY)).toBe(2_00_000_000n); // WAITING
    const underpaid = order([usdc(1, 1_50_000_000n)]);
    expect(underpaid.state).toBe('UNDERPAID');
    expect(requestAmount(underpaid, BEFORE_EXPIRY)).toBe(50_000_000n); // 2.00 - 1.50
    const wrongAsset = order([payment(2, 'XLM', 2_00_000_000n)]);
    expect(wrongAsset.state).toBe('WRONG_ASSET');
    expect(requestAmount(wrongAsset, BEFORE_EXPIRY)).toBe(2_00_000_000n);

    const confirmed = order([usdc(3, 2_00_000_000n)]);
    expect(confirmed.state).toBe('CONFIRMED');
    expect(requestAmount(confirmed, BEFORE_EXPIRY)).toBeNull();
    const overpaid = order([usdc(4, 2_25_000_000n)]);
    expect(overpaid.state).toBe('OVERPAID');
    expect(requestAmount(overpaid, BEFORE_EXPIRY)).toBeNull();

    // Final (EXPIRED, or UNDERPAID frozen at expiry) and past expiry: no request.
    const expired = order([], true);
    expect(expired.state).toBe('EXPIRED');
    expect(requestAmount(expired, BEFORE_EXPIRY)).toBeNull();
    expect(requestAmount(order([usdc(5, 1_50_000_000n)], true), BEFORE_EXPIRY)).toBeNull();
    expect(requestAmount(order(), EXPIRES_AT)).toBeNull();
    expect(requestAmount(order(), EXPIRES_AT + 1)).toBeNull();
  });
});
