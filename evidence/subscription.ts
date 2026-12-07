// Runs the Deliverable 3 failure run of plan 7.2 on testnet, step by step and restartable, and
// re-checks what it recorded (plan 7.1, 7.3).
//
//   node evidence/subscription.ts                      the canonical run on the evidence instance
//   node evidence/subscription.ts --redeploy           after a testnet reset (plan 7.7): redeploy the
//                                                      evidence instance with evidence/deploy.ts, move
//                                                      the old run to evidence/runs/pre-reset-<date>/,
//                                                      then run
//   node evidence/subscription.ts --rehearsal [--fresh]  the same run on a throwaway 60 s instance
//   node evidence/subscription.ts [--rehearsal] --report   print the recorded run
//   node evidence/subscription.ts [--rehearsal] --verify   re-read every hash and re-check the run
//   node evidence/subscription.ts --check-start        only the canonical start checks
//
// The run (plan 7.2, interval I, retry delays D1..D3, grace G):
//   sub1  subscribe, approve 12 periods, charge ok at T, a TooEarly charge landed FAILED (#2), then
//         four charges recorded as PastDue/InsufficientBalance spaced D1, D2, D3 apart, sweep writes
//         Canceled, and a charge after Canceled landed FAILED (#3)
//   sub2  subscribe, approve, charge ok, approve 0, charge recorded as AllowanceUnavailable
//   sub3  subscribe, approve, charge ok, a resting sell offer of its remaining USDC, charge recorded
//         as TransferFailed with token_error 10
//   sub4  subscribe, approve, charge ok, subscriber-signed cancel: BySubscriber, failures 0
// The fee account signs every charge, the sweep and both refusals; subscribers sign their own
// subscribe, approve, cancel and offer.
//
// Steps run in the order of their earliest allowed LEDGER time, which keeps sub1's retries on
// schedule while the other subscriptions' steps fill its waits. Before a step's transaction is sent
// its signed envelope and hash are written to the state file, and every landed step is recorded
// there with { step, hash, ledger, closeTime, status, events, reads }. A restart therefore never
// repeats a recorded step: it skips it, and finishes or resends (same hash) a transaction that was
// in flight. Each charge and the sweep are simulated first; a TooEarly simulation means "wait",
// never "send anyway". The two refusals are the exception (plan 7.3): they reuse the
// SorobanTransactionData of an earlier successful call on the same subscription and skip
// simulation. After every step status(id), is_entitled(id) and get(id) are read by simulation.
//
// Canonical run: the evidence instance of evidence/deployments.json and the evidence accounts sub1-4
// and fee (secrets from evidence.env in the environment). Before anything is sent the start checks
// must pass: sub1 holds exactly 1.0000000 USDC, sub2-sub4 at least 2, sub3 has no open offer, and
// get(1) on the evidence instance is NotFound. They fail once a run has begun, so a second canonical
// run is refused with exit 2. State: evidence/runs/subscription.json (committed).
//
// Rehearsal: deploys a new instance (interval 60, delays [60, 120, 240], grace 60, merchant = the CI
// merchant, so the evidence merchant's history stays clean) with the evidence fee account, and its
// own throwaway subscribers rh-sub1..4 (keys in $TEZGAH_SECRETS_DIR/rehearsal.env, mode 600; public
// keys in $SCRATCH/rehearsal/accounts.json), so the canonical accounts are never touched. rh-sub3's
// offer is closed at the end. State: $SCRATCH/rehearsal/run.json (not committed). --fresh moves an
// old rehearsal state aside and starts over on a new instance.
//
// --report and --verify read the state file and send nothing. --verify re-reads every hash from
// Horizon (result, ledger, close time, source account, balance changes) and, inside RPC's
// retention window, from RPC (status, decoded events, contract error), re-checks every assertion
// above and exits 1 on any difference. Exit codes: 0 ok, 1 a failed step or check, 2 usage or a
// failed start check. No secret is ever printed.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import type { Transaction } from '@stellar/stellar-sdk';
import { Client, SubscriptionError } from '@tezgah/subscription';
import {
  EXPLORER,
  HORIZON_URL,
  NETWORK_PASSPHRASE,
  RPC_URL,
  USDC_ISSUER,
  USDC_SAC,
  buyUsdc,
  cancelOffer,
  ensureTrustline,
  format7,
  friendbot,
  horizon,
  horizonTx,
  keypairFromEnv,
  latestLedger,
  placeRestingSellOffer,
  rpcServer,
  sendWithSorobanData,
  usdcBalance,
  waitForLedgerTime,
} from '../tests/lib/testnet.ts';
import type { LandedResponse } from '../tests/lib/testnet.ts';

type Mode = 'evidence' | 'rehearsal';
type Sub = 1 | 2 | 3 | 4;
type Role = 'merchant' | 'fee' | 'sub1' | 'sub2' | 'sub3' | 'sub4';

interface PlanJson {
  merchant: string;
  token: string;
  amount: string;
  interval: number;
  retry_delays: number[];
  grace: number;
}

interface DecodedEvent {
  contract: string | null;
  name?: string;        // the bindings' event name, for this contract's events
  keys?: string[];      // the data map's keys as they are on chain (sparse = false keeps void ones)
  topics: unknown;
  data: unknown;
}

interface StepRecord {
  step: string;
  id?: number;                    // the subscription id the step acted on
  hash: string | null;            // null only for NOT_PRODUCED
  ledger: number | null;
  closeTime: string | null;       // ledger close time, as Horizon's created_at
  status: 'SUCCESS' | 'FAILED' | 'NOT_PRODUCED';
  signer?: string;                // the transaction's source account
  events: DecodedEvent[];
  reads?: Record<string, unknown>;
  contractError?: number | null;  // refusals: the contract error in the diagnostic events
  feeCharged?: string;            // refusals: stroops
  sorobanData?: string;           // charges and the sweep: base64 SorobanTransactionData (plan 7.3)
  detail?: Record<string, unknown>;
  reason?: string;                // NOT_PRODUCED: why
}

interface Pending {
  step: string;
  hash: string;
  envelope: string;
  maxTime: number;
  sorobanData?: string;
}

interface RunState {
  instance: Mode;
  contractId: string;
  plan: PlanJson;
  accounts: Record<Role, string>;
  steps: StepRecord[];
  pending?: Pending;
}

const ROOT = join(import.meta.dirname, '..');
const ACCOUNTS_JSON = join(import.meta.dirname, 'accounts.json');
const DEPLOYMENTS_JSON = join(import.meta.dirname, 'deployments.json');
const CANONICAL_RUN = join(import.meta.dirname, 'runs/subscription.json');
const WASM_PATH = join(ROOT, 'packages/subscription/wasm/tezgah_subscription.wasm');
const USDC = 10_000_000n;
const APPROVE_PERIODS = 12n;
const APPROVE_LEDGERS = 17_280;     // about a day of 5 s ledgers (plan D-52)
const TOO_EARLY_MARGIN = 30;        // seconds the TooEarly refusal must land before the next allowed charge
const STEP_ATTEMPTS = 5;

