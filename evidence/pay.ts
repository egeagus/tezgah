// Pays a counter order from its SEP-7 payment request, the way a customer's wallet would (plan 7.1).
//
//   node evidence/pay.ts <scenario> [uri] [--as evidence|local] [--dry-run]
//   node evidence/pay.ts --verify [--as evidence|local]
//
// The request is the URI argument or, without one, the clipboard (pbpaste): in the recorded session
// the POS copies it with "Ödeme isteğini kopyala" and this script pays it. It is parsed with SDF's
// Sep7Pay and must ask for Circle testnet USDC on testnet, paid to the set's merchant (its M… address
// for a muxed order, or its G… address with the order id as a MEMO_TEXT or MEMO_ID memo, copied to
// the transaction as Memo.text or Memo.id). Scenarios, A being the amount the request asks for:
//
//   exact   A in USDC. After UNDERPAID the POS asks only for the rest, so exact on that request
//           completes the order (D-14); there is no separate top-up scenario.
//   under   three quarters of A in USDC, rounded down to the stroop (2.00 -> 1.50)
//   over    A + 0.25 USDC in one payment (1.00 -> 1.25; D-74)
//   xlm     1 XLM instead of USDC (WRONG_ASSET)
//   path    a path payment strict-receive: XLM in, exactly A USDC delivered, path [], send-max 1.5x
//           the /paths/strict-receive quote
//   late    exact, for an order that has already expired
//
// --dry-run prints what would be sent and sends nothing. Every sent transaction is checked on
// Horizon (successful === true) before it is recorded, and the script prints its hash, the order
// state the payment leaves the order in, and the stellar.expert link.
//
// Signer sets (plan section 8, F-34):
//   --as evidence (default)  the evidence customer, TEZGAH_EV_CUSTOMER_SECRET from evidence.env; pays
//                            the evidence merchant; records go to evidence/runs/counter.json with
//                            signer "script"
//   --as local               the local customer, TEZGAH_TEST_CUSTOMER_SECRET from local-ci.env; pays
//                            the CI merchant; records go to $SCRATCH/pay-local.json with signer
//                            "local" and never to evidence/runs/counter.json
//
// The recorded label is the order state after the payment, judged by @tezgah/core (classifyRecord on
// the transaction's Horizon payment records, then evaluateState over every recorded payment to the
// same order). An order's expected amount is the amount of the first recorded request for it, since
// a later request (the POS's remainder request) asks only for what is still missing. A late payment
// never counts and marks the order final.
//
// --verify re-reads every recorded hash from Horizon, checks the ledger, close time, operation type,
// asset and amount, re-judges the label the same way and exits 1 on any difference. Whether a
// payment came before or after its order's expiry is the scenario's claim (exact or late): the expiry
// lives in the POS, not on chain.

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Asset, Memo, MuxedAccount, Operation, StrKey } from '@stellar/stellar-sdk';
import type { Keypair, xdr } from '@stellar/stellar-sdk';
import { parseSep7Uri, Sep7Pay } from '@stellar/typescript-wallet-sdk';
import { classifyRecord, evaluateState, NETWORK_PASSPHRASE, parseAmount, USDC_ASSET } from '@tezgah/core';
import type { HorizonPaymentRecord, OrderState, Payment } from '@tezgah/core';
import {
  EXPLORER,
  HORIZON_URL,
  USDC,
  USDC_ISSUER,
  format7,
  horizon,
  horizonTx,
  keypairFromEnv,
  submitClassic,
} from '../tests/lib/testnet.ts';

const SCENARIOS = ['exact', 'under', 'over', 'xlm', 'path', 'late'] as const;
type Scenario = (typeof SCENARIOS)[number];
type SetName = 'evidence' | 'local';

interface CounterRecord {
  when: string;           // ISO time the script recorded the payment
  scenario: Scenario;
  orderId: string;        // decimal order id (the muxed id or the memo)
  mode: 'muxed' | 'memo';
  expected: string;       // the order's expected USDC amount, 7 decimals
  paid: string;           // what the merchant received, 7 decimals (USDC delivered for a path payment)
  asset: string;          // 'XLM' or 'USDC:<Circle issuer>', as @tezgah/core writes Payment.asset
  hash: string;
  ledger: number;
  closeTime: string;      // the ledger close time, as Horizon's created_at
  signer: 'script' | 'local';
  label: OrderState;      // the order state after this payment
}

const ACCOUNTS_JSON = join(import.meta.dirname, 'accounts.json');
const COUNTER_JSON = join(import.meta.dirname, 'runs/counter.json');
const OVERPAY = 2_500_000n; // 0.25 USDC
const ONE_XLM = 10_000_000n;

