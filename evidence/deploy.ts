// Deploys the committed subscription WASM to testnet with the plan of plan section 5.2, once per
// instance, and verifies what is deployed.
//
//   node evidence/deploy.ts evidence|ci              deploy if evidence/deployments.json has no entry
//                                                     for that instance; otherwise deploy nothing and
//                                                     verify the existing entry
//   node evidence/deploy.ts evidence|ci --redeploy   deploy a new instance and replace the entry
//
// `evidence` is the instance the failure run and the bindings use (merchant = evidence merchant);
// `ci` is the separate instance CI and local test runs use (merchant = ci merchant; plan D-37).
// The evidence `fee` account signs the upload and the create (plan D-30); it is the only secret
// read (TEZGAH_EV_FEE_SECRET) and only when deploying. Merchants come from evidence/accounts.json.
//
// Every run, deploying or not, checks the entry: the recorded WASM hash is the committed WASM's
// SHA-256, both transactions succeeded on Horizon, a simulated plan() returns exactly the 5.2 plan,
// and `stellar contract fetch` returns the committed WASM byte for byte. Any failed check exits 1.
//
// After a `ci` run the line TEZGAH_TEST_CONTRACT=<ci contract id> is set in
// $TEZGAH_SECRETS_DIR/local-ci.env and ci.env (an existing line is replaced, other lines are kept,
// the files stay mode 600; plan F-19). The contract id is public; no secret is ever printed.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import type { Keypair, xdr } from '@stellar/stellar-sdk';
import { EXPLORER, NETWORK_PASSPHRASE, USDC_SAC, horizonTx, keypairFromEnv, rpcServer } from '../tests/lib/testnet.ts';

type Kind = 'evidence' | 'ci';

// Plan section 5.2 as stored in deployments.json: amount in stroops as a string (an i128 does not
// fit a JSON number in general), the u64 fields in seconds.
interface PlanJson {
  merchant: string;
  token: string;
  amount: string;
  interval: number;
  retry_delays: number[];
  grace: number;
}

interface Deployment {
  contractId: string;
  wasmHash: string;
  uploadTx: string;
  deployTx: string;
  plan: PlanJson;
}

type Deployments = Partial<Record<Kind, Deployment>>;

const ROOT = join(import.meta.dirname, '..');
const WASM_PATH = join(ROOT, 'packages/subscription/wasm/tezgah_subscription.wasm');
const DEPLOYMENTS_JSON = join(import.meta.dirname, 'deployments.json');
const ACCOUNTS_JSON = join(import.meta.dirname, 'accounts.json');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const args = process.argv.slice(2);
const kind = args.find((a) => !a.startsWith('--'));
const redeploy = args.includes('--redeploy');
const unknown = args.filter((a) => a.startsWith('--') && a !== '--redeploy');
if ((kind !== 'evidence' && kind !== 'ci') || unknown.length || args.filter((a) => !a.startsWith('--')).length !== 1) {
  console.error('usage: node evidence/deploy.ts <evidence|ci> [--redeploy]');
  process.exit(2);
}

const accounts = JSON.parse(readFileSync(ACCOUNTS_JSON, 'utf8')) as Record<Kind, Record<string, string>>;
const merchant = accounts[kind].merchant;
if (!merchant) {
  console.error(`deploy: evidence/accounts.json has no ${kind} merchant (run node evidence/setup.ts first)`);
  process.exit(1);
}

const expectedPlan: PlanJson = {
  merchant,
  token: USDC_SAC,
  amount: '10000000',
  interval: 300,
  retry_delays: [300, 600, 1200],
  grace: 300,
};

const wasm = readFileSync(WASM_PATH);
const wasmSha = sha256(wasm);

function readDeployments(): Deployments {
  return existsSync(DEPLOYMENTS_JSON) ? (JSON.parse(readFileSync(DEPLOYMENTS_JSON, 'utf8')) as Deployments) : {};
}

function writeDeployments(d: Deployments): void {
  const ordered: Deployments = {};
  if (d.evidence) ordered.evidence = d.evidence;
  if (d.ci) ordered.ci = d.ci;
  writeFileSync(DEPLOYMENTS_JSON, JSON.stringify(ordered, null, 2) + '\n');
}

// Prepares (simulates), signs, sends and polls one host-function operation. Returns the hash and
// the host function's return value; a simulation failure throws before anything is sent.
async function submit(signer: Keypair, op: xdr.Operation): Promise<{ hash: string; returnValue: xdr.ScVal }> {
  const source = await rpcServer.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await rpcServer.sendTransaction(prepared);
  if (sent.status !== 'PENDING') {
    const detail = sent.errorResult ? ` (TransactionResult ${sent.errorResult.toXdr('base64')})` : '';
    throw new Error(`sendTransaction ${sent.hash}: ${sent.status}${detail}`);
  }
  for (let i = 0; i < 60; i++) {
    const res = await rpcServer.getTransaction(sent.hash);
    if (res.status === 'SUCCESS') {
      if (!res.returnValue) throw new Error(`${sent.hash} succeeded without a return value`);
      return { hash: sent.hash, returnValue: res.returnValue };
    }
    if (res.status === 'FAILED') throw new Error(`${sent.hash} landed FAILED`);
    await sleep(1_000);
  }
  throw new Error(`getTransaction ${sent.hash}: still NOT_FOUND after 60 s`);
}