const PLANS = {
  evidence: { interval: 300, retry_delays: [300, 600, 1200], grace: 300 },
  rehearsal: { interval: 60, retry_delays: [60, 120, 240], grace: 60 },
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (msg: string) => console.log(`subscription: ${new Date().toISOString().slice(11, 19)} ${msg}`);
const unix = (iso: string) => Date.parse(iso) / 1000;
const u64 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: 'u64' });
const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x), 2);

// --- arguments --------------------------------------------------------------------------------

function usage(): never {
  console.error('usage: node evidence/subscription.ts [--redeploy]');
  console.error('       node evidence/subscription.ts --rehearsal [--fresh]');
  console.error('       node evidence/subscription.ts [--rehearsal] --report|--verify');
  console.error('       node evidence/subscription.ts --check-start');
  process.exit(2);
}

const FLAGS = ['--rehearsal', '--redeploy', '--fresh', '--report', '--verify', '--check-start'] as const;
const argv = process.argv.slice(2);
if (argv.some((a) => !(FLAGS as readonly string[]).includes(a))) usage();
const flag = (f: (typeof FLAGS)[number]) => argv.includes(f);
const mode: Mode = flag('--rehearsal') ? 'rehearsal' : 'evidence';
const readOnly = flag('--report') || flag('--verify');
if (flag('--check-start') && argv.length !== 1) usage();
if (readOnly && (flag('--redeploy') || flag('--fresh'))) usage();
if (flag('--fresh') && mode !== 'rehearsal') usage();
if (flag('--redeploy') && mode === 'rehearsal') usage();

const accountsJson = JSON.parse(readFileSync(ACCOUNTS_JSON, 'utf8')) as Record<string, Record<string, string>>;

function scratchDir(): string {
  const scratch = process.env.SCRATCH ?? '';
  if (!scratch) {
    console.error('subscription: SCRATCH is not set (source ~/.tezgah/env.sh first); the rehearsal lives in $SCRATCH/rehearsal');
    process.exit(2);
  }
  return join(scratch, 'rehearsal');
}

const statePath = mode === 'rehearsal' ? join(scratchDir(), 'run.json') : CANONICAL_RUN;

// --- state ------------------------------------------------------------------------------------

let state: RunState;

function readState(): RunState | null {
  return existsSync(statePath) ? (JSON.parse(readFileSync(statePath, 'utf8')) as RunState) : null;
}

// Written to a temporary file and renamed, so a kill never leaves a half-written state file.
function save(): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(`${statePath}.tmp`, json(state) + '\n');
  renameSync(`${statePath}.tmp`, statePath);
}

const done = (name: string) => state.steps.find((s) => s.step === name);

function subId(sub: Sub): number {
  const id = done(`sub${sub}.subscribe`)?.id;
  if (id === undefined) throw new Error(`sub${sub} has no subscription yet`);
  return id;
}

// get(id) as read after the latest step on that subscription.
function latestGet(sub: Sub): { next_charge_at: string | null; paid_until: string | null; state: string } {
  const id = subId(sub);
  const rec = [...state.steps].reverse().find((s) => s.id === id && s.reads && typeof s.reads.get === 'object');
  if (!rec) throw new Error(`no get(${id}) read recorded yet`);
  return rec.reads!.get as { next_charge_at: string | null; paid_until: string | null; state: string };
}

// --- decoding ---------------------------------------------------------------------------------

let client: Client;

// JSON-friendly: bigint to string, bytes to hex, a bindings enum ({ tag }) to its tag.
function plain(v: unknown): unknown {
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Uint8Array) return Buffer.from(v).toString('hex');
  if (Array.isArray(v)) return v.map(plain);
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if (typeof o.tag === 'string' && Object.keys(o).every((k) => k === 'tag' || k === 'values')) return o.tag;
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, plain(x)]));
  }
  return v;
}

function decodeEvent(e: xdr.ContractEvent): DecodedEvent {
  const contract = e.contractId ? StrKey.encodeContract(Buffer.from(e.contractId.value)) : null;
  const { topics, data } = e.body.v0;
  const out: DecodedEvent = { contract, topics: plain(topics.map((t) => scValToNative(t))), data: plain(scValToNative(data)) };
  if (contract === state.contractId) {
    const parsed = client.parseEvent(topics, data);
    out.name = parsed?.name ?? 'UNKNOWN';
    if (parsed) out.data = plain(parsed.data);
    out.keys = data.type === 'scvMap' ? (data.value ?? []).map((m) => String(scValToNative(m.key))) : [];
  }
  return out;
}

function eventsOf(response: LandedResponse): DecodedEvent[] {
  if (response.status !== 'SUCCESS') return [];
  return (response.events?.contractEventsXdr.flat() ?? []).map(decodeEvent);
}

// The contract error a failed invocation reports in its diagnostic events: the host_fn_failed
// event's error if there is one, else the first contract error seen.
function contractErrorOf(response: LandedResponse): number | null {
  let first: number | null = null;
  for (const d of response.diagnosticEventsXdr ?? []) {
    const { topics, data } = d.event.body.v0;
    const isHostFnFailed = topics[0]?.type === 'scvSymbol' && String(scValToNative(topics[0])) === 'host_fn_failed';
    for (const v of [...topics, data]) {
      if (v.type === 'scvError' && v.error.type === 'sceContract') {
        if (isHostFnFailed) return v.error.contractCode;
        first ??= v.error.contractCode;
      }
    }
  }
  return first;
}

// --- reads ------------------------------------------------------------------------------------