function usage(): never {
  console.error('usage: node evidence/pay.ts <exact|under|over|xlm|path|late> [uri] [--as evidence|local] [--dry-run]');
  console.error('       node evidence/pay.ts --verify [--as evidence|local]');
  process.exit(2);
}

// Arguments, in any order.
const positional: string[] = [];
let setName: SetName = 'evidence';
let dryRun = false;
let verifyMode = false;
const argv = process.argv.slice(2);
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]!;
  if (a === '--dry-run') dryRun = true;
  else if (a === '--verify') verifyMode = true;
  else if (a === '--as') {
    const v = argv[++i];
    if (v !== 'evidence' && v !== 'local') usage();
    setName = v;
  } else if (a.startsWith('--')) usage();
  else positional.push(a);
}

const accounts = JSON.parse(readFileSync(ACCOUNTS_JSON, 'utf8')) as Record<string, Record<string, string>>;

function signerSet(name: SetName) {
  if (name === 'evidence') {
    return {
      secretVar: 'TEZGAH_EV_CUSTOMER_SECRET',
      customer: accounts.evidence!.customer!,
      merchant: accounts.evidence!.merchant!,
      log: COUNTER_JSON,
      signer: 'script' as const,
    };
  }
  const scratch = process.env.SCRATCH ?? '';
  if (!scratch) {
    console.error('pay: SCRATCH is not set (source ~/.tezgah/env.sh first); --as local records go to $SCRATCH/pay-local.json');
    process.exit(1);
  }
  return {
    secretVar: 'TEZGAH_TEST_CUSTOMER_SECRET',
    customer: accounts.local!.customer!,
    merchant: accounts.ci!.merchant!,
    log: join(scratch, 'pay-local.json'),
    signer: 'local' as const,
  };
}

const set = signerSet(setName);

function readLog(): CounterRecord[] {
  return existsSync(set.log) ? (JSON.parse(readFileSync(set.log, 'utf8')) as CounterRecord[]) : [];
}

function writeLog(records: CounterRecord[]): void {
  mkdirSync(dirname(set.log), { recursive: true });
  writeFileSync(set.log, JSON.stringify(records, null, 2) + '\n');
}

// The one payment this transaction made to the order, as @tezgah/core classifies it.
async function orderPayment(hash: string, orderId: string): Promise<Payment> {
  const url = `${HORIZON_URL}/transactions/${hash}/payments?join=transactions&limit=200`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  const body = (await res.json()) as { _embedded: { records: HorizonPaymentRecord[] } };
  const matches = body._embedded.records
    .flatMap((r) => classifyRecord(r, set.merchant))
    .filter((m) => m.orderId.toString() === orderId);
  if (matches.length !== 1) {
    throw new Error(`${hash}: ${matches.length} payments to order ${orderId} of ${set.merchant}, expected 1`);
  }
  return matches[0]!.payment;
}

// Replays the records in order: checks each against Horizon and judges the state of its order after
// it. Returns the judged state per record and every difference from Horizon; comparing the judged
// state with the recorded label is the caller's job.
async function replay(records: CounterRecord[]): Promise<{ states: OrderState[]; problems: string[] }> {
  const orders = new Map<string, { expected: string; inWindow: Payment[]; late: boolean }>();
  const states: OrderState[] = [];
  const problems: string[] = [];
  for (const r of records) {
    const where = `${r.scenario} ${r.hash}`;
    const tx = await horizonTx(r.hash);
    if (tx.successful !== true) problems.push(`${where}: not successful on Horizon`);
    if (tx.ledger !== r.ledger) problems.push(`${where}: ledger ${tx.ledger}, recorded ${r.ledger}`);
    if (tx.created_at !== r.closeTime) problems.push(`${where}: closed at ${tx.created_at}, recorded ${r.closeTime}`);

    const p = await orderPayment(r.hash, r.orderId);
    const kind = r.scenario === 'path' ? 'path_payment_strict_receive' : 'payment';
    if (p.kind !== kind) problems.push(`${where}: operation ${p.kind}, expected ${kind}`);
    if (r.scenario === 'path' && p.sourceAsset !== 'XLM') problems.push(`${where}: path payment sent ${p.sourceAsset}, not XLM`);
    const asset = r.scenario === 'xlm' ? 'XLM' : USDC_ASSET;
    if (p.asset !== asset || r.asset !== asset) problems.push(`${where}: asset ${p.asset}, recorded ${r.asset}, expected ${asset}`);
    if (format7(p.amount) !== r.paid) problems.push(`${where}: amount ${format7(p.amount)}, recorded ${r.paid}`);
    if (p.matchedBy !== r.mode) problems.push(`${where}: matched by ${p.matchedBy}, recorded mode ${r.mode}`);

    const order = orders.get(r.orderId) ?? { expected: r.expected, inWindow: [], late: false };
    orders.set(r.orderId, order);
    if (r.expected !== order.expected) problems.push(`${where}: expected ${r.expected}, the order's first request asked ${order.expected}`);
    if (r.scenario === 'late') order.late = true;
    else order.inWindow.push(p);
    const state = evaluateState({
      amount: parseAmount(order.expected),
      expiresAt: Number.MAX_SAFE_INTEGER, // every in-window payment counts; late ones are left out above
      payments: order.inWindow,
      finalized: order.late,
    });
    states.push(state);
  }
  return { states, problems };
}

