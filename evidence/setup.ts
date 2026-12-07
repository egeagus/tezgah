// Creates and funds every testnet account of plan section 8, idempotently.
//
//   node evidence/setup.ts           create what is missing, then print the status table
//   node evidence/setup.ts --check   change nothing; print the table and exit 1 on any gap
//
// For each role: a key is generated only if its secret file does not hold one yet, friendbot funds
// the account only if it does not exist, the USDC trustline is added only where the role needs one
// and lacks it, and USDC is bought from the testnet AMM only up to the role's target. A second run
// therefore creates nothing.
//
// Secrets go to $TEZGAH_SECRETS_DIR/{evidence,ci,local-ci}.env (directory 700, files 600) and never
// to the repository or the terminal: this script prints public keys only. The secret files are the
// source of truth here, read directly rather than from the environment, because this script is the
// one that writes them. Other lines in those files (TEZGAH_TEST_CONTRACT, written later by
// evidence/deploy.ts) are kept as they are. Public keys go to evidence/accounts.json (committed).

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Keypair } from '@stellar/stellar-sdk';
import {
  buyUsdc,
  ensureTrustline,
  format7,
  friendbot,
  loadAccount,
  usdcBalance,
  USDC_ISSUER,
} from '../tests/lib/testnet.ts';

const USDC = 10_000_000n;

interface Role {
  set: 'evidence' | 'ci' | 'local';
  role: string;
  file: 'evidence.env' | 'ci.env' | 'local-ci.env';
  key: string;
  trustline: boolean;
  // USDC (stroops) the account must hold at least; 0n for a role that only receives or holds none.
  target: bigint;
}

// Plan section 8, table and key names (F-34). The ci-merchant's secret lives only in evidence.env,
// never with the CI secrets; CI and local runs get its public key as TEZGAH_TEST_MERCHANT.
const ROLES: Role[] = [
  { set: 'evidence', role: 'merchant', file: 'evidence.env', key: 'TEZGAH_EV_MERCHANT_SECRET', trustline: true, target: 0n },
  { set: 'evidence', role: 'customer', file: 'evidence.env', key: 'TEZGAH_EV_CUSTOMER_SECRET', trustline: true, target: 200n * USDC },
  { set: 'evidence', role: 'fee', file: 'evidence.env', key: 'TEZGAH_EV_FEE_SECRET', trustline: false, target: 0n },
  { set: 'evidence', role: 'sub1', file: 'evidence.env', key: 'TEZGAH_EV_SUB1_SECRET', trustline: true, target: 1n * USDC },
  { set: 'evidence', role: 'sub2', file: 'evidence.env', key: 'TEZGAH_EV_SUB2_SECRET', trustline: true, target: 2n * USDC },
  { set: 'evidence', role: 'sub3', file: 'evidence.env', key: 'TEZGAH_EV_SUB3_SECRET', trustline: true, target: 2n * USDC },
  { set: 'evidence', role: 'sub4', file: 'evidence.env', key: 'TEZGAH_EV_SUB4_SECRET', trustline: true, target: 2n * USDC },
  { set: 'ci', role: 'merchant', file: 'evidence.env', key: 'TEZGAH_EV_CI_MERCHANT_SECRET', trustline: true, target: 0n },
  { set: 'ci', role: 'customer', file: 'ci.env', key: 'TEZGAH_TEST_CUSTOMER_SECRET', trustline: true, target: 20n * USDC },
  { set: 'ci', role: 'subscriber', file: 'ci.env', key: 'TEZGAH_TEST_SUBSCRIBER_SECRET', trustline: true, target: 20n * USDC },
  { set: 'ci', role: 'fee', file: 'ci.env', key: 'TEZGAH_TEST_FEE_SECRET', trustline: false, target: 0n },
  { set: 'local', role: 'customer', file: 'local-ci.env', key: 'TEZGAH_TEST_CUSTOMER_SECRET', trustline: true, target: 50n * USDC },
  { set: 'local', role: 'subscriber', file: 'local-ci.env', key: 'TEZGAH_TEST_SUBSCRIBER_SECRET', trustline: true, target: 20n * USDC },
  { set: 'local', role: 'fee', file: 'local-ci.env', key: 'TEZGAH_TEST_FEE_SECRET', trustline: false, target: 0n },
];

const FILES = ['evidence.env', 'ci.env', 'local-ci.env'] as const;
const ACCOUNTS_JSON = join(import.meta.dirname, 'accounts.json');

const check = process.argv.includes('--check');
const dir = process.env.TEZGAH_SECRETS_DIR ?? '';
if (!dir) {
  console.error('setup: TEZGAH_SECRETS_DIR is not set (source ~/.tezgah/env.sh first)');
  process.exit(1);
}

// KEY=value lines, read without ever printing a value. Lines that are not KEY=value are kept.
type EnvFile = { lines: string[]; values: Map<string, string> };

function readEnv(file: string): EnvFile {
  const path = join(dir, file);
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter((l, i, all) => l !== '' || i < all.length - 1) : [];
  const values = new Map<string, string>();
  for (const line of lines) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line);
    if (m) values.set(m[1]!, m[2]!);
  }
  return { lines, values };
}

function setEnv(env: EnvFile, key: string, value: string): boolean {
  if (env.values.get(key) === value) return false;
  const i = env.lines.findIndex((l) => l.startsWith(`${key}=`));
  if (i >= 0) env.lines[i] = `${key}=${value}`;
  else env.lines.push(`${key}=${value}`);
  env.values.set(key, value);
  return true;
}