// A read-only call by simulation: the decoded value, or { error: <SubscriptionError name> }.
async function read(method: string, args: xdr.ScVal[] = []): Promise<unknown> {
  const tx = new TransactionBuilder(new Account(state.accounts.fee, '0'), { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(state.contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationSuccess(sim) && sim.result) {
    const v = client.spec.funcResToNative(method, sim.result.retval) as { unwrap?: () => unknown };
    return plain(typeof v?.unwrap === 'function' ? v.unwrap() : v);
  }
  const error = 'error' in sim ? String(sim.error) : 'simulation returned no result';
  const code = /Error\(Contract, #(\d+)\)/.exec(error)?.[1];
  const known = code ? SubscriptionError[Number(code) as keyof typeof SubscriptionError] : undefined;
  if (!known) throw new Error(`${method}: simulation failed: ${error.slice(0, 300)}`);
  return { error: known.message };
}

async function readsFor(id: number): Promise<Record<string, unknown>> {
  return { status: await read('status', [u64(id)]), is_entitled: await read('is_entitled', [u64(id)]), get: await read('get', [u64(id)]) };
}

// --- sending ----------------------------------------------------------------------------------

interface Landed {
  hash: string;
  response: LandedResponse;
  sorobanData?: string;
}

async function poll(hash: string, seconds: number): Promise<LandedResponse | null> {
  for (let i = 0; i < seconds; i++) {
    const response = await rpcServer.getTransaction(hash);
    if (response.status !== 'NOT_FOUND') return response;
    await sleep(1_000);
  }
  return null;
}

// Finishes the transaction the state file says was in flight for `step`: returns it if it landed,
// resends the same envelope while its time bound allows, and returns null once it can never land.
async function resumePending(step: string): Promise<Landed | null> {
  const p = state.pending;
  if (!p || p.step !== step) return null;
  const tx = TransactionBuilder.fromXDR(p.envelope, NETWORK_PASSPHRASE) as Transaction;
  for (;;) {
    const known = await poll(p.hash, 1);
    if (known) return { hash: p.hash, response: known, sorobanData: p.sorobanData };
    if ((await waitForLedgerTime(0)).closeTime > p.maxTime + 10) {
      log(`${step}: ${p.hash} never landed and its time bound has passed; building it again`);
      state.pending = undefined;
      save();
      return null;
    }
    log(`${step}: resending ${p.hash}`);
    await rpcServer.sendTransaction(tx).catch(() => undefined);
    const landed = await poll(p.hash, 20);
    if (landed) return { hash: p.hash, response: landed, sorobanData: p.sorobanData };
  }
}

function sorobanDataOf(tx: Transaction): xdr.SorobanTransactionData {
  const envelope = tx.toEnvelope();
  if (envelope.type !== 'envelopeTypeTx' || envelope.value.tx.ext.type !== 'sorobanData') {
    throw new Error('prepared transaction carries no SorobanTransactionData');
  }
  return envelope.value.tx.ext.sorobanData;
}

// Prepares (simulates), signs, records as pending, sends and polls one contract call. With
// waitTooEarly a TooEarly simulation means the ledger has not reached the allowed time yet: wait and
// simulate again. Any other simulation failure throws before anything is sent.
async function invoke(
  step: string,
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  opts: { waitTooEarly?: boolean; keepSorobanData?: boolean } = {},
): Promise<Landed> {
  const resumed = await resumePending(step);
  if (resumed) return resumed;
  for (;;) {
    const source = await rpcServer.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
      .addOperation(new Contract(contractId).call(method, ...args))
      .setTimeout(60)
      .build();
    let prepared: Transaction;
    try {
      prepared = await rpcServer.prepareTransaction(tx);
    } catch (e) {
      if (opts.waitTooEarly && /Error\(Contract, #2\)/.test(String(e))) {
        await sleep(3_000);
        continue;
      }
      throw e;
    }
    prepared.sign(signer);
    const hash = Buffer.from(prepared.hash()).toString('hex');
    const sorobanData = opts.keepSorobanData ? sorobanDataOf(prepared).toXdr('base64') : undefined;
    state.pending = { step, hash, envelope: prepared.toXDR(), maxTime: Number(prepared.timeBounds?.maxTime ?? 0), sorobanData };
    save();
    const sent = await rpcServer.sendTransaction(prepared);
    if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
      const detail = sent.errorResult ? ` (TransactionResult ${sent.errorResult.toXdr('base64')})` : '';
      throw new Error(`${step}: sendTransaction ${hash}: ${sent.status}${detail}`);
    }
    const response = await poll(hash, 60);
    if (!response) throw new Error(`${step}: ${hash} still NOT_FOUND after 60 s`);
    return { hash, response, sorobanData };
  }
}

// The record of a landed contract call, confirmed on Horizon. A step that must succeed and did not
// throws, so the step is attempted again (a failed transaction changed nothing).
async function finish(step: string, landed: Landed, id: number | undefined, mustSucceed = true): Promise<StepRecord> {
  const { hash, response } = landed;
  if (mustSucceed && response.status !== 'SUCCESS') {
    state.pending = undefined;
    save();
    throw new Error(`${step}: ${hash} landed ${response.status}`);
  }
  const tx = await horizonTx(hash);
  if (tx.successful !== (response.status === 'SUCCESS')) {
    throw new Error(`${step}: RPC says ${response.status} but Horizon says successful=${tx.successful} for ${hash}`);
  }
  const rec: StepRecord = {
    step,
    hash,
    ledger: tx.ledger,
    closeTime: tx.created_at,
    status: response.status,
    signer: tx.source_account,
    events: eventsOf(response),
  };
  if (id !== undefined) {
    rec.id = id;
    rec.reads = await readsFor(id);
  }
  if (landed.sorobanData) rec.sorobanData = landed.sorobanData;
  return rec;
}

// --- accounts and signers ---------------------------------------------------------------------

const signers = new Map<Role, Keypair>();

function signer(role: Role): Keypair {
  const kp = signers.get(role);
  if (!kp) throw new Error(`no key for ${role}`);
  return kp;
}

function evidenceSigner(role: Role, variable: string): Keypair {
  const kp = keypairFromEnv(variable);
  if (kp.publicKey() !== accountsJson.evidence![role]) {
    throw new Error(`${variable} is not the evidence ${role} ${accountsJson.evidence![role]} of evidence/accounts.json`);
  }
  return kp;
}

// rehearsal.env: TEZGAH_RH_SUB1_SECRET..TEZGAH_RH_SUB4_SECRET, written by this script only, read
// directly from the file and never printed. Missing keys are generated.
function rehearsalKeys(): Record<Sub, Keypair> {
  const dir = process.env.TEZGAH_SECRETS_DIR ?? '';
  if (!dir) throw new Error('TEZGAH_SECRETS_DIR is not set (source ~/.tezgah/env.sh first)');
  const path = join(dir, 'rehearsal.env');
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l) => l !== '') : [];
  const keys = {} as Record<Sub, Keypair>;
  let changed = false;
  for (const n of [1, 2, 3, 4] as const) {
    const name = `TEZGAH_RH_SUB${n}_SECRET`;
    const line = lines.find((l) => l.startsWith(`${name}=`));
    if (line) {
      keys[n] = Keypair.fromSecret(line.slice(name.length + 1));
    } else {
      keys[n] = Keypair.random();
      lines.push(`${name}=${keys[n].secret()}`);
      changed = true;
    }
  }
  if (changed) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(`${path}.tmp`, lines.join('\n') + '\n', { mode: 0o600 });
    chmodSync(`${path}.tmp`, 0o600);
    renameSync(`${path}.tmp`, path);
  }
  chmodSync(path, 0o600);
  return keys;
}

// Friendbot, USDC trustline and USDC up to the target: rh-sub1 exactly 1, the others at least 2.
async function fundRehearsalAccounts(): Promise<void> {
  for (const n of [1, 2, 3, 4] as const) {
    const kp = signer(`sub${n}`);
    await friendbot(kp.publicKey());
    await ensureTrustline(kp);
    const target = n === 1 ? USDC : 2n * USDC;
    const balance = await usdcBalance(kp.publicKey());
    if (n === 1 && balance > target) throw new Error(`rh-sub1 holds ${format7(balance)} USDC, more than one period; use new keys`);
    if (balance < target) {
      await buyUsdc(kp, target - balance);
      log(`rh-sub${n} bought ${format7(target - balance)} USDC`);
    }
  }
}

// --- start checks -----------------------------------------------------------------------------

