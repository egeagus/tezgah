// The strong form of the no-custody guard (plan 6.4): one real counter payment and one real
// subscription charge on testnet, each read back from Horizon to prove that Tezgah never holds the
// money and never signs for anyone. scripts/no-custody.sh runs this file and then confirms every
// receipt it wrote on Horizon on its own.
//
//   pnpm run build
//   set -a && source "$TEZGAH_SECRETS_DIR/local-ci.env" && set +a
//   bash scripts/no-custody.sh packages tests
//
// Inputs, all from the environment (CI maps them from its secrets and variables, plan 6.7):
// TEZGAH_TEST_CUSTOMER_SECRET, TEZGAH_TEST_SUBSCRIBER_SECRET, TEZGAH_TEST_FEE_SECRET,
// TEZGAH_TEST_MERCHANT (G) and TEZGAH_TEST_CONTRACT (C). No merchant secret exists anywhere here.
//
// Signing with Keypair.fromSecret is allowed in this file: tests/ is outside packages/, and the
// published-artifact guard proves it is never published. Receipts go to $NO_CUSTODY_RECEIPTS, a file
// the guard owns, because vitest may silence the console output of passing tests.

import { appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair, MuxedAccount, Operation, xdr } from '@stellar/stellar-sdk';
import { parseSep7Uri, Sep7Pay } from '@stellar/typescript-wallet-sdk';
import { createOrder, muxedAddress, OrderWatcher, paymentTarget } from '@tezgah/core';
import { Client } from '@tezgah/subscription';
import { describe, expect, it } from 'vitest';
import { paymentUri } from '../packages/pos/src/request.ts';
import {
  buyUsdc,
  EXPLORER,
  format7,
  horizonOperations,
  horizonTx,
  keypairFromEnv,
  latestLedger,
  loadAccount,
  NETWORK_PASSPHRASE,
  RPC_URL,
  sacApprove,
  sacBalance,
  submitClassic,
  USDC,
  USDC_ISSUER,
  USDC_SAC,
  usdcBalance,
} from './lib/testnet.ts';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  return value;
}

const MERCHANT = env('TEZGAH_TEST_MERCHANT');
const CONTRACT = env('TEZGAH_TEST_CONTRACT');
const customer = keypairFromEnv('TEZGAH_TEST_CUSTOMER_SECRET');
const subscriber = keypairFromEnv('TEZGAH_TEST_SUBSCRIBER_SECRET');
const fee = keypairFromEnv('TEZGAH_TEST_FEE_SECRET');

const RECEIPTS = process.env.NO_CUSTODY_RECEIPTS || join(tmpdir(), 'no-custody-receipts.txt');
const USDC_UNIT = 10_000_000n;
const ONE_DAY_OF_LEDGERS = 17_280;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function log(line: string): void {
  console.log(`no-custody: ${line}`);
}

function receipt(kind: 'payment' | 'charge', hash: string): void {
  const line = `no-custody: RECEIPT kind=${kind} tx=${hash}`;
  appendFileSync(RECEIPTS, `${line}\n`);
  console.log(`${line} ${EXPLORER}/tx/${hash}`);
}

// Keeps a test account able to pay: below max(needed, 5 USDC) it buys back up to 20 USDC from the
// testnet XLM/USDC AMM with its own XLM (plan 8).
async function ensureUsdc(signer: Keypair, needed: bigint): Promise<void> {
  const floor = needed > 5n * USDC_UNIT ? needed : 5n * USDC_UNIT;
  const balance = await usdcBalance(signer.publicKey());
  if (balance >= floor) return;
  const { hash } = await buyUsdc(signer, 20n * USDC_UNIT - balance);
  log(`topped up ${signer.publicKey()} from the AMM: ${hash}`);
}

// The envelope's one signature is the given account's signature over the transaction hash.
function signedOnlyBy(tx: { hash: string; signatures: string[] }, account: string): boolean {
  if (tx.signatures.length !== 1) return false;
  return Keypair.fromPublicKey(account).verify(Buffer.from(tx.hash, 'hex'), Buffer.from(tx.signatures[0]!, 'base64'));
}

