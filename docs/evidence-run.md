# Running the evidence scripts

`evidence/` holds the scripts that produce every scripted testnet transaction in
[EVIDENCE.md](../EVIDENCE.md), and the records they write. This page says how to run them end to end,
how to check what they recorded, what to do after a testnet reset, and how long runs are started and
stopped.

The scripts sign with builder-owned, throwaway testnet accounts. They live outside `packages/` and are
never published; `no-signing-in-published-artifact` proves that on every build
([guards.md](guards.md)).

| Script | What it does | Writes (committed unless noted) |
|---|---|---|
| `evidence/setup.ts` | Creates and funds every testnet account, idempotently | `evidence/accounts.json` (public keys); secret files outside the repository |
| `evidence/deploy.ts` | Deploys the committed WASM as the evidence or the CI instance, and verifies a deployment | `evidence/deployments.json`; the `TEZGAH_TEST_CONTRACT` line of the local secret files |
| `evidence/subscription.ts` | The Deliverable 3 failure run, restartable, plus a rehearsal mode | `evidence/runs/subscription.json`; rehearsal state in `$SCRATCH/rehearsal/` (not committed) |
| `evidence/pay.ts` | Pays a counter order from its SEP-7 request, the way a wallet would | `evidence/runs/counter.json`; `--as local` records in `$SCRATCH/pay-local.json` (not committed) |

The shared testnet helpers (Horizon, RPC, USDC, AMM purchases, submission with retries) are in
`tests/lib/testnet.ts`.

## Before you start

Every shell that runs a script starts with the same prelude. On the builder's machine:

```bash
nvm use 24                                                    # Node 24 (.nvmrc); pnpm comes from "packageManager"
export PATH="$HOME/.local/opt/stellar-cli-30.0.1:$PATH"       # stellar-cli 30.0.1
export TEZGAH_SECRETS_DIR="$HOME/.tezgah/secrets"            # outside the repository; directory 700, files 600
export SCRATCH="$HOME/.tezgah/lab/build"                      # rehearsal state and local pay records
cd /path/to/tezgah
```

- **Node 24.** The scripts are TypeScript run directly by Node's type stripping
  (`node evidence/<x>.ts`); there is no compile step for them.
- **Build first.** The scripts import `@tezgah/core` and `@tezgah/subscription` from the workspace,
  and both resolve to their `dist/`, which is not committed:

  ```bash
  pnpm install --frozen-lockfile
  pnpm build
  ```

- **stellar-cli 30.0.1** on `PATH`: `deploy.ts` uses `stellar contract fetch` to compare the
  deployed WASM with the committed one.
- **`SCRATCH`** is needed only by `subscription.ts --rehearsal` and `pay.ts --as local`.
- **`pbpaste`** (macOS) is used by `pay.ts` when no request is given on the command line.

## Secrets

Secrets live only in `$TEZGAH_SECRETS_DIR`, as `KEY=value` lines, never in the repository, never on a
command line and never in a log: the scripts print public keys, hashes and links only. GitHub Actions
holds a copy of the CI set, entered from `ci.env` by the repository owner.

| File | Keys | Written by | Read by |
|---|---|---|---|
| `evidence.env` | `TEZGAH_EV_MERCHANT_SECRET`, `TEZGAH_EV_CUSTOMER_SECRET`, `TEZGAH_EV_FEE_SECRET`, `TEZGAH_EV_SUB1_SECRET` … `TEZGAH_EV_SUB4_SECRET`, `TEZGAH_EV_CI_MERCHANT_SECRET` | `setup.ts` | `setup.ts`; from the environment: `deploy.ts`, `pay.ts`, `subscription.ts` |
| `ci.env` | `TEZGAH_TEST_CUSTOMER_SECRET`, `TEZGAH_TEST_SUBSCRIBER_SECRET`, `TEZGAH_TEST_FEE_SECRET`, `TEZGAH_TEST_MERCHANT`, `TEZGAH_TEST_CONTRACT` | `setup.ts`; `TEZGAH_TEST_CONTRACT` by `deploy.ts ci` | the owner, for the GitHub secrets and variables |
| `local-ci.env` | the same five names, with the local accounts and the CI merchant and contract | `setup.ts`; `TEZGAH_TEST_CONTRACT` by `deploy.ts ci` | `tests/*.test.ts`, `pay.ts --as local` |
| `rehearsal.env` | `TEZGAH_RH_SUB1_SECRET` … `TEZGAH_RH_SUB4_SECRET` | `subscription.ts --rehearsal` | `subscription.ts --rehearsal` |

`setup.ts` and the rehearsal read and write their files directly. Every other script reads the
environment, so load a file first:

```bash
set -a; source "$TEZGAH_SECRETS_DIR/evidence.env"; set +a      # deploy.ts, subscription.ts, pay.ts
set -a; source "$TEZGAH_SECRETS_DIR/local-ci.env"; set +a      # tests, pay.ts --as local
```