async function startChecks(): Promise<string[]> {
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    console.log(`subscription: ${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failures.push(what);
  };
  const a = state.accounts;
  const b1 = await usdcBalance(a.sub1);
  check(b1 === USDC, `sub1 ${a.sub1} holds exactly 1.0000000 USDC (has ${format7(b1)})`);
  for (const n of [2, 3, 4] as const) {
    const b = await usdcBalance(a[`sub${n}`]);
    check(b >= 2n * USDC, `sub${n} ${a[`sub${n}`]} holds at least 2 USDC (has ${format7(b)})`);
  }
  const offers = await horizon.offers().forAccount(a.sub3).limit(200).call();
  check(offers.records.length === 0, `sub3 has no open offer (has ${offers.records.length})`);
  const get1 = await read('get', [u64(1)]);
  check(json(get1) === json({ error: 'NotFound' }), `get(1) on ${state.contractId} is NotFound (got ${JSON.stringify(get1).slice(0, 80)})`);
  return failures;
}

// --- deployment -------------------------------------------------------------------------------

function evidenceDeployment() {
  const d = (JSON.parse(readFileSync(DEPLOYMENTS_JSON, 'utf8')) as Record<string, { contractId: string; uploadTx: string; deployTx: string; wasmHash: string; plan: PlanJson }>).evidence;
  if (!d) throw new Error('evidence/deployments.json has no evidence instance (node evidence/deploy.ts evidence)');
  const want = { ...PLANS.evidence, merchant: accountsJson.evidence!.merchant, token: USDC_SAC, amount: '10000000' };
  for (const k of Object.keys(want) as (keyof PlanJson)[]) {
    if (json(d.plan[k]) !== json(want[k])) throw new Error(`the evidence instance's plan ${k} is ${json(d.plan[k])}, plan 5.2 says ${json(want[k])}`);
  }
  return d;
}

// The deploy step of the canonical run is the evidence instance's creation, from deployments.json.
async function recordEvidenceDeploy(): Promise<StepRecord> {
  const d = evidenceDeployment();
  const tx = await horizonTx(d.deployTx);
  return {
    step: 'deploy',
    hash: d.deployTx,
    ledger: tx.ledger,
    closeTime: tx.created_at,
    status: tx.successful ? 'SUCCESS' : 'FAILED',
    signer: tx.source_account,
    events: [],
    reads: { plan: await read('plan') },
    detail: { uploadTx: d.uploadTx, wasmHash: d.wasmHash },
  };
}

// The rehearsal instance: upload (a no-op for code already on chain apart from its TTL) and create
// with the 60 s plan. A kill between the two leaves at most an unused instance behind.
async function deployRehearsal(): Promise<StepRecord> {
  const fee = signer('fee');
  const wasm = readFileSync(WASM_PATH);
  const submitOp = async (op: xdr.Operation) => {
    const source = await rpcServer.getAccount(fee.publicKey());
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE }).addOperation(op).setTimeout(60).build();
    const prepared = await rpcServer.prepareTransaction(tx);
    prepared.sign(fee);
    const hash = Buffer.from(prepared.hash()).toString('hex');
    await rpcServer.sendTransaction(prepared);
    const response = await poll(hash, 60);
    if (response?.status !== 'SUCCESS' || !response.returnValue) throw new Error(`deploy: ${hash} did not succeed`);
    return { hash, returnValue: response.returnValue };
  };
  const upload = await submitOp(Operation.uploadContractWasm({ wasm }));
  const wasmHash = Buffer.from(scValToNative(upload.returnValue) as Uint8Array).toString('hex');
  const p = state.plan;
  const create = await submitOp(
    Operation.createCustomContract({
      address: new Address(fee.publicKey()),
      wasmHash: Buffer.from(wasmHash, 'hex'),
      constructorArgs: [
        new Address(p.merchant).toScVal(),
        new Address(p.token).toScVal(),
        nativeToScVal(BigInt(p.amount), { type: 'i128' }),
        nativeToScVal(p.interval, { type: 'u64' }),
        nativeToScVal(p.retry_delays, { type: 'u64' }),
        nativeToScVal(p.grace, { type: 'u64' }),
      ],
    }),
  );
  state.contractId = Address.fromScVal(create.returnValue).toString();
  save();
  client = new Client({ contractId: state.contractId, networkPassphrase: NETWORK_PASSPHRASE, rpcUrl: RPC_URL });
  log(`deployed the rehearsal instance ${state.contractId} (${EXPLORER}/contract/${state.contractId})`);
  const tx = await horizonTx(create.hash);
  return {
    step: 'deploy',
    hash: create.hash,
    ledger: tx.ledger,
    closeTime: tx.created_at,
    status: 'SUCCESS',
    signer: tx.source_account,
    events: [],
    reads: { plan: await read('plan') },
    detail: { uploadTx: upload.hash, wasmHash },
  };
}

// --- steps ------------------------------------------------------------------------------------

interface StepDef {
  name: string;
  after: string[];
  // Earliest ledger time (unix s) the step may run at; 0 = now; null = not now, ask again after
  // another step.
  due: () => Promise<number | null> | number | null;
  run: () => Promise<StepRecord>;
}

const amount = () => BigInt(state.plan.amount);

function subscribeStep(n: Sub): StepDef {
  const name = `sub${n}.subscribe`;
  return {
    name,
    after: n === 1 ? ['deploy'] : [`sub${n - 1}.subscribe`],
    due: () => 0,
    run: async () => {
      const landed = await invoke(name, signer(`sub${n}`), state.contractId, 'subscribe', [new Address(state.accounts[`sub${n}`]).toScVal()]);
      const id = landed.response.status === 'SUCCESS' ? Number(scValToNative(landed.response.returnValue!)) : undefined;
      return finish(name, landed, id);
    },
  };
}

function approveStep(n: Sub, name: string, after: string, periods: bigint): StepDef {
  return {
    name,
    after: [after],
    due: () => 0,
    run: async () => {
      const expiration = (await latestLedger()) + APPROVE_LEDGERS;
      const landed = await invoke(name, signer(`sub${n}`), USDC_SAC, 'approve', [
        new Address(state.accounts[`sub${n}`]).toScVal(),
        new Address(state.contractId).toScVal(),
        nativeToScVal(periods * amount(), { type: 'i128' }),
        nativeToScVal(expiration, { type: 'u32' }),
      ]);
      return finish(name, landed, subId(n));
    },
  };
}

// A charge signed by the fee account, sent once the ledger reaches the subscription's stored
// next_charge_at (and its simulation agrees).
function chargeStep(n: Sub, name: string, after: string, before?: () => Promise<Record<string, unknown> | undefined>): StepDef {
  return {
    name,
    after: [after],
    due: () => Number(latestGet(n).next_charge_at),
    run: async () => {
      const detail = before && !state.pending ? await before() : undefined;
      const landed = await invoke(name, signer('fee'), state.contractId, 'charge', [u64(subId(n))], { waitTooEarly: true, keepSorobanData: true });
      const rec = await finish(name, landed, subId(n));
      if (detail) rec.detail = detail;
      return rec;
    },
  };
}

// The resting offer of plan 7.2: all of sub3's remaining USDC at 1000 XLM per USDC. A restart that
// finds the offer already open records the transaction that placed it instead of placing another.
function offerStep(): StepDef {
  const name = 'sub3.offer';
  return {
    name,
    after: ['sub3.charge'],
    due: () => 0,
    run: async () => {
      const account = state.accounts.sub3;
      let hash = (await openUsdcOffers(account)).length ? await latestOfferTx(account) : null;
      let offered: string | undefined;
      if (!hash) {
        const balance = await usdcBalance(account);
        hash = (await placeRestingSellOffer(signer('sub3'), balance)).hash;
        offered = format7(balance);
      }
      const offers = await openUsdcOffers(account);
      return classicRecord(name, hash, subId(3), { offerId: offers[0]?.id ?? null, amount: offered ?? offers[0]?.amount ?? null });
    },
  };
}