async function deploy(): Promise<Deployment> {
  const fee = keypairFromEnv('TEZGAH_EV_FEE_SECRET');
  const upload = await submit(fee, Operation.uploadContractWasm({ wasm }));
  const uploadedHash = Buffer.from(scValToNative(upload.returnValue) as Uint8Array).toString('hex');
  if (uploadedHash !== wasmSha) {
    throw new Error(`upload ${upload.hash} returned WASM hash ${uploadedHash}, the committed WASM is ${wasmSha}`);
  }
  console.log(`deploy: uploaded WASM ${wasmSha} in ${upload.hash}`);

  const p = expectedPlan;
  const create = await submit(
    fee,
    Operation.createCustomContract({
      address: new Address(fee.publicKey()),
      wasmHash: Buffer.from(wasmSha, 'hex'),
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
  const contractId = Address.fromScVal(create.returnValue).toString();
  console.log(`deploy: created ${contractId} in ${create.hash}`);
  return { contractId, wasmHash: wasmSha, uploadTx: upload.hash, deployTx: create.hash, plan: p };
}

// plan() by simulation; nothing is sent, so the source only has to be a well-formed account.
async function onChainPlan(contractId: string): Promise<PlanJson> {
  const tx = new TransactionBuilder(new Account(accounts.evidence.fee!, '0'), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(contractId).call('plan'))
    .setTimeout(60)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`plan() on ${contractId}: simulation failed${'error' in sim ? `: ${sim.error}` : ''}`);
  }
  const v = scValToNative(sim.result.retval) as {
    merchant: string;
    token: string;
    amount: bigint;
    interval: bigint;
    retry_delays: bigint[];
    grace: bigint;
  };
  return {
    merchant: v.merchant,
    token: v.token,
    amount: v.amount.toString(),
    interval: Number(v.interval),
    retry_delays: v.retry_delays.map(Number),
    grace: Number(v.grace),
  };
}

// The deployed code as `stellar contract fetch` returns it (stellar-cli on PATH; source ~/.tezgah/env.sh).
function fetchedWasmSha(contractId: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'tezgah-deploy-'));
  try {
    const out = join(dir, 'fetched.wasm');
    execFileSync('stellar', ['contract', 'fetch', '--id', contractId, '--network', 'testnet', '--out-file', out], {
      stdio: ['ignore', 'ignore', 'inherit'],
    });
    return sha256(readFileSync(out));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function verify(d: Deployment): Promise<string[]> {
  const failures: string[] = [];
  const check = (ok: boolean, what: string) => {
    console.log(`deploy: ${ok ? 'ok  ' : 'FAIL'} ${what}`);
    if (!ok) failures.push(what);
  };
  const same = (a: PlanJson, b: PlanJson) => JSON.stringify(a) === JSON.stringify(b);

  check(d.wasmHash === wasmSha, `recorded WASM hash is the committed WASM's SHA-256 ${wasmSha}`);
  check(same(d.plan, expectedPlan), `recorded plan is the plan of section 5.2 with merchant ${merchant}`);
  for (const [name, hash] of [['upload', d.uploadTx], ['deploy', d.deployTx]] as const) {
    const tx = await horizonTx(hash);
    check(tx.successful === true, `${name} transaction ${hash} succeeded on Horizon (ledger ${tx.ledger})`);
  }
  const onChain = await onChainPlan(d.contractId);
  check(same(onChain, expectedPlan), `simulated plan() returns ${JSON.stringify(onChain)}`);
  const fetched = fetchedWasmSha(d.contractId);
  check(fetched === wasmSha, `stellar contract fetch returns WASM with SHA-256 ${fetched}`);
  return failures;
}

// Sets TEZGAH_TEST_CONTRACT in one secret file without printing any value. Other lines are kept;
// the file is rewritten through a mode-600 temporary file and a rename, as evidence/setup.ts does.
function setTestContract(file: string, contractId: string): void {
  const dir = process.env.TEZGAH_SECRETS_DIR ?? '';
  if (!dir) throw new Error('TEZGAH_SECRETS_DIR is not set (source ~/.tezgah/env.sh first)');
  const path = join(dir, file);
  if (!existsSync(path)) throw new Error(`${path} does not exist (run node evidence/setup.ts first)`);
  const lines = readFileSync(path, 'utf8').split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);
  const line = `TEZGAH_TEST_CONTRACT=${contractId}`;
  const i = lines.findIndex((l) => l.startsWith('TEZGAH_TEST_CONTRACT='));
  if (i >= 0 && lines[i] === line) {
    chmodSync(path, 0o600);
    console.log(`deploy: ${file} already has TEZGAH_TEST_CONTRACT=${contractId}`);
    return;
  }
  if (i >= 0) lines[i] = line;
  else lines.push(line);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, lines.join('\n') + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
  console.log(`deploy: set TEZGAH_TEST_CONTRACT=${contractId} in ${file}`);
}

const deployments = readDeployments();
let entry = deployments[kind];
if (entry && !redeploy) {
  console.log(`deploy: ${kind} is already deployed at ${entry.contractId}; verifying, not redeploying`);
} else {
  entry = await deploy();
  deployments[kind] = entry;
  writeDeployments(deployments);
  console.log(`deploy: recorded ${kind} in evidence/deployments.json`);
}

const failures = await verify(entry);
console.log(`deploy: ${EXPLORER}/contract/${entry.contractId}`);
console.log(`deploy: ${EXPLORER}/tx/${entry.uploadTx}`);
console.log(`deploy: ${EXPLORER}/tx/${entry.deployTx}`);
if (failures.length) {
  console.error(`deploy: ${kind} FAILED ${failures.length} check(s)`);
  process.exit(1);
}
if (kind === 'ci') {
  for (const f of ['local-ci.env', 'ci.env']) setTestContract(f, entry.contractId);
}
console.log(`deploy: ${kind} verified`);