async function verify(): Promise<void> {
  const records = readLog();
  if (records.length === 0) {
    console.error(`pay: no records in ${set.log}`);
    process.exit(1);
  }
  const { states, problems } = await replay(records);
  records.forEach((r, i) => {
    if (states[i] !== r.label) problems.push(`${r.scenario} ${r.hash}: order ${r.orderId} judges ${states[i]}, recorded ${r.label}`);
  });
  records.forEach((r) => console.log(`pay: ${problems.some((p) => p.includes(r.hash)) ? 'FAIL' : 'ok  '} ${r.scenario.padEnd(5)} order ${r.orderId} ${r.label.padEnd(11)} ${r.hash}`));
  for (const p of problems) console.error(`pay: ${p}`);
  if (problems.length) {
    console.error(`pay: ${set.log}: ${problems.length} difference(s) in ${records.length} record(s)`);
    process.exit(1);
  }
  console.log(`pay: ${set.log}: all ${records.length} record(s) verified`);
}

interface Request {
  destination: string;
  orderId: string;
  mode: 'muxed' | 'memo';
  memo: Memo | undefined;
  amount: bigint;
}

function readRequest(uri: string): Request {
  const parsed = parseSep7Uri(uri);
  if (!(parsed instanceof Sep7Pay)) throw new Error('the request is not a SEP-7 pay request');
  const { destination, amount, assetCode, assetIssuer, memo, memoType } = parsed;
  if (parsed.networkPassphrase !== NETWORK_PASSPHRASE) throw new Error(`the request is for "${parsed.networkPassphrase}", not testnet`);
  if (assetCode !== 'USDC' || assetIssuer !== USDC_ISSUER) throw new Error(`the request asks for ${assetCode}:${assetIssuer}, not Circle testnet USDC`);
  if (!destination || !amount) throw new Error('the request has no destination or no amount');

  let merchant: string;
  let orderId: string;
  let mode: Request['mode'];
  let txMemo: Memo | undefined;
  if (StrKey.isValidMed25519PublicKey(destination)) {
    const muxed = MuxedAccount.fromAddress(destination, '0');
    merchant = muxed.baseAccount().accountId();
    orderId = muxed.id();
    mode = 'muxed';
  } else if (StrKey.isValidEd25519PublicKey(destination) && memo !== undefined) {
    // SEP-7 names memo types MEMO_TEXT, MEMO_ID…; the SDK types the getter with stellar-sdk's MemoType.
    const type = memoType as string | undefined;
    if (type === 'MEMO_TEXT') txMemo = Memo.text(memo);
    else if (type === 'MEMO_ID') txMemo = Memo.id(memo);
    else throw new Error(`memo_type ${type} is neither MEMO_TEXT nor MEMO_ID`);
    merchant = destination;
    orderId = memo;
    mode = 'memo';
  } else {
    throw new Error(`destination ${destination} is neither an M… address nor a G… address with a memo`);
  }
  if (!/^\d+$/.test(orderId)) throw new Error(`order id "${orderId}" is not a decimal number`);
  if (merchant !== set.merchant) {
    throw new Error(`the request pays ${merchant}, not the ${setName} merchant ${set.merchant}`);
  }
  return { destination, orderId, mode, memo: txMemo, amount: parseAmount(amount) };
}

