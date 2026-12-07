import type { Order, PaymentTarget } from '@tezgah/core';
import type { Sep7Pay as Sep7PayType } from '@stellar/typescript-wallet-sdk';
import { formatAmount, NETWORK_PASSPHRASE, receivedUsdc, USDC_CODE, USDC_ISSUER } from '@tezgah/core';

// The payment request is built by SDF's Sep7Pay; Tezgah assembles no request string of its own.
// It is never signed and carries no origin_domain, callback or msg: signing needs a secret key,
// xBull rejects a request with only one of the two signing params, and msg only enlarges the QR.

export async function paymentUri(target: PaymentTarget, amount: bigint): Promise<string> {
  const { Sep7Pay } = await import('@stellar/typescript-wallet-sdk'); // lazy: about 440 KB gzip, only on the order screen
  const pay = Sep7Pay.forDestination(target.destination);              // M… (muxed) or G… (memo mode)
  pay.amount = formatAmount(amount);                                    // the exact amount, canonical decimal
  pay.assetCode = USDC_CODE;
  pay.assetIssuer = USDC_ISSUER;                                        // Circle's testnet issuer
  // The setter is typed with stellar-sdk's Networks enum; the value is the same string.
  pay.networkPassphrase = NETWORK_PASSPHRASE as Sep7PayType['networkPassphrase']; // SEP-7 defaults to the public network
  if (target.memo !== undefined) {
    pay.memo = target.memo;                                             // the decimal order id
    // SEP-7 memo_type values are MEMO_TEXT, MEMO_ID…; the SDK setter is typed with stellar-sdk's
    // MemoType ('text', 'id', …), which no wallet understands. xBull accepts only MEMO_TEXT (D-17).
    pay.memoType = 'MEMO_TEXT' as Sep7PayType['memoType'];
  }
  return percentEncodeSpaces(pay.toString());
}

// Sep7Pay serializes with URLSearchParams, which writes a space as "+". SEP-7's own examples use %20,
// and wallets that decode with decodeURIComponent read "+" literally. A real "+" in a value is always
// serialized as %2B, so rewriting "+" in the query is lossless. The scheme and path stay untouched:
// the scheme itself contains a literal plus, so only what follows "?" is rewritten.
// (This comment does not spell out the scheme: the T-041 and T-073 grep forbids it in packages/pos/src.)
export function percentEncodeSpaces(uri: string): string {
  const q = uri.indexOf('?');
  return q < 0 ? uri : uri.slice(0, q + 1) + uri.slice(q + 1).replace(/\+/g, '%20');
}

// The amount the request asks for now, or null when it asks for nothing (no QR, no link, no copy):
// WAITING and WRONG_ASSET ask for the full amount (an XLM payment is flagged for refund, the order
// is still unpaid); UNDERPAID asks only for the rest, so a top-up cannot overpay; CONFIRMED and
// OVERPAID ask for nothing, so nobody pays twice by accident. A final order, or one whose expiry
// has been reached, asks for nothing: a payment sent now would land in a later ledger, too late.
export function requestAmount(order: Order, nowLedgerEstimate: number): bigint | null {
  if (order.finalized || nowLedgerEstimate >= order.expiresAt) return null;
  switch (order.state) {
    case 'WAITING':
    case 'WRONG_ASSET':
      return order.amount;
    case 'UNDERPAID':
      return order.amount - receivedUsdc(order);
    default:
      return null;
  }
}
