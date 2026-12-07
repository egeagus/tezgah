import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_HORIZON_URL, DEFAULT_TTL_SECONDS, NETWORK_PASSPHRASE } from '../src/constants.js';
import { TezgahError } from '../src/errors.js';
import { ORDER_ID_MAX, ORDER_ID_MIN } from '../src/ids.js';
import { createOrder } from '../src/order.js';

// The R1 research merchant, public testnet data.
const MERCHANT = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX';
const MUXED_1042 = 'MDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSAAAAAAAAAAECI3HK';
const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

// The fields of a real testnet Horizon root (GET https://horizon-testnet.stellar.org/) that core reads.
const LATEST_LEDGER = 6128407;
const LATEST_CLOSED_AT = '2026-12-07T17:48:04Z';
const LATEST_CLOSE_TIME = 1796665684; // LATEST_CLOSED_AT in unix seconds

function rootBody(passphrase = NETWORK_PASSPHRASE): unknown {
  return {
    network_passphrase: passphrase,
    history_latest_ledger: LATEST_LEDGER,
    history_latest_ledger_closed_at: LATEST_CLOSED_AT,
  };
}

function mockFetch(respond: () => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => respond());
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

async function errorCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
  } catch (error) {
    if (error instanceof TezgahError) return error.code;
    throw error;
  }
  return undefined;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('createOrder', () => {
  it('createOrder stamps ledger time and default TTL', async () => {
    mockFetch(() => jsonResponse(rootBody()));
    expect(new Date(LATEST_CLOSE_TIME * 1000).toISOString()).toBe('2026-12-07T17:48:04.000Z');

    const order = await createOrder({ merchant: MERCHANT, amount: '12.5' });
    expect(order.id >= ORDER_ID_MIN && order.id <= ORDER_ID_MAX, order.id.toString()).toBe(true);
    expect(order).toStrictEqual({
      id: order.id,
      merchant: MERCHANT,
      amount: 125_000_000n,
      mode: 'muxed',
      createdLedger: LATEST_LEDGER,
      createdAt: LATEST_CLOSE_TIME,
      expiresAt: LATEST_CLOSE_TIME + 900,
      payments: [],
      state: 'WAITING',
      finalized: false,
    });
    expect(DEFAULT_TTL_SECONDS).toBe(900);

    const custom = await createOrder({ merchant: MERCHANT, amount: '1', mode: 'memo', ttlSeconds: 60, id: 1042n });
    expect(custom.id).toBe(1042n);
    expect(custom.mode).toBe('memo');
    expect(custom.expiresAt - custom.createdAt).toBe(60);
  });

  it('createOrder uses the default Horizon and a custom one', async () => {
    const fetchMock = mockFetch(() => jsonResponse(rootBody()));
    await createOrder({ merchant: MERCHANT, amount: '1' });
    await createOrder({ merchant: MERCHANT, amount: '1', horizonUrl: 'http://localhost:8000' });
    await createOrder({ merchant: MERCHANT, amount: '1', horizonUrl: 'https://horizon.example.org/testnet/' });

    expect(DEFAULT_HORIZON_URL).toBe('https://horizon-testnet.stellar.org');
    expect(fetchMock.mock.calls.map(([url]) => url)).toStrictEqual([
      'https://horizon-testnet.stellar.org/',
      'http://localhost:8000/',
      'https://horizon.example.org/testnet/',
    ]);
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toStrictEqual({ Accept: 'application/json' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('createOrder rejects a mainnet Horizon', async () => {
    mockFetch(() => jsonResponse(rootBody(MAINNET_PASSPHRASE)));
    expect(await errorCode(() => createOrder({ merchant: MERCHANT, amount: '1' }))).toBe('WRONG_NETWORK');
  });

  it('createOrder rejects bad amounts, merchants, ids and URLs', async () => {
    const fetchMock = mockFetch(() => jsonResponse(rootBody()));
    const cases: [Parameters<typeof createOrder>[0], string][] = [
      [{ merchant: MERCHANT, amount: '0' }, 'INVALID_AMOUNT'],
      [{ merchant: MERCHANT, amount: '0.0000000' }, 'INVALID_AMOUNT'],
      [{ merchant: MERCHANT, amount: '-1' }, 'INVALID_AMOUNT'],
      [{ merchant: MERCHANT, amount: '1.23456789' }, 'INVALID_AMOUNT'],
      [{ merchant: MERCHANT, amount: '' }, 'INVALID_AMOUNT'],
      [{ merchant: MUXED_1042, amount: '1' }, 'INVALID_ADDRESS'],
      [{ merchant: MERCHANT.slice(0, -1), amount: '1' }, 'INVALID_ADDRESS'],
      [{ merchant: '', amount: '1' }, 'INVALID_ADDRESS'],
      [{ merchant: MERCHANT, amount: '1', id: 1n << 64n }, 'INVALID_ORDER_ID'],
      [{ merchant: MERCHANT, amount: '1', id: -1n }, 'INVALID_ORDER_ID'],
      [{ merchant: MERCHANT, amount: '1', horizonUrl: 'horizon-testnet.stellar.org' }, 'INVALID_HORIZON_URL'],
      [{ merchant: MERCHANT, amount: '1', horizonUrl: 'ftp://horizon.example.org' }, 'INVALID_HORIZON_URL'],
      [{ merchant: MERCHANT, amount: '1', horizonUrl: '' }, 'INVALID_HORIZON_URL'],
    ];
    for (const [options, code] of cases) {
      expect(await errorCode(() => createOrder(options)), JSON.stringify(options, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))).toBe(code);
    }
    for (const ttlSeconds of [0, -1, 1.5, Number.NaN]) {
      expect(await errorCode(() => createOrder({ merchant: MERCHANT, amount: '1', ttlSeconds })), String(ttlSeconds)).toBe('INVALID_TTL');
    }
    // A request that fails validation never reaches Horizon.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('createOrder reports an unreachable or malformed Horizon as HORIZON_UNAVAILABLE', async () => {
    const responses: (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError('fetch failed')),
      () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
      () => jsonResponse({ status: 503 }, 503),
      () => new Response('<html>not json</html>', { status: 200 }),
      () => jsonResponse({ network_passphrase: NETWORK_PASSPHRASE }),
      () => jsonResponse(null),
    ];
    for (const respond of responses) {
      mockFetch(respond);
      expect(await errorCode(() => createOrder({ merchant: MERCHANT, amount: '1' }))).toBe('HORIZON_UNAVAILABLE');
    }
  });
});