// Written to a temporary file with mode 600 and renamed over the old one, so a crash never leaves
// a half-written secret file and the file is never readable by others, not even for a moment.
function writeEnv(file: string, env: EnvFile): void {
  const path = join(dir, file);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, env.lines.join('\n') + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

const envs = Object.fromEntries(FILES.map((f) => [f, readEnv(f)])) as Record<(typeof FILES)[number], EnvFile>;
const gaps: string[] = [];

// 1. Keys. Generated only where the secret file has none; all secret files are written before any
// network call, so a failure later on never loses a key that already has funds behind it.
const keypairs = new Map<Role, Keypair>();
const changed = new Set<(typeof FILES)[number]>();
for (const r of ROLES) {
  const secret = envs[r.file].values.get(r.key);
  if (secret) {
    keypairs.set(r, Keypair.fromSecret(secret));
  } else if (check) {
    gaps.push(`${r.set}/${r.role}: no ${r.key} in ${r.file}`);
  } else {
    const kp = Keypair.random();
    setEnv(envs[r.file], r.key, kp.secret());
    keypairs.set(r, kp);
    changed.add(r.file);
  }
}

const ciMerchant = ROLES.find((r) => r.set === 'ci' && r.role === 'merchant')!;
const ciMerchantKey = keypairs.get(ciMerchant)?.publicKey();
for (const f of ['ci.env', 'local-ci.env'] as const) {
  if (!ciMerchantKey) continue;
  if (check) {
    if (envs[f].values.get('TEZGAH_TEST_MERCHANT') !== ciMerchantKey) {
      gaps.push(`${f}: TEZGAH_TEST_MERCHANT is not the ci merchant's public key`);
    }
  } else if (setEnv(envs[f], 'TEZGAH_TEST_MERCHANT', ciMerchantKey)) {
    changed.add(f);
  }
}

if (!check) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const f of FILES) {
    if (changed.has(f) || !existsSync(join(dir, f))) writeEnv(f, envs[f]);
    else chmodSync(join(dir, f), 0o600);
  }
}

// 2. Public keys, committed.
const accounts: Record<string, Record<string, string>> = { evidence: {}, ci: {}, local: {} };
for (const r of ROLES) {
  const kp = keypairs.get(r);
  if (kp) accounts[r.set]![r.role] = kp.publicKey();
}
const accountsText = JSON.stringify(accounts, null, 2) + '\n';
const committed = existsSync(ACCOUNTS_JSON) ? readFileSync(ACCOUNTS_JSON, 'utf8') : '';
if (check) {
  if (committed !== accountsText) gaps.push('evidence/accounts.json does not match the public keys of the secret files');
} else if (committed !== accountsText) {
  writeFileSync(ACCOUNTS_JSON, accountsText);
}

// 3. Accounts on testnet, one role at a time.
const rows: string[][] = [];
let actions = 0;
for (const r of ROLES) {
  const kp = keypairs.get(r);
  const name = `${r.set}/${r.role}`;
  if (!kp) {
    rows.push([name, '-', 'no key', '-', '-', format7(r.target), 'GAP']);
    continue;
  }
  const g = kp.publicKey();
  const done: string[] = [];

  let account = await loadAccount(g);
  if (!account && !check) {
    await friendbot(g);
    done.push('funded');
    account = await loadAccount(g);
  }
  if (!account) {
    gaps.push(`${name}: account ${g} does not exist on testnet`);
    rows.push([name, g, 'no', '-', '-', format7(r.target), 'GAP']);
    continue;
  }

  let hasLine = account.balances.some(
    (b) => 'asset_code' in b && b.asset_code === 'USDC' && b.asset_issuer === USDC_ISSUER,
  );
  if (r.trustline && !hasLine && !check) {
    await ensureTrustline(kp);
    done.push('trustline');
    hasLine = true;
  }

  let balance: bigint | null = hasLine ? await usdcBalance(g) : null;
  if (r.trustline && balance !== null && balance < r.target && !check) {
    const shortfall = r.target - balance;
    await buyUsdc(kp, shortfall);
    done.push(`bought ${format7(shortfall)}`);
    balance = await usdcBalance(g);
  }

  const problems: string[] = [];
  if (r.trustline && !hasLine) problems.push('USDC trustline missing');
  // A fee account must not be able to hold or receive the plan's asset at all (plan 6.4 step 2).
  if (!r.trustline && hasLine) problems.push('has a USDC trustline but must have none');
  if (r.trustline && (balance ?? 0n) < r.target) problems.push(`USDC below target ${format7(r.target)}`);
  for (const p of problems) gaps.push(`${name}: ${p}`);

  actions += done.length;
  rows.push([
    name,
    g,
    'yes',
    `${hasLine ? 'yes' : 'no'} (want ${r.trustline ? 'yes' : 'no'})`,
    balance === null ? '-' : format7(balance),
    format7(r.target),
    problems.length ? 'GAP' : done.length ? done.join(', ') : 'ok',
  ]);
}

const header = ['role', 'account', 'exists', 'USDC trustline', 'USDC', 'target', check ? 'status' : 'action'];
const widths = header.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i]!.length)));
for (const row of [header, ...rows]) console.log(row.map((c, i) => c.padEnd(widths[i]!)).join('  ').trimEnd());

if (gaps.length) {
  for (const g of gaps) console.error(`setup: GAP ${g}`);
  process.exit(1);
}
console.log(check ? 'setup --check: every account exists and is funded as plan section 8 says' : `setup: ${actions} action(s) taken`);
