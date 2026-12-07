import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { USDC_ASSET } from '../src/constants.js';
import { classifyRecord, cursorAfterLedger } from '../src/horizon.js';
import type { HorizonPaymentRecord } from '../src/horizon.js';

// Public testnet accounts from the R1 and R4 research runs.
const MERCHANT = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX';
const CUSTOMER = 'GD7ID4XIIA4EKPWNO7OFHGTGB36UIVSXMU6A73IYX2FFVYCHQOJS47JW';
const R4_MERCHANT = 'GB3W3YVX2ACPXFQEKJ7PXB53AGDZLJDKCZ3OLWGYIZVPRNJH4NINSYMZ';

// Each fixture is a Horizon response for one transaction, fetched by hash from testnet Horizon:
// /transactions/<hash>/payments?join=transactions, or /transactions/<hash>/operations for the
// SAC transfers. Each holds exactly one record.
function fixture(name: string): HorizonPaymentRecord {
  const page = JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
  const records: HorizonPaymentRecord[] = page._embedded.records;
  expect(records, name).toHaveLength(1);
  return records[0]!;
}

function withMemo(record: HorizonPaymentRecord, memoType: string, memo: string): HorizonPaymentRecord {
  return { ...record, transaction: { ...record.transaction, memo_type: memoType, memo } };
}