The accounts form three separate sets, so CI, local runs and the evidence run never race on sequence
numbers or allowances, and the evidence instance's history holds only the evidence run. Public keys
are in `evidence/accounts.json`.

| Set | Accounts |
|---|---|
| evidence | `merchant` (the demo's default merchant; signs only its own trustline at setup), `customer`, `fee` (no USDC trustline; signs charges, the sweep, the refusals and both deployments), `sub1` (exactly 1 USDC at the start of the run), `sub2`, `sub3`, `sub4` |
| ci | `merchant` (its secret is only in `evidence.env`, never in CI), `customer`, `subscriber`, `fee` (no USDC trustline) |
| local | `customer`, `subscriber`, `fee` (no USDC trustline); the CI merchant and CI instance are reused |

USDC comes from the testnet XLM/USDC AMM: each account buys its own with a path payment, so no faucet
captcha is involved.

## Order of a full run

1. **Accounts.**

   ```bash
   node evidence/setup.ts            # creates what is missing, prints the status table
   node evidence/setup.ts --check    # changes nothing; exits 1 on any gap
   ```

   A key is generated only when its secret file does not hold one, friendbot funds only accounts
   that do not exist, and USDC is bought only up to each role's target. A second run creates nothing.

2. **Contract instances.**

   ```bash
   set -a; source "$TEZGAH_SECRETS_DIR/evidence.env"; set +a
   node evidence/deploy.ts evidence && node evidence/deploy.ts ci
   ```

   Each call deploys only when `evidence/deployments.json` has no entry for that instance; with an
   entry it deploys nothing and verifies it: the recorded WASM hash is the committed WASM's SHA-256,
   both transactions succeeded on Horizon, a simulated `plan()` returns the expected plan, and
   `stellar contract fetch` returns the committed WASM byte for byte. `deploy.ts ci` then sets
   `TEZGAH_TEST_CONTRACT` in `local-ci.env` and `ci.env`. `--redeploy` deploys a new instance and
   replaces the entry.

3. **Bindings.** `@tezgah/subscription`'s TypeScript bindings are generated from the deployed
   evidence instance, then built:

   ```bash
   TEZGAH_EVIDENCE_CONTRACT=$(node -p "require('./evidence/deployments.json').evidence.contractId") \
     pnpm --filter @tezgah/subscription run bindings
   pnpm build
   ```

Steps 4 to 6 run in the same shell, with `evidence.env` still loaded.

4. **Rehearsal (optional, about 10 minutes).** The whole failure run on a throwaway instance with a
   60-second interval (delays 60, 120, 240 s; grace 60 s) and throwaway subscribers `rh-sub1..4`, so
   the evidence accounts are never touched:

   ```bash
   node evidence/subscription.ts --rehearsal
   node evidence/subscription.ts --rehearsal --report && node evidence/subscription.ts --rehearsal --verify
   ```

   `--rehearsal --fresh` moves an old rehearsal state aside and starts over on a new instance.

5. **The canonical failure run (about 45 minutes).** Check the start conditions, then start it in the
   background ([logs and PIDs](#logs-and-pids)):

   ```bash
   node evidence/subscription.ts --check-start
   ```

   The start checks: `sub1` holds exactly `1.0000000` USDC, `sub2` to `sub4` hold at least 2, `sub3`
   has no open offer, and `get(1)` on the evidence instance is `NotFound`. Nothing is sent unless they
   pass (exit 2). They stop passing once the run has begun, so the canonical run cannot be run twice.

   The run: `sub1` subscribes, approves 12 periods, is charged, gets a `TooEarly` refusal landed as a
   failed transaction, then four failed charges spaced 5, 10 and 20 minutes apart, the `sweep` that
   writes `Canceled`, and a charge after `Canceled` landed as a failed transaction. `sub2` revokes its
   allowance (`AllowanceUnavailable`), `sub3` locks its USDC in a resting sell offer (`TransferFailed`,
   token error 10), `sub4` cancels after a successful charge (`BySubscriber`, failures 0). The script
   waits on **ledger** time, simulates each charge first (a `TooEarly` simulation means wait, never
   send anyway), and records every step in `evidence/runs/subscription.json` with its hash, ledger,
   close time, status, decoded events and the `status`, `is_entitled` and `get` reads after it.

6. **Counter payments.** In the recorded session the counter app creates each order, "Copy payment
   request" puts its SEP-7 request on the clipboard, and `pay.ts` pays it:

   ```bash
   node evidence/pay.ts exact          # also: under, over, xlm, path, late; or pass the request as an argument
   node evidence/pay.ts exact --dry-run
   ```

   The default signer is the evidence customer, paying the evidence merchant; each payment is
   recorded in `evidence/runs/counter.json` with the order state `@tezgah/core` gives it.
   `--as local` pays the CI merchant with the local customer and records outside the repository.

## Checking what was recorded

Every check below only reads. None of them sends a transaction, and the `--report` and `--verify`
modes need no secret.

```bash
node evidence/setup.ts --check                                          # every account, trustline and balance
node evidence/deploy.ts evidence && node evidence/deploy.ts ci          # verifies; deploys nothing while an entry exists
node evidence/subscription.ts --report && node evidence/subscription.ts --verify
node evidence/pay.ts --verify
```

- `subscription.ts --verify` re-reads every recorded hash from Horizon (result, ledger, close time,
  source account, balance changes) and, inside RPC's retention window, from RPC (status, decoded
  events, contract error), re-checks every assertion of the run and exits 1 on any difference.
- `pay.ts --verify` re-reads every recorded payment from Horizon, checks ledger, close time,
  operation type, asset and amount, re-judges the label with `@tezgah/core` and exits 1 on any
  difference.
- `deploy.ts ci` also rewrites the `TEZGAH_TEST_CONTRACT` line, so it needs `TEZGAH_SECRETS_DIR`.

Exit codes of `subscription.ts`: 0 ok, 1 a failed step or check, 2 usage or a failed start check.

## Restarting

`subscription.ts` is restartable. Before a step's transaction is sent, its signed envelope and hash
are written to the state file. After an interruption, run **the same command** again: recorded steps
are skipped, and a transaction that was in flight is finished or re-sent with the same hash, so no
step is ever repeated. A completed run is never run again; the command exits 2 and points to
`--report` and `--verify`.

## Logs and PIDs

Long runs (the canonical failure run, a rehearsal) run in the background with their output in a log
file outside the repository, and with their PID saved at start:

```bash
LOGDIR="$HOME/.tezgah/lab/logs"; mkdir -p "$LOGDIR"
nohup node evidence/subscription.ts > "$LOGDIR/subscription-$(date +%F).log" 2>&1 &
echo $! > "$LOGDIR/subscription.pid"
tail -f "$LOGDIR/subscription-$(date +%F).log"
```

- The log holds timestamps, public keys, hashes and links; the scripts never print a secret. Logs
  are not committed: the record is the state file.
- **Stop only the process you started, by its saved PID**, after checking that the PID is still
  that process:

  ```bash
  PID=$(cat "$LOGDIR/subscription.pid")
  ps -p "$PID" -o command=          # must show node evidence/subscription.ts
  kill "$PID"
  ```

- Never stop it by name or pattern (`pkill`, `killall`, `pgrep … | xargs kill`) or by process group.
  Other jobs run on the same machine, and a pattern can match them.
- After a stop, resume with the same command ([Restarting](#restarting)).

## After a testnet reset

Stellar resets testnet with notice, at least two weeks ahead (the last one was on 2025-12-17). A reset
erases every account, contract and transaction. The keys stay valid, and `evidence/runs/*.json` keep
each old transaction's hash, ledger, close time and decoded events as data. If a reset lands before
the review, run these in order, in a shell with the prelude and `evidence.env` loaded:

1. **Accounts.** `node evidence/setup.ts`. The same keys are re-funded and re-supplied with USDC; no
   new key is needed.
2. **CI instance.** `node evidence/deploy.ts ci --redeploy`. It writes the new `TEZGAH_TEST_CONTRACT`
   to `local-ci.env` and `ci.env`; update the GitHub variable `TEZGAH_TEST_CONTRACT` with it. The
   GitHub secrets do not change. Until then, `no-custody` is red.
3. **Evidence instance and failure run.** `node evidence/subscription.ts --redeploy`, in the
   background as above. It runs `evidence/deploy.ts evidence --redeploy`, moves the old run to
   `evidence/runs/pre-reset-<date>/subscription.json`, then runs the whole failure run on the new
   instance (about 45 minutes). Do not run `deploy.ts evidence --redeploy` separately first: that
   would deploy a second instance.
4. **Counter records.** Move the old `evidence/runs/counter.json` to the same
   `evidence/runs/pre-reset-<date>/` directory, so `pay.ts --verify` checks only the new payments.
5. **Bindings and package.** Regenerate the bindings from the new evidence instance (step 3 of the
   full run), and publish `@tezgah/subscription` as a new patch version.
6. **Demo.** Rebuild and redeploy the counter app; the merchant is the same, only the build changes.
7. **Wallet payments and video.** Re-record the wallet table and the walkthrough video with new
   counter payments, paid with `pay.ts` and the wallets.
8. **EVIDENCE.md and README.** Give the reset date, say that every link was regenerated, and update
   the contract address and links.

Then run every check in [Checking what was recorded](#checking-what-was-recorded).