async function openUsdcOffers(account: string): Promise<{ id: string; amount: string }[]> {
  const offers = await horizon.offers().forAccount(account).limit(200).call();
  return offers.records
    .filter((o) => o.selling.asset_code === 'USDC' && o.selling.asset_issuer === USDC_ISSUER)
    .map((o) => ({ id: String(o.id), amount: o.amount }));
}

async function latestOfferTx(account: string): Promise<string> {
  const res = await fetch(`${HORIZON_URL}/accounts/${account}/operations?order=desc&limit=50`);
  if (!res.ok) throw new Error(`operations of ${account}: HTTP ${res.status}`);
  const body = (await res.json()) as { _embedded: { records: { type: string; transaction_hash: string }[] } };
  const op = body._embedded.records.find((r) => r.type === 'manage_sell_offer');
  if (!op) throw new Error(`${account} has no manage_sell_offer operation`);
  return op.transaction_hash;
}

async function classicRecord(step: string, hash: string, id: number | undefined, detail: Record<string, unknown>): Promise<StepRecord> {
  const tx = await horizonTx(hash);
  if (tx.successful !== true) throw new Error(`${step}: ${hash} is not successful on Horizon`);
  const rec: StepRecord = { step, hash, ledger: tx.ledger, closeTime: tx.created_at, status: 'SUCCESS', signer: tx.source_account, events: [], detail };
  if (id !== undefined) {
    rec.id = id;
    rec.reads = await readsFor(id);
  }
  return rec;
}

// One of the two refusals of plan 7.3: charge(id of sub1) sent without simulation, with the
// SorobanTransactionData of an earlier successful call on sub1, and expected to land FAILED with
// `expected`. Up to three attempts: the first with `footprints[0]`, the rest with the next ones.
// A refusal changes nothing, so a restart may safely send it again.
async function refuse(name: string, expected: number, footprints: string[]): Promise<StepRecord> {
  const attempts: { hash: string; status: string; contractError: number | null }[] = [];
  for (let i = 0; i < 3; i++) {
    const saved = footprints[Math.min(i, footprints.length - 1)]!;
    const { hash, response } = await sendWithSorobanData(signer('fee'), state.contractId, 'charge', [u64(subId(1))], xdr.SorobanTransactionData.fromXdr(saved, 'base64'));
    const code = response.status === 'FAILED' ? contractErrorOf(response) : null;
    if (response.status === 'SUCCESS' || code === expected) {
      if (response.status === 'SUCCESS') log(`${name}: ${hash} SUCCEEDED, the charge ran; recorded as it landed`);
      const rec = await finish(name, { hash, response }, subId(1), false);
      const tx = await horizonTx(hash);
      rec.contractError = code;
      rec.feeCharged = String(tx.fee_charged);
      if (attempts.length) rec.detail = { earlierAttempts: attempts };
      return rec;
    }
    attempts.push({ hash, status: response.status, contractError: code });
    log(`${name}: ${hash} landed ${response.status} without contract error #${expected} (got ${code ?? 'none'})`);
  }
  return {
    step: name,
    hash: null,
    ledger: null,
    closeTime: null,
    status: 'NOT_PRODUCED',
    events: [],
    reason: `three attempts landed without contract error #${expected}: ${attempts.map((a) => `${a.hash} ${a.status} ${a.contractError ?? 'no contract error'}`).join('; ')}`,
    detail: { attempts },
  };
}

function sub1Footprints(...steps: string[]): string[] {
  return steps.map((s) => done(s)?.sorobanData).filter((d): d is string => !!d);
}

function stepDefs(): StepDef[] {
  const defs: StepDef[] = [
    {
      name: 'deploy',
      after: [],
      due: () => 0,
      run: () => (mode === 'rehearsal' ? deployRehearsal() : recordEvidenceDeploy()),
    },
    subscribeStep(1),
    approveStep(1, 'sub1.approve', 'sub1.subscribe', APPROVE_PERIODS),
    chargeStep(1, 'sub1.charge', 'sub1.approve'),
    {
      // Due now while sub1's next allowed charge is at least TOO_EARLY_MARGIN seconds away, so the
      // refusal lands before it; otherwise it waits for the next PastDue write to open a new window.
      name: 'refuse.too-early',
      after: ['sub1.charge'],
      due: async () => {
        if (done('sub1.past-due-4')) return 0;
        const next = latestGet(1).next_charge_at;
        if (next === null) return null;
        const now = (await waitForLedgerTime(0)).closeTime;
        return Number(next) - now >= TOO_EARLY_MARGIN ? 0 : null;
      },
      run: async () => {
        if (done('sub1.past-due-4')) {
          return { step: 'refuse.too-early', hash: null, ledger: null, closeTime: null, status: 'NOT_PRODUCED', events: [], reason: 'no window before an allowed charge was left before the retries ran out' };
        }
        const recent = [...state.steps].reverse().find((s) => s.step.startsWith('sub1.past-due-'))?.step;
        return refuse('refuse.too-early', 2, sub1Footprints('sub1.charge', ...(recent ? [recent] : [])));
      },
    },
    chargeStep(1, 'sub1.past-due-1', 'sub1.charge'),
    chargeStep(1, 'sub1.past-due-2', 'sub1.past-due-1'),
    chargeStep(1, 'sub1.past-due-3', 'sub1.past-due-2'),
    chargeStep(1, 'sub1.past-due-4', 'sub1.past-due-3'),
    {
      // Retries exhausted; sweep may write Canceled once grace is over (paid_until + grace).
      name: 'sub1.sweep',
      after: ['sub1.past-due-4'],
      due: () => Number(latestGet(1).paid_until) + state.plan.grace,
      run: async () =>
        finish('sub1.sweep', await invoke('sub1.sweep', signer('fee'), state.contractId, 'sweep', [u64(subId(1))], { waitTooEarly: true, keepSorobanData: true }), subId(1)),
    },
    {
      name: 'refuse.after-canceled',
      after: ['sub1.sweep'],
      due: () => 0,
      run: () => refuse('refuse.after-canceled', 3, sub1Footprints('sub1.past-due-4', 'sub1.sweep', 'sub1.past-due-3')),
    },
    subscribeStep(2),
    approveStep(2, 'sub2.approve', 'sub2.subscribe', APPROVE_PERIODS),
    chargeStep(2, 'sub2.charge', 'sub2.approve'),
    approveStep(2, 'sub2.revoke', 'sub2.charge', 0n),
    chargeStep(2, 'sub2.charge-failed', 'sub2.revoke'),
    subscribeStep(3),
    approveStep(3, 'sub3.approve', 'sub3.subscribe', APPROVE_PERIODS),
    chargeStep(3, 'sub3.charge', 'sub3.approve'),
    offerStep(),
    // Plan 7.2: if the offer filled after all, place it again before the charge.
    chargeStep(3, 'sub3.charge-failed', 'sub3.offer', async () => {
      if ((await openUsdcOffers(state.accounts.sub3)).length) return undefined;
      const balance = await usdcBalance(state.accounts.sub3);
      const { hash, offerId } = await placeRestingSellOffer(signer('sub3'), balance);
      log(`sub3's offer was gone; placed it again in ${hash}`);
      return { offerPlacedAgain: hash, offerId };
    }),
    subscribeStep(4),
    approveStep(4, 'sub4.approve', 'sub4.subscribe', APPROVE_PERIODS),
    chargeStep(4, 'sub4.charge', 'sub4.approve'),
    {
      name: 'sub4.cancel',
      after: ['sub4.charge'],
      due: () => 0,
      run: async () => finish('sub4.cancel', await invoke('sub4.cancel', signer('sub4'), state.contractId, 'cancel', [u64(subId(4))]), subId(4)),
    },
  ];
  if (mode === 'rehearsal') {
    defs.push({
      name: 'sub3.offer-closed',
      after: defs.map((d) => d.name),
      due: () => 0,
      run: async () => {
        const account = state.accounts.sub3;
        const open = await openUsdcOffers(account);
        const hash = open.length ? await cancelOffer(signer('sub3'), open[0]!.id) : await latestOfferTx(account);
        return classicRecord('sub3.offer-closed', hash, undefined, { offerId: open[0]?.id ?? null });
      },
    });
  }
  return defs;
}