// The operation for the scenario and what the merchant receives with it.
async function operationFor(scenario: Scenario, req: Request): Promise<{ op: xdr.Operation; paid: bigint; asset: string; detail: string }> {
  const usdcPayment = (amount: bigint) => ({
    op: Operation.payment({ destination: req.destination, asset: USDC, amount: format7(amount) }),
    paid: amount,
    asset: USDC_ASSET,
    detail: `payment ${format7(amount)} USDC`,
  });
  switch (scenario) {
    case 'exact':
    case 'late':
      return usdcPayment(req.amount);
    case 'under':
      return usdcPayment((req.amount * 3n) / 4n);
    case 'over':
      return usdcPayment(req.amount + OVERPAY);
    case 'xlm':
      return {
        op: Operation.payment({ destination: req.destination, asset: Asset.native(), amount: format7(ONE_XLM) }),
        paid: ONE_XLM,
        asset: 'XLM',
        detail: `payment ${format7(ONE_XLM)} XLM`,
      };
    case 'path': {
      const quote = await horizon.strictReceivePaths([Asset.native()], USDC, format7(req.amount)).call();
      const direct = quote.records.find((r) => r.source_asset_type === 'native' && r.path.length === 0);
      if (!direct) throw new Error(`no direct XLM->USDC quote for ${format7(req.amount)} USDC (plan R-05)`);
      const sendMax = (parseAmount(direct.source_amount) * 3n + 1n) / 2n;
      return {
        op: Operation.pathPaymentStrictReceive({
          sendAsset: Asset.native(),
          sendMax: format7(sendMax),
          destination: req.destination,
          destAsset: USDC,
          destAmount: format7(req.amount),
          path: [],
        }),
        paid: req.amount,
        asset: USDC_ASSET,
        detail: `path payment strict-receive ${format7(req.amount)} USDC for at most ${format7(sendMax)} XLM (quote ${direct.source_amount} XLM)`,
      };
    }
  }
}

// Submits and returns the hash. On Horizon's 504 submission timeout the transaction may still land,
// so its hash is polled past the 60 s time bound submitClassic sets, after which it never can.
async function submit(signer: Keypair, op: xdr.Operation, memo: Memo | undefined): Promise<string> {
  try {
    return (await submitClassic(signer, [op], memo)).hash;
  } catch (e) {
    const res = (e as { response?: { status?: number; data?: { extras?: { hash?: string } } } }).response;
    const hash = res?.data?.extras?.hash;
    if (res?.status !== 504 || !hash) throw e;
    console.log(`pay: Horizon timed out on submission; waiting for ${hash} to land`);
    for (let i = 0; i < 3; i++) {
      try {
        await horizonTx(hash); // retries a 404 for 30 s
        return hash;
      } catch {
        // still not ingested
      }
    }
    throw new Error(`${hash} did not land within 90 s of a submission timeout; nothing was recorded`);
  }
}

async function pay(scenario: Scenario, uri: string): Promise<void> {
  const req = readRequest(uri);
  const { op, paid, asset, detail } = await operationFor(scenario, req);
  const memoText = req.memo ? ` memo ${req.memo.type} ${req.orderId}` : '';
  console.log(`pay: ${scenario} order ${req.orderId} (${req.mode}) requested ${format7(req.amount)} USDC`);
  console.log(`pay: ${set.customer} -> ${req.destination}${memoText}: ${detail}`);
  if (dryRun) {
    console.log('pay: dry run, nothing sent');
    return;
  }

  const records = readLog();
  const prior = records.filter((r) => r.orderId === req.orderId);
  const expected = prior[0]?.expected ?? format7(req.amount);

  const signer = keypairFromEnv(set.secretVar);
  if (signer.publicKey() !== set.customer) {
    throw new Error(`${set.secretVar} is not the ${setName} customer ${set.customer} of evidence/accounts.json`);
  }
  const hash = await submit(signer, op, req.memo);
  const tx = await horizonTx(hash);
  if (tx.successful !== true) throw new Error(`${hash} is not successful on Horizon`);

  const record: CounterRecord = {
    when: new Date().toISOString(),
    scenario,
    orderId: req.orderId,
    mode: req.mode,
    expected,
    paid: format7(paid),
    asset,
    hash,
    ledger: tx.ledger,
    closeTime: tx.created_at,
    signer: set.signer,
    label: 'WAITING', // replaced by the judged state below
  };
  const { states, problems } = await replay([...prior, record]);
  record.label = states[states.length - 1]!;
  writeLog([...records, record]);
  console.log(`pay: ${record.label} ${hash} (ledger ${tx.ledger}, ${tx.created_at}; ${set.log})`);
  console.log(`pay: ${EXPLORER}/tx/${hash}`);
  // The payment landed and is recorded either way; a difference means Horizon disagrees with what
  // was sent or with an earlier record of this order, and --verify will report it too.
  for (const p of problems) console.error(`pay: ${p}`);
  if (problems.length) process.exit(1);
}

if (verifyMode) {
  if (positional.length || dryRun) usage();
  await verify();
} else {
  const [scenario, uriArg, ...rest] = positional;
  if (!SCENARIOS.includes(scenario as Scenario) || rest.length) usage();
  const uri = uriArg ?? execFileSync('pbpaste', { encoding: 'utf8' }).trim();
  await pay(scenario as Scenario, uri);
}
