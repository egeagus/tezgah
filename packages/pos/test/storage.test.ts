import { DEFAULT_HORIZON_URL } from '@tezgah/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ORDERS, loadCursor, loadOrders, loadSettings, saveCursor, saveOrders, saveSettings } from '../src/storage.js';

// Public testnet merchants from evidence/accounts.json.
const MERCHANT_A = 'GCLELC2CXAULABTXBTKYII7EEJFPFSXCSUT7X2AVK4H4QY3YJQOZJIMJ';
const MERCHANT_B = 'GBQFXMGIQ4VIC62LFFNNG5TFXFEEHRNJL6BNGLQS42TPX5M6SVG6X3YX';

// The part of the Storage interface the app uses, backed by a Map (a page reload keeps the Map).
function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

const throwing: Pick<Storage, 'getItem' | 'setItem'> = {
  getItem: () => {
    throw new DOMException('denied', 'SecurityError');
  },
  setItem: () => {
    throw new DOMException('full', 'QuotaExceededError');
  },
};

describe('storage', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    vi.stubGlobal('navigator', { language: 'tr-TR' });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('the memo switch persists for the device', () => {
    expect(loadSettings().memoMode).toBe(false);
    saveSettings({ ...loadSettings(), memoMode: true });
    expect(loadSettings().memoMode).toBe(true);
    saveSettings({ ...loadSettings(), memoMode: false });
    expect(loadSettings().memoMode).toBe(false);
  });

  it('defaults apply when storage throws', () => {
    vi.stubGlobal('localStorage', throwing);
    const settings = loadSettings();
    expect(settings).toEqual({ merchant: '', horizonUrl: DEFAULT_HORIZON_URL, memoMode: false, lang: 'tr' });
    expect(() => saveSettings({ ...settings, memoMode: true })).not.toThrow();
    expect(() => saveOrders(MERCHANT_A, ['x'])).not.toThrow();
    expect(() => saveCursor(MERCHANT_A, '1')).not.toThrow();
    expect(loadOrders(MERCHANT_A)).toEqual([]);
    expect(loadCursor(MERCHANT_A)).toBeNull();
    // An English device defaults to English.
    vi.stubGlobal('navigator', { language: 'en-US' });
    expect(loadSettings().lang).toBe('en');
  });

  it('orders round-trip and are capped at 50 per merchant', () => {
    expect(MAX_ORDERS).toBe(50);
    const orders = Array.from({ length: 60 }, (_, i) => JSON.stringify({ id: String(10_000_060 - i) }));
    saveOrders(MERCHANT_A, orders);
    const loaded = loadOrders(MERCHANT_A);
    expect(loaded).toHaveLength(50);
    expect(loaded).toEqual(orders.slice(0, 50)); // newest first: the 10 oldest are dropped
    saveOrders(MERCHANT_B, orders.slice(0, 2));
    expect(loadOrders(MERCHANT_B)).toEqual(orders.slice(0, 2));
    expect(loadOrders(MERCHANT_A)).toHaveLength(50);
    expect(localStorage.getItem(`tezgah.orders.${MERCHANT_A}`)).not.toBeNull();
  });

  it('the cursor is stored per merchant', () => {
    expect(loadCursor(MERCHANT_A)).toBeNull();
    saveCursor(MERCHANT_A, '26305991788199935');
    saveCursor(MERCHANT_B, '42');
    expect(loadCursor(MERCHANT_A)).toBe('26305991788199935');
    expect(loadCursor(MERCHANT_B)).toBe('42');
    expect(localStorage.getItem(`tezgah.cursor.${MERCHANT_A}`)).toBe('26305991788199935');
  });
});
