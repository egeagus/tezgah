import { evaluateState, USDC_ASSET } from '@tezgah/core';
import type { Order, Payment } from '@tezgah/core';
import { describe, expect, it } from 'vitest';
import { formatDateTime } from '../src/format.js';
import { receiptLines } from '../src/receipt.js';

// A public testnet merchant from evidence/accounts.json.
const MERCHANT = 'GCLELC2CXAULABTXBTKYII7EEJFPFSXCSUT7X2AVK4H4QY3YJQOZJIMJ';
const ORDER_ID = 48_213_907n;
const EXPIRES_AT = 1_800_000_900;

function order(amount: bigint, payments: Payment[], finalized = false): Order {
  const o: Order = {
    id: ORDER_ID,
    merchant: MERCHANT,
    amount,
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

function payment(n: number, asset: string, amount: bigint, ledgerCloseTime: number): Payment {
  return {
    id: String(n),
    txHash: n.toString(16).padStart(64, 'a'),
    ledgerCloseTime,
    from: MERCHANT,
    kind: 'payment',
    asset,
    amount,
    matchedBy: 'muxed',
  };
}

describe('receipt', () => {
  it('receipt text has order, amount, state and every transaction hash', () => {
    const part = payment(1, USDC_ASSET, 150_000_000n, EXPIRES_AT - 300); // 15.00
    const rest = payment(2, USDC_ASSET, 50_000_000n, EXPIRES_AT - 120); // 5.00
    const paid = order(200_000_000n, [part, rest]); // 20.00
    expect(paid.state).toBe('CONFIRMED');

    const tr = receiptLines(paid, 'tr');
    expect(tr[0]).toBe('Tezgah · Ödeme fişi');
    expect(tr).toContain('Sipariş no: 48213907');
    expect(tr).toContain('20,00 USDC');
    expect(tr).toContain('Alınan: 20,00 USDC');
    expect(tr).toContain('ONAYLANDI (CONFIRMED)');
    expect(tr).toContain(part.txHash);
    expect(tr).toContain(rest.txHash);
    expect(tr).toContain(`15,00 USDC · ${formatDateTime(part.ledgerCloseTime, 'tr')}`);
    // Dated with the last payment's ledger time; the network and the shortened merchant close it.
    expect(tr).toContain(formatDateTime(rest.ledgerCloseTime, 'tr'));
    expect(tr).toContain('Ağ: Stellar testnet');
    expect(tr).toContain('Satıcı hesabı (G…): GCLE…JIMJ');

    const en = receiptLines(paid, 'en');
    expect(en[0]).toBe('Tezgah · Payment receipt');
    expect(en).toContain('Order no: 48213907');
    expect(en).toContain('20.00 USDC');
    expect(en).toContain('Received: 20.00 USDC');
    expect(en).toContain('CONFIRMED');
    expect(en).toContain(part.txHash);
    expect(en).toContain(rest.txHash);

    // An expired order with no payment has a receipt too, dated with its creation.
    const expired = receiptLines(order(10_000_000n, [], true), 'en');
    expect(expired).toContain('EXPIRED');
    expect(expired).toContain('Received: 0.00 USDC');
    expect(expired).toContain(formatDateTime(EXPIRES_AT - 900, 'en'));
  });

  it('receipt marks refund-flagged and late payments', () => {
    const xlm = payment(1, 'XLM', 30_000_000n, EXPIRES_AT - 300);
    const late = payment(2, USDC_ASSET, 10_000_000n, EXPIRES_AT + 30);
    const flagged = order(10_000_000n, [xlm, late], true);
    expect(flagged.state).toBe('WRONG_ASSET');

    const tr = receiptLines(flagged, 'tr');
    expect(tr).toContain(`3,00 XLM · ${formatDateTime(xlm.ledgerCloseTime, 'tr')} · İade gerekli`);
    expect(tr).toContain(`1,00 USDC · ${formatDateTime(late.ledgerCloseTime, 'tr')} · Süre dolduktan sonra geldi`);
    expect(tr).toContain(xlm.txHash);
    expect(tr).toContain(late.txHash);
    // Neither is counted.
    expect(tr).toContain('Alınan: 0,00 USDC');
    expect(tr).toContain('YANLIŞ VARLIK (WRONG_ASSET)');

    const en = receiptLines(flagged, 'en');
    expect(en).toContain(`3.00 XLM · ${formatDateTime(xlm.ledgerCloseTime, 'en')} · Refund needed`);
    expect(en).toContain(`1.00 USDC · ${formatDateTime(late.ledgerCloseTime, 'en')} · Arrived after expiry`);
    expect(en).toContain('WRONG ASSET (WRONG_ASSET)');
  });
});
