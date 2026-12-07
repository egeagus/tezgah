import { parseAmount } from './amount.js';
import { DEFAULT_HORIZON_URL, DEFAULT_TTL_SECONDS } from './constants.js';
import { TezgahError } from './errors.js';
import { readRoot } from './horizon.js';
import { isValidMerchant, randomOrderId } from './ids.js';
import type { IdentificationMode } from './ids.js';
import type { Order } from './types.js';

const UINT64_MAX = (1n << 64n) - 1n;

export interface CreateOrderOptions {
  merchant: string;              // G…
  amount: string;                // decimal string, > 0, at most 7 decimals
  mode?: IdentificationMode;     // default 'muxed'
  horizonUrl?: string;           // default DEFAULT_HORIZON_URL
  ttlSeconds?: number;           // default DEFAULT_TTL_SECONDS; a positive integer
  id?: bigint;                   // default randomOrderId(); must be within uint64
}

// Validates the request, reads the Horizon root and stamps the order with the latest ledger and its
// close time. Expiry is ledger time, never the device clock. Without the root there is no safe start
// cursor, so a failed root read (HORIZON_UNAVAILABLE, WRONG_NETWORK) creates no order.
export async function createOrder(options: CreateOrderOptions): Promise<Order> {
  const {
    merchant,
    mode = 'muxed',
    horizonUrl = DEFAULT_HORIZON_URL,
    ttlSeconds = DEFAULT_TTL_SECONDS,
    id = randomOrderId(),
  } = options;

  if (!isValidMerchant(merchant)) {
    throw new TezgahError('INVALID_ADDRESS', `"${merchant}" is not a G… public key`);
  }
  const amount = parseAmount(options.amount);
  if (amount === 0n) {
    throw new TezgahError('INVALID_AMOUNT', 'the amount must be above 0');
  }
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0) {
    throw new TezgahError('INVALID_TTL', `ttlSeconds must be a positive integer, got ${ttlSeconds}`);
  }
  if (id < 0n || id > UINT64_MAX) {
    throw new TezgahError('INVALID_ORDER_ID', `${id} is outside uint64`);
  }
  let protocol: string;
  try {
    protocol = new URL(horizonUrl).protocol;
  } catch {
    protocol = '';
  }
  if (protocol !== 'http:' && protocol !== 'https:') {
    throw new TezgahError('INVALID_HORIZON_URL', `"${horizonUrl}" is not an http(s) URL`);
  }

  const root = await readRoot(horizonUrl);
  return {
    id,
    merchant,
    amount,
    mode,
    createdLedger: root.latestLedger,
    createdAt: root.latestLedgerCloseTime,
    expiresAt: root.latestLedgerCloseTime + ttlSeconds,
    payments: [],
    state: 'WAITING',
    finalized: false,
  };
}