const STEP_NAMES = () => stepDefs().map((d) => d.name);

// Runs open steps in order of their due ledger time until none is left. Steps already due are
// taken in definition order, which puts sub1's time-critical chain ahead of the other subscriptions.
// A step that throws is attempted again after 10 s, up to STEP_ATTEMPTS times; the pending
// transaction in the state file makes that safe.
async function schedule(defs: StepDef[]): Promise<void> {
  for (;;) {
    const open = defs.filter((d) => !done(d.name) && d.after.every((a) => done(a)));
    if (!open.length) {
      const left = defs.filter((d) => !done(d.name)).map((d) => d.name);
      if (left.length) throw new Error(`steps that can never run: ${left.join(', ')}`);
      return;
    }
    let best: StepDef | undefined;
    let bestDue = Infinity;
    const forced = state.pending && open.find((d) => d.name === state.pending!.step);
    if (forced) {
      best = forced;
      bestDue = 0;
    } else {
      // A step already due counts as due now, so it is not overtaken by a later-defined step.
      const now = (await waitForLedgerTime(0)).closeTime;
      for (const d of open) {
        const due = await d.due();
        if (due !== null && Math.max(due, now) < bestDue) {
          best = d;
          bestDue = Math.max(due, now);
        }
      }
    }
    if (!best) throw new Error(`no open step can run now: ${open.map((d) => d.name).join(', ')}`);
    if (bestDue > 0) {
      const now = (await waitForLedgerTime(0)).closeTime;
      if (bestDue > now) log(`${best.name}: waiting for ledger time ${new Date(bestDue * 1000).toISOString()} (${bestDue - now} s)`);
      await waitForLedgerTime(bestDue);
    }
    for (let attempt = 1; ; attempt++) {
      try {
        const rec = await best.run();
        state.steps.push(rec);
        state.pending = undefined;
        save();
        log(`${summaryLine(rec)}`);
        break;
      } catch (e) {
        if (attempt >= STEP_ATTEMPTS) throw e;
        log(`${best.name}: attempt ${attempt} failed: ${(e as Error).message}; trying again in 10 s`);
        await sleep(10_000);
      }
    }
  }
}

// --- report -----------------------------------------------------------------------------------

function eventText(e: DecodedEvent, closeTime: string | null): string {
  if (e.contract === state.contractId) {
    const d = e.data as Record<string, unknown>;
    const topic = (e.topics as unknown[])[0];
    const next = d.next_retry_at === null || d.next_retry_at === undefined
      ? 'next_retry_at void'
      : `next_retry_at ${d.next_retry_at}${closeTime ? ` (+${Number(d.next_retry_at) - unix(closeTime)} s)` : ''}`;
    const parts = [`${topic}: ${d.state}`, d.reason ?? 'reason void', `failures ${d.failures}`, next];
    if ('token_error' in d) parts.push(d.token_error === null ? 'token_error void' : `token_error ${d.token_error}`);
    return parts.join(' · ');
  }
  const topics = e.topics as unknown[];
  return `${topics[0]} ${JSON.stringify(e.data)}`;
}

function summaryLine(r: StepRecord): string {
  if (r.status === 'NOT_PRODUCED') return `${r.step} NOT PRODUCED: ${r.reason}`;
  const ours = r.events.filter((e) => e.contract === state.contractId);
  const what = r.contractError ? `Error(Contract, #${r.contractError})` : ours.map((e) => eventText(e, r.closeTime)).join('; ');
  return `${r.step}${r.id ? ` (id ${r.id})` : ''} ${r.status} ${r.closeTime} ${r.hash}${what ? ` ${what}` : ''}`;
}

