import { DEFAULT_HORIZON_URL } from '@tezgah/core';
import type { Lang } from './i18n.js';

// Per-device persistence in localStorage. Every access is wrapped: without storage (private mode,
// quota, blocked site data) the app keeps working in memory. Nothing secret is stored; the app
// never sees a key.

export interface Settings {
  merchant: string;
  horizonUrl: string;
  memoMode: boolean;
  lang: Lang;
}

const SETTINGS_KEY = 'tezgah.settings';
const ordersKey = (merchant: string) => `tezgah.orders.${merchant}`;
const cursorKey = (merchant: string) => `tezgah.cursor.${merchant}`;

// Orders kept per merchant, newest first; older ones are dropped.
export const MAX_ORDERS = 50;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // No storage: the value lives in memory for this session only.
  }
}

export function defaultSettings(): Settings {
  return {
    merchant: import.meta.env.VITE_TEZGAH_MERCHANT ?? '',
    horizonUrl: DEFAULT_HORIZON_URL,
    memoMode: false,
    lang: navigator.language.toLowerCase().startsWith('tr') ? 'tr' : 'en',
  };
}

export function loadSettings(): Settings {
  const defaults = defaultSettings();
  const text = read(SETTINGS_KEY);
  if (text === null) return defaults;
  let saved: Partial<Record<keyof Settings, unknown>>;
  try {
    saved = JSON.parse(text) as typeof saved;
  } catch {
    return defaults;
  }
  return {
    merchant: typeof saved.merchant === 'string' ? saved.merchant : defaults.merchant,
    horizonUrl: typeof saved.horizonUrl === 'string' ? saved.horizonUrl : defaults.horizonUrl,
    memoMode: typeof saved.memoMode === 'boolean' ? saved.memoMode : defaults.memoMode,
    lang: saved.lang === 'tr' || saved.lang === 'en' ? saved.lang : defaults.lang,
  };
}

export function saveSettings(settings: Settings): void {
  write(SETTINGS_KEY, JSON.stringify(settings));
}

// Orders are stored as the strings core's serializeOrder produces, newest first.
export function loadOrders(merchant: string): string[] {
  const text = read(ordersKey(merchant));
  if (text === null) return [];
  try {
    const list: unknown = JSON.parse(text);
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

export function saveOrders(merchant: string, serializedOrders: readonly string[]): void {
  write(ordersKey(merchant), JSON.stringify(serializedOrders.slice(0, MAX_ORDERS)));
}

export function loadCursor(merchant: string): string | null {
  return read(cursorKey(merchant));
}

export function saveCursor(merchant: string, cursor: string): void {
  write(cursorKey(merchant), cursor);
}
