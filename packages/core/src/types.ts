import type { IdentificationMode } from './ids.js';

export type OrderState = 'WAITING' | 'CONFIRMED' | 'UNDERPAID' | 'OVERPAID' | 'WRONG_ASSET' | 'EXPIRED';

// Exactly these six, in this order.
export const ORDER_STATES: readonly OrderState[] = ['WAITING', 'CONFIRMED', 'UNDERPAID', 'OVERPAID', 'WRONG_ASSET', 'EXPIRED'];

export type PaymentKind = 'payment' | 'path_payment_strict_receive' | 'path_payment_strict_send' | 'contract_transfer';

export interface Payment {
  id: string;               // Horizon operation id (= paging_token); the deduplication key
  txHash: string;           // 64 lowercase hex
  ledgerCloseTime: number;  // unix seconds, from the record's created_at (ledger close time)
  from: string;             // the payer (G…, or C… for a contract transfer)
  kind: PaymentKind;
  asset: string;            // 'XLM' or the 'CODE:ISSUER' the merchant RECEIVED
  amount: bigint;           // stroops the merchant RECEIVED
  sourceAsset?: string;     // path payments only: what the payer sent
  sourceAmount?: bigint;    // path payments only
  matchedBy: 'muxed' | 'memo';
}

export interface Order {
  id: bigint;               // order id (uint64; 8 digits when generated)
  merchant: string;         // G…
  amount: bigint;           // expected stroops (> 0)
  mode: IdentificationMode; // how the request is shown now (matching ignores it)
  createdLedger: number;    // latest ledger at creation
  createdAt: number;        // that ledger's close time (unix s)
  expiresAt: number;        // createdAt + ttl (unix s, ledger time)
  payments: Payment[];      // every payment matched to this order, in ledger order
  state: OrderState;        // cached evaluateState(order)
  finalized: boolean;       // true once a ledger closed after expiresAt has been drained
}