describe('classifyRecord', () => {
  it('matches a muxed USDC payment by to_muxed_id', () => {
    expect(classifyRecord(fixture('muxed-usdc-1042'), MERCHANT)).toStrictEqual([
      {
        orderId: 1042n,
        payment: {
          id: '26305802809647105',
          txHash: '28aa02121b8faf91d1af39b105cf4429850da3eb60b92e087ba8d3e8c464816f',
          ledgerCloseTime: 1796647634, // 2026-12-07T12:47:14Z
          from: CUSTOMER,
          kind: 'payment',
          asset: USDC_ASSET,
          amount: 50_000_000n,
          matchedBy: 'muxed',
        },
      },
    ]);
  });

  it('matches memo id and numeric memo text', () => {
    const [byId] = classifyRecord(fixture('memo-id-1043'), MERCHANT);
    expect(byId?.orderId).toBe(1043n);
    expect(byId?.payment).toMatchObject({ matchedBy: 'memo', asset: USDC_ASSET, amount: 35_000_000n });

    const text = fixture('memo-text-1043');
    expect(text.transaction?.memo_type).toBe('text');
    const [byText] = classifyRecord(text, MERCHANT);
    expect(byText?.orderId).toBe(1043n);
    expect(byText?.payment).toMatchObject({ matchedBy: 'memo', asset: USDC_ASSET, amount: 2_500_000n });

    const [r4] = classifyRecord(fixture('r4-memo-id-1044'), R4_MERCHANT);
    expect(r4?.orderId).toBe(1044n);
    expect(r4?.payment).toMatchObject({ matchedBy: 'memo', asset: USDC_ASSET, amount: 12_500_000n });

    // A text memo is trimmed, and the largest uint64 is still a key.
    expect(classifyRecord(withMemo(text, 'text', ' 1043 '), MERCHANT)[0]?.orderId).toBe(1043n);
    const max = ((1n << 64n) - 1n).toString();
    expect(classifyRecord(withMemo(text, 'text', max), MERCHANT)[0]?.orderId).toBe((1n << 64n) - 1n);
    expect(classifyRecord(withMemo(text, 'id', max), MERCHANT)[0]?.orderId).toBe((1n << 64n) - 1n);
  });

  it('ignores a text memo that is not digits or is oversized', () => {
    const text = fixture('memo-text-1043');
    for (const memo of ['abc', 'order 1043', '-1043', '1e3', '1'.repeat(21), (1n << 64n).toString(), '']) {
      expect(classifyRecord(withMemo(text, 'text', memo), MERCHANT), JSON.stringify(memo)).toStrictEqual([]);
    }
    // Hash and return memos never name an order.
    expect(classifyRecord(withMemo(text, 'hash', 'MTA0Mw=='), MERCHANT)).toStrictEqual([]);
  });

  it('prefers the muxed id over a memo', () => {
    const record = withMemo(fixture('muxed-usdc-1042'), 'id', '1043');
    const [match] = classifyRecord(record, MERCHANT);
    expect(match?.orderId).toBe(1042n);
    expect(match?.payment.matchedBy).toBe('muxed');
  });

  it('lists an XLM payment as XLM', () => {
    const [match] = classifyRecord(fixture('xlm-muxed-1044'), MERCHANT);
    expect(match?.orderId).toBe(1044n);
    expect(match?.payment).toMatchObject({ kind: 'payment', asset: 'XLM', amount: 20_000_000n });
  });

  it('counts the destination amount of a strict-receive path payment', () => {
    const [match] = classifyRecord(fixture('strict-receive-1045'), MERCHANT);
    expect(match?.orderId).toBe(1045n);
    expect(match?.payment).toMatchObject({
      kind: 'path_payment_strict_receive',
      asset: USDC_ASSET,
      amount: 12_345_678n,      // 1.2345678 USDC received
      sourceAsset: 'XLM',
      sourceAmount: 5_099_372n, // 0.5099372 XLM sent
      matchedBy: 'muxed',
    });

    // R4: XLM in, exactly 12.5 USDC out.
    const [r4] = classifyRecord(fixture('r4-strict-receive-1042'), R4_MERCHANT);
    expect(r4?.orderId).toBe(1042n);
    expect(r4?.payment).toMatchObject({ asset: USDC_ASSET, amount: 125_000_000n, sourceAsset: 'XLM', sourceAmount: 51_630_824n });
  });

  it('counts the received amount of a strict-send path payment', () => {
    const [match] = classifyRecord(fixture('strict-send-1046'), MERCHANT);
    expect(match?.orderId).toBe(1046n);
    expect(match?.payment).toMatchObject({
      kind: 'path_payment_strict_send',
      asset: USDC_ASSET,
      amount: 72_630_574n,       // 7.2630574 USDC received
      sourceAsset: 'XLM',
      sourceAmount: 30_000_000n, // 3.0000000 XLM sent, not the judged amount
    });
  });

  it('matches a contract transfer to a muxed address', () => {
    expect(classifyRecord(fixture('sac-transfer-muxed-1047'), MERCHANT)).toStrictEqual([
      {
        orderId: 1047n,
        payment: {
          id: '26305867234226177',
          txHash: 'd2c8f8b3dd5ad5708201a8856c273dbb203ba88404f34383f0164b0198adbcc3',
          ledgerCloseTime: 1796647709, // 2026-12-07T12:48:29Z
          from: CUSTOMER,
          kind: 'contract_transfer',
          asset: USDC_ASSET,
          amount: 4_000_000n,
          matchedBy: 'muxed',
        },
      },
    ]);
    // A contract transfer to the plain G has no order key (this is how subscription revenue arrives).
    expect(classifyRecord(fixture('sac-transfer-g'), MERCHANT)).toStrictEqual([]);
  });

  it('drops records of failed transactions', () => {
    const failed = fixture('failed-path-1049');
    expect(failed.transaction_successful).toBe(false);
    expect(classifyRecord(failed, MERCHANT)).toStrictEqual([]);
    // The flag alone is what drops it: the same record marked successful would match order 1049.
    expect(classifyRecord({ ...failed, transaction_successful: true }, MERCHANT)[0]?.orderId).toBe(1049n);
  });

  it('drops outgoing payments and payments to other accounts', () => {
    // The customer's view of the same records: money going out.
    expect(classifyRecord(fixture('muxed-usdc-1042'), CUSTOMER)).toStrictEqual([]);
    expect(classifyRecord(fixture('strict-send-1046'), CUSTOMER)).toStrictEqual([]);
    expect(classifyRecord(fixture('sac-transfer-muxed-1047'), CUSTOMER)).toStrictEqual([]);
    // Another merchant's payments.
    expect(classifyRecord(fixture('muxed-usdc-1042'), R4_MERCHANT)).toStrictEqual([]);
    expect(classifyRecord(fixture('r4-memo-id-1044'), MERCHANT)).toStrictEqual([]);
  });

  it('ignores create_account and account_merge', () => {
    const created = fixture('create-account');
    expect(created.type).toBe('create_account');
    expect(classifyRecord(created, MERCHANT)).toStrictEqual([]);
    // Merged into M(1048) of the merchant, still not an order payment.
    const merged = fixture('account-merge-1048');
    expect(merged.type).toBe('account_merge');
    expect(classifyRecord(merged, MERCHANT)).toStrictEqual([]);
  });

  it('treats USDC from another issuer as another asset', () => {
    const foreign = { ...fixture('muxed-usdc-1042'), asset_issuer: CUSTOMER };
    const [match] = classifyRecord(foreign, MERCHANT);
    expect(match?.orderId).toBe(1042n);
    expect(match?.payment.asset).toBe(`USDC:${CUSTOMER}`);
    expect(match?.payment.asset).not.toBe(USDC_ASSET);
  });

  it('computes the after-ledger cursor with BigInt', () => {
    expect(cursorAfterLedger(6124840)).toBe('26305991788199935');
    // A real paging token sits between the cursors after the previous ledger and after its own.
    const record = fixture('muxed-usdc-1042') as HorizonPaymentRecord & { transaction: { ledger: number } };
    const ledger = record.transaction.ledger;
    expect(ledger).toBe(6124797);
    expect(BigInt(cursorAfterLedger(ledger - 1)) < BigInt(record.paging_token)).toBe(true);
    expect(BigInt(record.paging_token) < BigInt(cursorAfterLedger(ledger))).toBe(true);
  });
});