describe('no-custody', () => {
  it("a counter payment reaches only the configured merchant and carries only the customer's signature", async () => {
    // 1. A real order from @tezgah/core, paid in the muxed form on every run (D-75).
    const order = await createOrder({ merchant: MERCHANT, amount: '0.1' });
    const target = paymentTarget(MERCHANT, order.id, 'muxed');
    const M = muxedAddress(MERCHANT, order.id);
    log(`order ${order.id}: 0.1 USDC to ${M}`);

    // 2. Exactly the request the counter shows, parsed back.
    const uri = await paymentUri(target, order.amount);
    const request = parseSep7Uri(uri);
    expect(request).toBeInstanceOf(Sep7Pay);
    const pay = request as Sep7Pay;
    expect(pay.destination).toBe(M);
    expect(pay.amount).toBe('0.1');
    expect(pay.assetIssuer).toBe(USDC_ISSUER);
    log(`the payment request pays ${pay.amount} USDC (issuer ${pay.assetIssuer}) to ${pay.destination}`);

    // The watcher's first poll fixes its cursor before the payment exists, so the payment is read.
    const watcher = new OrderWatcher({ merchant: MERCHANT, onOrderChange: () => {} });
    watcher.track(order);
    await watcher.pollNow();

    // 3. One payment operation, signed by the customer alone, to the destination in the request.
    await ensureUsdc(customer, USDC_UNIT);
    const { hash } = await submitClassic(customer, [
      Operation.payment({ destination: pay.destination!, asset: USDC, amount: pay.amount! }),
    ]);
    log(`payment ${hash} ${EXPLORER}/tx/${hash}`);

    // 4. @tezgah/core judges it: CONFIRMED, matched by the muxed id.
    const deadline = Date.now() + 60_000;
    while (order.state !== 'CONFIRMED') {
      if (Date.now() > deadline) throw new Error(`order ${order.id}: still ${order.state} 60 s after ${hash}`);
      await sleep(2_000);
      await watcher.pollNow();
    }
    watcher.stop();
    expect(order.payments).toHaveLength(1);
    expect(order.payments[0]).toMatchObject({ txHash: hash, matchedBy: 'muxed', amount: 1_000_000n });
    log(`@tezgah/core: order ${order.id} is CONFIRMED by ${hash}, matched by muxed id`);

    // 5. The transaction: successful, one signature, and that signature is the customer's.
    const tx = await horizonTx(hash);
    expect(tx.successful).toBe(true);
    expect(tx.signatures).toHaveLength(1);
    expect(tx.source_account).toBe(customer.publicKey());
    expect(signedOnlyBy(tx, customer.publicKey())).toBe(true);
    log(`${hash}: successful, 1 signature, source ${tx.source_account}, signature verifies with the customer key`);

    // 6. Its only operation pays the configured merchant, in the muxed form.
    const ops = await horizonOperations(hash);
    expect(ops).toHaveLength(1);
    const op = ops[0] as unknown as Record<string, string>;
    expect(op.type).toBe('payment');
    expect(op.to).toBe(MERCHANT);
    expect(op.to_muxed).toBe(M);
    expect(MuxedAccount.fromAddress(op.to_muxed!, '0').baseAccount().accountId()).toBe(MERCHANT);
    expect(op.to_muxed_id).toMatch(/^\d+$/);
    expect(op.to_muxed_id).toBe(order.id.toString());
    expect(op.asset_code).toBe('USDC');
    expect(op.asset_issuer).toBe(USDC_ISSUER);
    expect(op.amount).toBe('0.1000000');
    expect(customer.publicKey()).not.toBe(MERCHANT);
    log(`${hash}: 1 operation, payment of 0.1000000 USDC to ${op.to} (muxed ${op.to_muxed}, id ${op.to_muxed_id})`);

    // 7. The receipt the guard confirms on Horizon.
    receipt('payment', hash);
  });

  it('a subscription charge moves exactly the plan amount from subscriber to merchant, leaves the contract balance unchanged, and is signed by a fee-only account', async () => {
    // 1. The published bindings; the plan the contract was created with.
    const client = new Client({ contractId: CONTRACT, networkPassphrase: NETWORK_PASSPHRASE, rpcUrl: RPC_URL });
    const plan = (await client.plan()).result;
    expect(plan.merchant).toBe(MERCHANT);
    expect(plan.token).toBe(USDC_SAC);
    const A = plan.amount;
    log(`contract ${CONTRACT}: plan pays ${A} stroops of USDC per period to ${plan.merchant}`);

    // 2. The fee account is fee-only: neither party, and no USDC trustline, so it can neither hold
    // nor receive the plan's asset.
    expect(fee.publicKey()).not.toBe(MERCHANT);
    expect(fee.publicKey()).not.toBe(subscriber.publicKey());
    const feeAccount = await loadAccount(fee.publicKey());
    expect(feeAccount).not.toBeNull();
    const feeAssets = feeAccount!.balances.map((b) => ('asset_code' in b ? `${b.asset_code}:${b.asset_issuer}` : b.asset_type));
    expect(feeAssets).not.toContain(`USDC:${USDC_ISSUER}`);
    log(`fee account ${fee.publicKey()} holds only ${feeAssets.join(', ')}: no USDC trustline`);

    // 3. The subscriber can pay one period.
    await ensureUsdc(subscriber, A);

    // 4. A fresh subscription, and an allowance for exactly one period.
    const subscribeTx = await client.subscribe(
      { subscriber: subscriber.publicKey() },
      { publicKey: subscriber.publicKey(), signTransaction: subscriber },
    );
    const subscribed = await subscribeTx.signAndSend();
    const id = subscribed.result;
    const fresh = (await client.get({ id })).result.unwrap();
    expect(fresh.subscriber).toBe(subscriber.publicKey());
    expect(fresh.paid_until).toBeNull();
    log(`subscription id ${id} is new (paid_until none), subscribe ${subscribed.sendTransactionResponse?.hash}`);
    const approve = await sacApprove(subscriber, CONTRACT, A, (await latestLedger()) + ONE_DAY_OF_LEDGERS);
    log(`approve ${A} stroops to ${CONTRACT}: ${approve.hash}`);

    // 5. Balances before.
    const S0 = await usdcBalance(subscriber.publicKey());
    const C0 = await sacBalance(CONTRACT);
    log(`before: subscriber ${S0}, contract ${C0} stroops of USDC`);

    // 6. The charge: built and signed by the fee account alone, with no authorization from anyone.
    const chargeTx = await client.charge({ id }, { publicKey: fee.publicKey(), signTransaction: fee });
    expect(chargeTx.simulationData.result.auth).toHaveLength(0);
    expect(chargeTx.result.isOk()).toBe(true);
    const charged = await chargeTx.signAndSend();
    expect(charged.getTransactionResponse?.status).toBe('SUCCESS');
    const hash = charged.sendTransactionResponse!.hash;
    log(`charge ${hash} ${EXPLORER}/tx/${hash} (simulated with 0 auth entries)`);

    // 7. Wait for Horizon to ingest the charge before reading the trustline (R-24, F-12).
    const tx = await horizonTx(hash);
    expect(await usdcBalance(subscriber.publicKey())).toBe(S0 - A);
    expect(await sacBalance(CONTRACT)).toBe(C0);
    log(`after: subscriber down by exactly ${A}, contract balance unchanged at ${C0}`);

    // 8. One signature, the fee account's, and zero authorization entries in the envelope.
    expect(tx.successful).toBe(true);
    expect(tx.signatures).toHaveLength(1);
    expect(tx.source_account).toBe(fee.publicKey());
    expect(signedOnlyBy(tx, fee.publicKey())).toBe(true);
    const envelope = xdr.TransactionEnvelope.fromXdr(tx.envelope_xdr, 'base64');
    if (envelope.type !== 'envelopeTypeTx') throw new Error(`${hash}: unexpected envelope type ${envelope.type}`);
    const envOps = envelope.value.tx.operations;
    expect(envOps).toHaveLength(1);
    const body = envOps[0]!.body;
    if (body.type !== 'invokeHostFunction') throw new Error(`${hash}: the operation is ${body.type}, not invokeHostFunction`);
    expect(body.invokeHostFunctionOp.auth).toHaveLength(0);
    log(`${hash}: successful, 1 signature verifying with the fee key, source ${tx.source_account}, 0 auth entries`);

    // 9. The only balance change is the plan amount from subscriber to merchant; the contract is
    // neither side of any transfer.
    const ops = await horizonOperations(hash);
    expect(ops).toHaveLength(1);
    const op = ops[0] as unknown as {
      type: string;
      asset_balance_changes: { type: string; asset_code: string; asset_issuer: string; from: string; to: string; amount: string }[];
    };
    expect(op.type).toBe('invoke_host_function');
    const changes = op.asset_balance_changes.map(({ type, asset_code, asset_issuer, from, to, amount }) => ({
      type,
      asset_code,
      asset_issuer,
      from,
      to,
      amount,
    }));
    expect(changes).toStrictEqual([
      { type: 'transfer', asset_code: 'USDC', asset_issuer: USDC_ISSUER, from: subscriber.publicKey(), to: MERCHANT, amount: format7(A) },
    ]);
    for (const c of changes) {
      expect(c.from).not.toBe(CONTRACT);
      expect(c.to).not.toBe(CONTRACT);
    }
    log(`${hash}: 1 balance change, transfer ${changes[0]!.amount} USDC ${changes[0]!.from} -> ${changes[0]!.to}`);

    // 10. Active with no failures; then the subscriber cancels, so a stale subscription cannot pull later.
    const after = (await client.get({ id })).result.unwrap();
    expect(after.state.tag).toBe('Active');
    expect(after.failures).toBe(0);
    const cancelTx = await client.cancel({ id }, { publicKey: subscriber.publicKey(), signTransaction: subscriber });
    const canceled = await cancelTx.signAndSend();
    expect(canceled.getTransactionResponse?.status).toBe('SUCCESS');
    log(`subscription ${id}: Active with 0 failures after the charge; canceled by the subscriber ${canceled.sendTransactionResponse?.hash}`);

    // 11. The receipt the guard confirms on Horizon.
    receipt('charge', hash);
  });
});