function spacing(r: StepRecord): string {
  const m = /^sub1\.past-due-(\d)$/.exec(r.step);
  if (!m || m[1] === '1') return '';
  const prev = done(`sub1.past-due-${Number(m[1]) - 1}`);
  if (!prev?.closeTime || !r.closeTime) return '';
  const s = unix(r.closeTime) - unix(prev.closeTime);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function report(): void {
  console.log(`subscription: ${mode} run on ${state.contractId} (${EXPLORER}/contract/${state.contractId})`);
  console.log(`subscription: plan interval ${state.plan.interval} s, retry delays [${state.plan.retry_delays.join(', ')}] s, grace ${state.plan.grace} s, amount ${format7(amount())} USDC`);
  const rows = [['step', 'id', 'status', 'ledger close (UTC)', 'event / error', 'spacing', 'transaction']];
  const names = STEP_NAMES();
  for (const r of [...state.steps].sort((a, b) => names.indexOf(a.step) - names.indexOf(b.step))) {
    const ours = r.events.filter((e) => e.contract === state.contractId);
    const what =
      r.status === 'NOT_PRODUCED'
        ? `not produced: ${r.reason}`
        : r.contractError
          ? `Error(Contract, #${r.contractError}) ${SubscriptionError[r.contractError as keyof typeof SubscriptionError]?.message ?? ''}`
          : ours.length
            ? ours.map((e) => eventText(e, r.closeTime)).join('; ')
            : r.events.map((e) => eventText(e, r.closeTime)).join('; ') || (r.detail ? JSON.stringify(r.detail) : '');
    rows.push([r.step, r.id ? String(r.id) : '', r.status, r.closeTime ?? '', what, spacing(r), r.hash ?? '']);
  }
  const widths = rows[0]!.map((_, i) => Math.max(...rows.map((row) => row[i]!.length)));
  for (const row of rows) console.log(row.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd());
  const missing = names.filter((n) => !done(n));
  if (missing.length) console.log(`subscription: not yet run: ${missing.join(', ')}`);
  for (const r of state.steps) if (r.hash) console.log(`subscription: ${r.step.padEnd(22)} ${EXPLORER}/tx/${r.hash}`);
}

// --- verify -----------------------------------------------------------------------------------

interface HorizonOp {
  type: string;
  asset_balance_changes?: { asset_code?: string; asset_issuer?: string; type: string; from: string; to: string; amount: string }[];
  selling_asset_code?: string;
  amount?: string;
}

async function horizonOps(hash: string): Promise<HorizonOp[]> {
  const res = await fetch(`${HORIZON_URL}/transactions/${hash}/operations?limit=200`);
  if (!res.ok) throw new Error(`operations of ${hash}: HTTP ${res.status}`);
  return ((await res.json()) as { _embedded: { records: HorizonOp[] } })._embedded.records;
}

async function verify(): Promise<number> {
  const problems: string[] = [];
  const a = state.accounts;
  const p = state.plan;
  const A = amount();
  const fail = (step: string, what: string): void => {
    problems.push(`${step}: ${what}`);
  };
  const ourEvents = (r: StepRecord, topic: string) => r.events.filter((e) => e.contract === state.contractId && (e.topics as unknown[])[0] === topic);

  // The one event of `topic` with exactly these data fields and the three keys of plan 5.7.
  function expectEvent(r: StepRecord, topic: string, want: Record<string, unknown>): void {
    const evs = ourEvents(r, topic);
    const all = r.events.filter((e) => e.contract === state.contractId);
    if (evs.length !== 1 || all.length !== 1) return fail(r.step, `expected one ${topic} event, got ${all.map((e) => (e.topics as unknown[])[0]).join(', ') || 'none'}`);
    const e = evs[0]!;
    for (const k of ['reason', 'failures', 'next_retry_at']) if (!e.keys?.includes(k)) fail(r.step, `${topic} event has no ${k} key (keys ${e.keys?.join(', ')})`);
    if ((e.topics as unknown[])[1] !== String(r.id)) fail(r.step, `${topic} event topic id ${(e.topics as unknown[])[1]}, the step acted on ${r.id}`);
    const d = e.data as Record<string, unknown>;
    for (const [k, v] of Object.entries(want)) if (json(d[k]) !== json(v)) fail(r.step, `${topic}.${k} is ${json(d[k])}, expected ${json(v)}`);
  }

  for (const name of STEP_NAMES()) {
    const r = done(name);
    if (!r) {
      fail(name, 'not recorded (the run is incomplete)');
      continue;
    }
    if (r.status === 'NOT_PRODUCED') {
      fail(name, `not produced: ${r.reason}`);
      continue;
    }
    const close = unix(r.closeTime!);

    // Horizon: result, ledger, close time, source account.
    const tx = await horizonTx(r.hash!);
    if (tx.successful !== (r.status === 'SUCCESS')) fail(name, `Horizon successful=${tx.successful}, recorded ${r.status}`);
    if (tx.ledger !== r.ledger) fail(name, `Horizon ledger ${tx.ledger}, recorded ${r.ledger}`);
    if (tx.created_at !== r.closeTime) fail(name, `Horizon close time ${tx.created_at}, recorded ${r.closeTime}`);
    if (tx.source_account !== r.signer) fail(name, `Horizon source ${tx.source_account}, recorded ${r.signer}`);

    // RPC, inside its retention window: status, events, contract error.
    if (name !== 'deploy' && !name.endsWith('.offer') && name !== 'sub3.offer-closed') {
      const got = await rpcServer.getTransaction(r.hash!);
      if (got.status === 'NOT_FOUND') {
        if (r.ledger! >= got.oldestLedger) fail(name, `RPC does not know ${r.hash}`);
      } else {
        if (got.status !== r.status) fail(name, `RPC status ${got.status}, recorded ${r.status}`);
        if (json(eventsOf(got)) !== json(r.events)) fail(name, 'events decoded from RPC differ from the recorded events');
        if (r.status === 'FAILED' && contractErrorOf(got) !== r.contractError) fail(name, `RPC contract error ${contractErrorOf(got)}, recorded ${r.contractError}`);
      }
    }

    const sub = /^sub(\d)\./.exec(name)?.[1];
    const subAccount = sub ? a[`sub${sub}` as Role] : undefined;
    const signedBy = (role: Role) => {
      if (r.signer !== a[role]) fail(name, `signed by ${r.signer}, expected ${role} ${a[role]}`);
    };
    if (sub && name !== `sub${sub}.offer-closed` && r.id !== undefined && r.id !== Number(sub)) fail(name, `subscription id ${r.id}, expected ${sub}`);

    if (name === 'deploy') {
      signedBy('fee');
      const plan = (r.reads?.plan ?? {}) as Record<string, unknown>;
      const want = { amount: p.amount, grace: String(p.grace), interval: String(p.interval), merchant: p.merchant, retry_delays: p.retry_delays.map(String), token: p.token };
      if (json(plan) !== json(want)) fail(name, `plan() read ${json(plan)}, expected ${json(want)}`);
      const wasmSha = (r.detail?.wasmHash as string) ?? '';
      const committed = createHash('sha256').update(readFileSync(WASM_PATH)).digest('hex');
      if (wasmSha !== committed) fail(name, `WASM hash ${wasmSha}, the committed WASM is ${committed}`);
    } else if (name.endsWith('.subscribe')) {
      signedBy(`sub${sub}` as Role);
    } else if (name.endsWith('.approve') || name === 'sub2.revoke') {
      signedBy(`sub${sub}` as Role);
      const want = name === 'sub2.revoke' ? 0n : APPROVE_PERIODS * A;
      const ev = r.events.find((e) => e.contract === USDC_SAC && (e.topics as unknown[])[0] === 'approve');
      const t = (ev?.topics ?? []) as unknown[];
      const d = (ev?.data ?? []) as unknown[];
      if (!ev || t[1] !== subAccount || t[2] !== state.contractId || d[0] !== want.toString()) {
        fail(name, `expected an approve event ${subAccount} -> spender ${state.contractId} of ${format7(want)} USDC, got ${json(ev ?? null)}`);
      }
    } else if (name === 'sub1.charge' || name === 'sub2.charge' || name === 'sub3.charge' || name === 'sub4.charge') {
      signedBy('fee');
      expectEvent(r, 'charged', { state: 'Active', amount: A.toString(), reason: null, failures: 0, paid_until: String(close + p.interval), next_retry_at: String(close + p.interval) });
      const changes = (await horizonOps(r.hash!)).flatMap((o) => o.asset_balance_changes ?? []);
      const ok = changes.length === 1 && changes[0]!.from === subAccount && changes[0]!.to === a.merchant && changes[0]!.amount === format7(A) && changes[0]!.asset_issuer === USDC_ISSUER;
      if (!ok) fail(name, `expected exactly one ${format7(A)} USDC transfer ${subAccount} -> ${a.merchant} (contract balance unchanged), Horizon shows ${json(changes)}`);
    } else if (/^sub1\.past-due-\d$/.test(name)) {
      signedBy('fee');
      const k = Number(name.slice(-1));
      const next = k <= p.retry_delays.length ? String(close + p.retry_delays[k - 1]!) : null;
      expectEvent(r, 'charge_failed', { state: 'PastDue', reason: 'InsufficientBalance', failures: k, next_retry_at: next, token_error: null });
      if (k > 1) {
        const prev = done(`sub1.past-due-${k - 1}`);
        const s = prev?.closeTime ? close - unix(prev.closeTime) : NaN;
        const target = p.retry_delays[k - 2]!;
        if (!(s >= target && s < target + 60)) fail(name, `spacing from past-due-${k - 1} is ${s} s, expected [${target}, ${target + 60})`);
      }
      if ((await horizonOps(r.hash!)).some((o) => o.asset_balance_changes?.length)) fail(name, 'a recorded failure moved funds');
    } else if (name === 'sub2.charge-failed' || name === 'sub3.charge-failed') {
      signedBy('fee');
      const reason = name === 'sub2.charge-failed' ? 'AllowanceUnavailable' : 'TransferFailed';
      expectEvent(r, 'charge_failed', { state: 'PastDue', reason, failures: 1, next_retry_at: String(close + p.retry_delays[0]!), token_error: reason === 'TransferFailed' ? 10 : null });
      if ((await horizonOps(r.hash!)).some((o) => o.asset_balance_changes?.length)) fail(name, 'a recorded failure moved funds');
    } else if (name === 'sub3.offer' || name === 'sub3.offer-closed') {
      signedBy('sub3');
      const ops = await horizonOps(r.hash!);
      const op = ops.find((o) => o.type === 'manage_sell_offer' && o.selling_asset_code === 'USDC');
      if (!op) fail(name, 'no manage_sell_offer selling USDC in the transaction');
      else if (name === 'sub3.offer-closed' && Number(op.amount) !== 0) fail(name, `offer amount ${op.amount}, closing it needs 0`);
    } else if (name === 'sub4.cancel') {
      signedBy('sub4');
      expectEvent(r, 'canceled', { state: 'Canceled', reason: 'BySubscriber', failures: 0, next_retry_at: null });
    } else if (name === 'sub1.sweep') {
      signedBy('fee');
      expectEvent(r, 'canceled', { state: 'Canceled', reason: 'InsufficientBalance', failures: 4, next_retry_at: null });
    } else if (name === 'refuse.too-early' || name === 'refuse.after-canceled') {
      signedBy('fee');
      const want = name === 'refuse.too-early' ? 2 : 3;
      if (r.status !== 'FAILED' || r.contractError !== want) fail(name, `expected FAILED with Error(Contract, #${want}), recorded ${r.status} ${r.contractError ?? ''}`);
      if (r.events.length) fail(name, 'a refusal emitted events');
    }
  }

  const checked = STEP_NAMES().filter((n) => done(n)).length;
  for (const pr of problems) console.error(`subscription: FAIL ${pr}`);
  if (problems.length) {
    console.error(`subscription: ${statePath}: ${problems.length} problem(s) in ${checked} recorded step(s)`);
    return 1;
  }
  console.log(`subscription: ${statePath}: all ${checked} steps verified on Horizon and on RPC where it still holds them`);
  return 0;
}

// --- main -------------------------------------------------------------------------------------

function initialState(): RunState {
  if (mode === 'rehearsal') {
    return {
      instance: 'rehearsal',
      contractId: '',
      plan: { merchant: accountsJson.ci!.merchant!, token: USDC_SAC, amount: String(USDC), ...PLANS.rehearsal },
      accounts: { merchant: accountsJson.ci!.merchant!, fee: accountsJson.evidence!.fee!, sub1: '', sub2: '', sub3: '', sub4: '' },
      steps: [],
    };
  }
  const d = evidenceDeployment();
  const e = accountsJson.evidence!;
  return {
    instance: 'evidence',
    contractId: d.contractId,
    plan: d.plan,
    accounts: { merchant: e.merchant!, fee: e.fee!, sub1: e.sub1!, sub2: e.sub2!, sub3: e.sub3!, sub4: e.sub4! },
    steps: [],
  };
}

function useClient(): void {
  client = new Client({ contractId: state.contractId, networkPassphrase: NETWORK_PASSPHRASE, rpcUrl: RPC_URL });
}

if (flag('--check-start')) {
  state = initialState();
  useClient();
  const failures = await startChecks();
  if (failures.length) {
    console.error(`subscription: ${failures.length} start check(s) failed`);
    process.exit(2);
  }
  console.log('subscription: every start check passed');
  process.exit(0);
}

if (readOnly) {
  const s = readState();
  if (!s) {
    console.error(`subscription: no run recorded in ${statePath}`);
    process.exit(1);
  }
  state = s;
  useClient();
  if (flag('--report')) report();
  if (flag('--verify')) process.exit(await verify());
  process.exit(0);
}

// A run.
if (flag('--redeploy')) {
  execFileSync(process.execPath, [join(import.meta.dirname, 'deploy.ts'), 'evidence', '--redeploy'], { stdio: 'inherit' });
  if (existsSync(CANONICAL_RUN)) {
    const dir = join(dirname(CANONICAL_RUN), `pre-reset-${new Date().toISOString().slice(0, 10)}`);
    mkdirSync(dir, { recursive: true });
    renameSync(CANONICAL_RUN, join(dir, 'subscription.json'));
    log(`moved the previous run to ${join(dir, 'subscription.json')}`);
  }
}
if (flag('--fresh') && existsSync(statePath)) {
  const aside = statePath.replace(/\.json$/, `-${Date.now()}.json`);
  renameSync(statePath, aside);
  log(`moved the previous rehearsal state to ${aside}`);
}

state = readState() ?? initialState();
if (mode === 'evidence' && state.contractId !== evidenceDeployment().contractId) {
  console.error(`subscription: ${statePath} is a run on ${state.contractId}, but the evidence instance is ${evidenceDeployment().contractId}; move the old run aside (plan 7.7) or use --redeploy`);
  process.exit(2);
}
if (state.contractId) useClient();

const defs = stepDefs();
if (defs.every((d) => done(d.name))) {
  console.error(`subscription: the ${mode} run in ${statePath} is complete; it is never run twice (--report and --verify read it${mode === 'rehearsal' ? '; --fresh starts a new rehearsal' : ''})`);
  process.exit(2);
}

signers.set('fee', evidenceSigner('fee', 'TEZGAH_EV_FEE_SECRET'));
if (mode === 'rehearsal') {
  const keys = rehearsalKeys();
  for (const n of [1, 2, 3, 4] as const) {
    signers.set(`sub${n}`, keys[n]);
    state.accounts[`sub${n}`] = keys[n].publicKey();
  }
  mkdirSync(scratchDir(), { recursive: true });
  writeFileSync(join(scratchDir(), 'accounts.json'), json(state.accounts) + '\n');
} else {
  for (const n of [1, 2, 3, 4] as const) signers.set(`sub${n}`, evidenceSigner(`sub${n}`, `TEZGAH_EV_SUB${n}_SECRET`));
}

const started = state.steps.some((s) => s.step !== 'deploy') || state.pending !== undefined;
if (!started) {
  if (mode === 'rehearsal') {
    await fundRehearsalAccounts();
    if (!done('deploy')) {
      state.steps.push(await deployRehearsal());
      save();
    }
  }
  const failures = await startChecks();
  if (failures.length) {
    console.error(`subscription: ${failures.length} start check(s) failed; nothing was sent`);
    process.exit(2);
  }
} else {
  log(`resuming: ${state.steps.length} step(s) recorded${state.pending ? `, ${state.pending.step} in flight (${state.pending.hash})` : ''}`);
}

try {
  await schedule(defs);
} catch (e) {
  save();
  console.error(`subscription: stopped: ${(e as Error).message}`);
  console.error('subscription: run the same command again to resume');
  process.exit(1);
}
log('all steps recorded');
report();
