import { parseAmount } from './amount.js';
import { NETWORK_PASSPHRASE } from './constants.js';
import { TezgahError } from './errors.js';
import type { Payment, PaymentKind } from './types.js';

export interface HorizonAsset {
  asset_type: string;   // 'native', 'credit_alphanum4' or 'credit_alphanum12'
  asset_code?: string;
  asset_issuer?: string;
}

// One entry of an invoke_host_function record's asset_balance_changes.
export interface HorizonBalanceChange extends HorizonAsset {
  type: string;                   // 'transfer', 'mint', 'burn' or 'clawback'
  from?: string;
  to?: string;
  amount: string;
  destination_muxed_id?: string;  // the muxed id of a transfer to an M… address
}

// The subset of a Horizon /payments record (with join=transactions) that classifyRecord reads.
export interface HorizonPaymentRecord extends Partial<HorizonAsset> {
  id: string;
  paging_token: string;
  transaction_successful: boolean;
  type: string;
  created_at: string;             // the ledger close time
  transaction_hash: string;
  from?: string;
  to?: string;                    // always the base G…, also for a payment to an M… address
  to_muxed_id?: string;
  amount?: string;                // what the recipient received, also for path payments
  source_asset_type?: string;
  source_asset_code?: string;
  source_asset_issuer?: string;
  source_amount?: string;
  asset_balance_changes?: HorizonBalanceChange[] | null;
  transaction?: { memo_type?: string; memo?: string };
}

export interface Match {
  orderId: bigint;
  payment: Payment;
}

const UINT64_MAX = (1n << 64n) - 1n;
const DECIMAL_KEY = /^\d{1,20}$/;

// A decimal uint64, parsed with BigInt: Number would lose precision above 2^53.
function orderKey(text: string | undefined): bigint | undefined {
  if (text === undefined || !DECIMAL_KEY.test(text)) return undefined;
  const key = BigInt(text);
  return key <= UINT64_MAX ? key : undefined;
}

// The memo comes from the joined transaction. Only an id memo or an all-digit text memo names an order.
function memoKey(record: HorizonPaymentRecord): bigint | undefined {
  const { memo_type: memoType, memo } = record.transaction ?? {};
  if (memoType === 'id') return orderKey(memo);
  if (memoType === 'text') return orderKey(memo?.trim());
  return undefined;
}

function assetString(type: string | undefined, code: string | undefined, issuer: string | undefined): string {
  return type === 'native' ? 'XLM' : `${code}:${issuer}`;
}

function classicKind(type: string): PaymentKind | undefined {
  return type === 'payment' || type === 'path_payment_strict_receive' || type === 'path_payment_strict_send'
    ? type
    : undefined;
}

// Maps one Horizon record to the order payments it carries for this merchant. Pure.
// Anything that cannot bring the merchant money for an order maps to []: failed transactions,
// outgoing payments, payments without an order key, create_account, account_merge and the rest.
export function classifyRecord(record: HorizonPaymentRecord, merchant: string): Match[] {
  if (record.transaction_successful !== true) return [];
  const ledgerCloseTime = Math.floor(Date.parse(record.created_at) / 1000);

  if (record.type === 'invoke_host_function') {
    // A Soroban transaction cannot carry a memo, so only a muxed destination names an order.
    const matches: Match[] = [];
    for (const change of record.asset_balance_changes ?? []) {
      if (change.type !== 'transfer' || change.to !== merchant) continue;
      const orderId = orderKey(change.destination_muxed_id);
      if (orderId === undefined) continue;
      matches.push({
        orderId,
        payment: {
          id: record.id,
          txHash: record.transaction_hash,
          ledgerCloseTime,
          from: change.from!,
          kind: 'contract_transfer',
          asset: assetString(change.asset_type, change.asset_code, change.asset_issuer),
          amount: parseAmount(change.amount),
          matchedBy: 'muxed',
        },
      });
    }
    return matches;
  }

  const kind = classicKind(record.type);
  if (kind === undefined || record.to !== merchant) return [];
  const muxedId = orderKey(record.to_muxed_id);
  const orderId = muxedId ?? memoKey(record);
  if (orderId === undefined) return [];

  const payment: Payment = {
    id: record.id,
    txHash: record.transaction_hash,
    ledgerCloseTime,
    from: record.from!,
    kind,
    asset: assetString(record.asset_type, record.asset_code, record.asset_issuer),
    amount: parseAmount(record.amount!),
    matchedBy: muxedId === undefined ? 'memo' : 'muxed',
  };
  if (kind !== 'payment') {
    payment.sourceAsset = assetString(record.source_asset_type, record.source_asset_code, record.source_asset_issuer);
    payment.sourceAmount = parseAmount(record.source_amount!);
  }
  return [{ orderId, payment }];
}

// Horizon's paging token for "after ledger L": the largest operation id in L, ((L + 1) << 32) - 1.
export function cursorAfterLedger(ledger: number): string {
  return (((BigInt(ledger) + 1n) << 32n) - 1n).toString();
}

const REQUEST_TIMEOUT_MS = 15_000;

// GET a Horizon URL as JSON. A network error, a timeout, a non-2xx status or a body that is not
// JSON all become HORIZON_UNAVAILABLE. No API key, no account: Horizon answers any origin.
export async function fetchJson(url: string): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    throw new TezgahError('HORIZON_UNAVAILABLE', `${url}: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!response.ok) {
    throw new TezgahError('HORIZON_UNAVAILABLE', `${url}: HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new TezgahError('HORIZON_UNAVAILABLE', `${url}: the response is not JSON`);
  }
}

export interface HorizonRoot {
  networkPassphrase: string;
  latestLedger: number;
  latestLedgerCloseTime: number; // unix seconds
}

// GET {horizonUrl}/: the network check and the latest ledger with its close time.
// Rejects with WRONG_NETWORK unless the endpoint serves testnet.
export async function readRoot(horizonUrl: string): Promise<HorizonRoot> {
  const url = `${horizonUrl.replace(/\/+$/, '')}/`;
  const root = (await fetchJson(url)) as {
    network_passphrase?: unknown;
    history_latest_ledger?: unknown;
    history_latest_ledger_closed_at?: unknown;
  } | null;
  const closedAt = typeof root?.history_latest_ledger_closed_at === 'string'
    ? Date.parse(root.history_latest_ledger_closed_at)
    : NaN;
  if (
    typeof root?.network_passphrase !== 'string' ||
    !Number.isSafeInteger(root.history_latest_ledger) ||
    Number.isNaN(closedAt)
  ) {
    throw new TezgahError('HORIZON_UNAVAILABLE', `${url}: not a Horizon root response`);
  }
  if (root.network_passphrase !== NETWORK_PASSPHRASE) {
    throw new TezgahError('WRONG_NETWORK', `${url} serves "${root.network_passphrase}", not testnet`);
  }
  return {
    networkPassphrase: root.network_passphrase,
    latestLedger: root.history_latest_ledger as number,
    latestLedgerCloseTime: Math.floor(closedAt / 1000),
  };
}
