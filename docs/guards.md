# Guards

Three checks run on every push and pull request and fail the build on any violation. Each is a bash
script in `scripts/`, run by a job of the same name in `.github/workflows/guards.yml`:

| Check | CI call | What it proves |
|---|---|---|
| `no-server-side-signing` | `bash scripts/no-server-side-signing.sh packages` | The code that gets published contains no signing call and no key material. |
| `no-custody` | `bash scripts/no-custody.sh packages tests` | `packages/` holds no keypair, and a testnet integration test ran green and produced real, new, single-signature transactions. |
| `no-signing-in-published-artifact` | `bash scripts/no-signing-in-published-artifact.sh ./packages/<name>`, once each for `core`, `pos` and `subscription` | Each npm package, packed exactly as it would be published, contains no signing call or key material, and no `tests/` or `evidence/`. |

Three more files support them:

- `scripts/scan-extensions.sh` is sourced by the scanners, not run. It holds the scan surface, the
  file counters and the enforcement flag.
- `scripts/guard-summary.sh` turns one guard's log into a one-line result for the run summary.
- `scripts/test-guards.sh` plants violations and checks that every guard fails on them. The `unit`
  job of `.github/workflows/tests.yml` runs it.

The three scripts and the workflow existed before the toolkit code. They were fixed and extended,
not replaced; the funded addition is the no-custody integration test, `tests/no-custody.test.ts`.

## Usage

```
bash scripts/no-server-side-signing.sh [<dir>]                       default ./src
bash scripts/no-custody.sh [<src-dir> [<test-dir> ...]]               defaults ./src; test dirs ./src ./test ./tests
bash scripts/no-signing-in-published-artifact.sh [<package-dir>]      default .
bash scripts/guard-summary.sh <step-outcome> <log-file>
bash scripts/test-guards.sh
```

- `no-server-side-signing.sh` scans **one** directory. Only the first argument is read; any further
  argument is ignored. CI passes `packages`, which holds all three packages.
- `no-custody.sh` scans one source directory with its static half, and looks for the named test file
  in the test directories given after it.
- `no-signing-in-published-artifact.sh` takes **one** package directory. CI runs it three times, one
  matrix entry per published package, rather than once at the repository root, which would pack the
  root manifest and leave the packages unscanned.
- The defaults exist, but none of them points at Tezgah's code: run from the repository root,
  `./src` does not exist and `.` is the private root package. A call that forgets its argument
  therefore fails instead of passing on nothing.
- The scripts are called through `bash`, so their file mode does not matter.

### Running them locally

`pnpm guards` (root `package.json`) deletes `packages/pos/dist`, then runs the same calls as CI in
one sequence. Before it:

1. Start from a clean tree (`git status --porcelain` empty). The source scan reads whatever is on
   disk under `packages/`, including ignored build output; `git clean -ndX packages` lists that
   output. CI scans a fresh checkout.
2. Build the two packages that publish `dist/`: `pnpm build`. Without it, the tarballs of
   `@tezgah/core` and `@tezgah/subscription` hold no code, and the published-artifact check fails
   with zero source files.
3. Load the testnet inputs of the integration test:
   `set -a; source "$TEZGAH_SECRETS_DIR/local-ci.env"; set +a`. The local file uses the CI variable
   names with a separate set of throwaway accounts, so a local run never competes with CI for
   sequence numbers or allowances. See [evidence-run.md](evidence-run.md).
4. Have `curl` and `jq` on `PATH` (no-custody reads Horizon with them).

`packages/pos/dist` is deleted because the built counter app bundles `@stellar/stellar-sdk`, whose
signing code fails the source scan. That bundle is never published; the `@tezgah/pos` package is the
app's source.

## The scan surface (`scan-extensions.sh`)

Both scanners read the same files, from one list in one file, so a fix to the list cannot reach one
guard and miss the other.

| Half | Extensions | Counted |
|---|---|---|
| Source | `.ts .mts .cts .tsx .js .mjs .cjs .jsx .rs .html .htm` | yes: `source-files=N` |
| Config | `.json .toml .yml .yaml`, and files named `.env`, `.env.*` or `*.env` | no, but scanned |

- `node_modules/`, `.git/` and `target/` are skipped at any depth (dependency and build-tool output).
- `scanned-files=N` is every file the scan reads; `source-files=N` is the source half only. A
  zero-byte file is not counted.
- **The gate is the source count.** `.json` is scanned and every npm tarball carries a
  `package.json`, so a scanned count above zero proves nothing. A target with no source file fails.
- Files with any other extension are not read: `.md`, `.map`, `.sh`, `.wasm` and so on.

## `no-server-side-signing`

Greps the target for this pattern set (ERE, case sensitive) and fails on any match:

```
(Keypair\.fromSecret|fromRawEd25519Seed|signAuthEntr(ies|y)\(|signTransaction\(|basicNodeSigner|KeypairSigner|authorizeEntry\(|authorizeInvocation\(|signDecorated\(|signPayloadDecorated\(|signMessage\(|rawSecretKey\(|\.secret\(\)|\bsign\(|\bS[A-Z2-7]{55}\b)
```

- **Nothing is excluded.** No Tezgah package calls a wallet API: the customer signs in their own
  wallet after scanning the QR, and the subscriber or the scheduler signs with their own tools. An
  earlier version excluded `signTransaction(` as the sanctioned wallet call; that let
  `basicNodeSigner(kp).signTransaction(…)` through, and every function named `signTransaction`.
- The stellar-sdk 17 signer APIs are on the list (`basicNodeSigner`, `KeypairSigner`,
  `authorizeEntry(`, `authorizeInvocation(`, …): in 17.x a bare `Keypair` can be passed as a
  `signTransaction` signer without any other banned token.
- `signAuthEntr(ies|y)\(` covers both spellings; the SEP-43 interface name is the singular.
- The seed pattern `\bS[A-Z2-7]{55}\b` is case sensitive on purpose: a StrKey seed is uppercase
  base32, and a case-insensitive match would fire on any 56-character word.
- grep's exit codes are told apart: 1 (no match) is a pass, 2 or more (an unreadable path, a bad
  glob) is `FAIL — scanner error`.

Output: `scanned-files=N`, `source-files=N`, then `PASS`, or `FAIL` followed by each hit as
`file:line:token`.

**Known collision.** `Math.sign(` fails: `\b` sits between `.` and `s`, so `\bsign\(` matches. The
coding rule in `packages/` is to use a comparison instead. `assign(` does not match.

## `no-custody`

Two halves.

**Static half (a smell check).** Greps the source directory, not the test directories, over the
same surface for `Keypair.random()`, `Keypair.fromSecret`, `TOOLKIT_SECRET` and `HOT_WALLET`. A hit
means the toolkit appears to hold a keypair.

**Strong half (the integration test).**

1. Find a file named `*no-custody*` in the test directories. This only produces a useful error
   message when there is none; it is not the assertion.
2. Fail unless `curl` and `jq` are available.
3. Read the latest ledger from the Horizon root (`.history_latest_ledger`). Every transaction the
   test reports must land after it, so a hash from an earlier run, someone else's transaction or a
   made-up hash cannot pass.
4. Create a receipt file, export its path as `NO_CUSTODY_RECEIPTS`, and run the test command. A
   non-zero exit is a FAIL.
5. Keep the receipt lines of exactly this form, and require at least one of each kind:

   ```
   no-custody: RECEIPT kind=<payment|charge> tx=<64 lowercase hex>
   ```

   The receipts go to a file, not stdout: vitest 5 hides the console output of passing tests when it
   detects an AI agent, which once turned a green local run into a missing receipt.
6. Confirm **every** receipt on Horizon with `GET /transactions/<hash>`. 404, 429, 5xx and connection
   failures are retried up to 10 attempts, 3 seconds apart (Horizon ingests a Soroban transaction a
   few seconds after RPC reports it). Then, on the response body:

   | Check | jq | Fails when |
   |---|---|---|
   | it exists | (HTTP status) | not 200 after the retries |
   | it succeeded | `.successful` | not `true` (a failed transaction also answers 200) |
   | it is new | `.ledger // empty` | missing, not a number, or not greater than the starting ledger |
   | one signature | `.signatures \| length` | not exactly `1` |

7. Print `no-custody: TX kind=<kind> <hash> <stellar.expert link>` per receipt,
   `transactions-checked=N`, and `PASS (strong form)`.

The guard proves that this run produced at least one successful counter payment and one successful
subscription charge on testnet, each with one signature. The custody claims about each transaction
are the test's own assertions, read back from Horizon:

- **Counter payment.** The test pays a muxed order (every run) with the request `@tezgah/pos` builds,
  and checks that the destination is the configured merchant (`to` is the merchant, `to_muxed` is
  the order's `M…`), the amount and Circle's issuer, that `@tezgah/core` confirms the order, and that
  the only signature is the test customer's.
- **Subscription charge.** On a fresh subscription per run, the test checks that the subscriber's
  USDC falls by exactly the plan amount, that the transaction's only balance change is one transfer of
  exactly that amount from subscriber to merchant, that the contract's USDC balance is unchanged, and
  that the charge is signed only by a fee account that is neither merchant nor subscriber, holds no
  USDC trustline and needed no authorisation from anyone (zero auth entries). It cancels the
  subscription afterwards.

Both kinds of receipt are required from the first run; there is no flag that makes the charge
optional.

Environment:

| Variable | Default | Use |
|---|---|---|
| `NO_CUSTODY_TEST_CMD` | `pnpm exec vitest run --config tests/vitest.config.ts no-custody` | The command that runs the test. |
| `NO_CUSTODY_HORIZON` | `https://horizon-testnet.stellar.org` | Only the self-test overrides it; CI never sets it. |
| `TEZGAH_BUILD_STARTED` | unset (enforce) | See [the enforcement flag](#the-enforcement-flag). |

The test reads its inputs from the environment and throws `missing environment variable <NAME>`
when one is absent:

| Name | GitHub Actions | Holds |
|---|---|---|
| `TEZGAH_TEST_CUSTOMER_SECRET` | secret | the CI customer's seed |
| `TEZGAH_TEST_SUBSCRIBER_SECRET` | secret | the CI subscriber's seed |
| `TEZGAH_TEST_FEE_SECRET` | secret | the CI fee account's seed |
| `TEZGAH_TEST_MERCHANT` | variable | the CI merchant's `G…` (public) |
| `TEZGAH_TEST_CONTRACT` | variable | the CI contract instance's `C…` (public) |

No merchant secret exists in CI. The CI merchant and contract instance are separate from the
evidence ones, so CI runs never appear in the evidence instance's history.

**Runs do not overlap.** The job sits in the concurrency group `tezgah-no-custody-testnet` with
`cancel-in-progress: false` and `queue: max`: later runs wait (up to 100 in the queue) instead of
cancelling a running one.

## `no-signing-in-published-artifact`

1. Fail unless `<package-dir>/package.json` exists.
2. Pack with `pnpm -C <package-dir> pack --pack-destination <temp dir>`. pnpm is what publishes, and
   it rewrites `workspace:` ranges the same way, so the tarball is what `pnpm publish` uploads.
   `npm pack packages/x` is not used: npm reads a bare `packages/x` as a GitHub shorthand.
3. Require exactly one tarball, and print its file listing.
4. Fail if the listing has a `node_modules/` or `target/` path at any depth (the scan skips those
   directories, so they would be published unscanned), or anything under `package/tests/` or
   `package/evidence/`. This is the check that proves the signing test and evidence code never
   reaches npm.
5. Unpack, require the `package/` directory, and run `no-server-side-signing.sh` over it: the same
   patterns, the same surface and the same source-count gate.

`@tezgah/core` and `@tezgah/subscription` publish `dist/`, so the CI job builds them first.
`@tezgah/pos` publishes its source and is not built. The temporary directory is left for the CI
runner to reclaim, and its path is printed.

## Summary and report

**`guard-summary.sh <step-outcome> <log-file>`** prints one fragment: line 1 is
`PASS<TAB><detail>` when the outcome is `success`, otherwise `FAIL<TAB><detail>` followed by the last
40 log lines. It always exits 0. The detail is built from the log:

- `<N> file(s) scanned, <M> of them source code` from the last `scanned-files=` and
  `source-files=` lines (0 when absent);
- plus `; tarball <name>.tgz holds <K> file(s)` when the log has a tarball line;
- for no-custody, replaced by `<N> testnet transaction(s) confirmed on Horizon:` and one
  `<kind> [first6…last6](<stellar.expert link>)` per `no-custody: TX` line.

Each guard job writes its fragment to a file and uploads it as an artifact; it does not write the run
summary.

**The `guards-report` job** (needs the three jobs, runs `if: always()`) downloads the fragments and
writes one table with exactly three rows:

```
| Check | Verdict | What it scanned |
|---|---|---|
| no-server-side-signing (packages/) | … | … |
| no-custody (packages/, tests/) | … | … |
| no-signing-in-published-artifact | … | @tezgah/core … · @tezgah/pos … · @tezgah/subscription … |
```

- A missing fragment shows `NO RESULT` with `the job did not report`.
- The artifact row is `PASS` only when all three packages passed, `FAIL` when any failed (FAIL wins),
  and `NO RESULT` when one is missing and none failed.
- The log tails of failed fragments follow the table, each in a `<details>` block.
- A header carries the run URL, the commit SHA and the UTC time.

The job appends the file to the run's summary page, the only summary written in the run, and
uploads it as the `guards-report` artifact. The step is copied line for line into
`scripts/test-guards.sh`; change both together.

GitHub shows workflow run pages, including their summaries, only to signed-in users, even for
public repositories. The `guards-report.md` of the final green run is therefore committed at the
repository root, where it can be read without a login.

## The enforcement flag

`TEZGAH_BUILD_STARTED` decides one thing: whether "nothing to scan" is a SKIP or a FAIL.

- **Unset, or any value other than `0`: enforce.** A missing target directory, a missing
  `package.json`, zero source files and the no-custody strong half are all enforced. A typo also
  enforces, because the failure worth preventing is a disarmed guard, not an over-strict one.
- **`0`: the pre-build SKIP.** A missing target or package and zero source files print `SKIP` with
  the reason and exit 0, and no-custody skips the integration test. The static scans still run and
  still fail on a hit.

`guards.yml` sets `TEZGAH_BUILD_STARTED: "1"` even though enforcing is the default, so the value CI
runs under is visible in the workflow and disarming the guards needs a visible edit to it.

## The workflow

- `on: push` and `pull_request`; `permissions: contents: read`; every job has a timeout.
- Every step runs under `shell: bash` (set as the workflow default and on each guard step), which
  GitHub runs as `bash --noprofile --norc -eo pipefail {0}`. Without it the default shell has no
  `pipefail`, and `guard … | tee guard.log` would pass even when the guard printed FAIL.
- Node comes from `.nvmrc`, pnpm from the root `packageManager` field, and the lockfile is installed
  frozen.
- The job names `no-server-side-signing`, `no-custody` and `no-signing-in-published-artifact` are
  stable so a reviewer can find them; `guards-report` is a reporter, not a fourth check.

## Secrets and the fork pull request boundary

- The three test secrets and two variables appear only in the `env` of the no-custody guard step. No
  other step and no other job sees them.
- They belong to throwaway testnet accounts. The same names, with a separate set of accounts, are
  in `local-ci.env` on the builder's machine for local runs.
- The guards print hashes, public keys and counts, never a secret. None of the variable names
  contains the static half's banned tokens.
- **GitHub gives pull requests from forks no secrets.** On a fork pull request the integration test
  cannot sign, throws `missing environment variable …`, and `no-custody` is red. Pushes and pull
  requests from branches of this repository run it with the secrets.

## Self-test (`scripts/test-guards.sh`)

Builds every fixture at run time in a `mktemp -d` tree, runs the real scripts against it, and prints
`ok` or `not ok` per case; it exits 1 on any unexpected verdict. A FAIL counts only when the output
names the planted reason. No seed is committed: the fake seed is assembled with `printf`.

- Source scan: a clean file passes; `Keypair.fromSecret(`, `signTransaction(`, `basicNodeSigner`,
  `authorizeEntry(`, `Math.sign(` and a seed inside `.json` fail; an empty and a missing directory
  fail.
- Published artifact (throwaway packages outside the workspace): a clean `dist/` passes; `target/`,
  `tests/` or `evidence/` in `files` fails; a package with only `package.json` fails; a path without
  `./` packs the local directory, not a GitHub repository.
- No-custody, with a fake test command that writes chosen receipts and real testnet transactions
  from before the run: no receipt, only a payment, two old transactions, a failed transaction as the
  charge, only malformed lines, a test that exits 1, a planted `Keypair.random()` and an unreachable
  Horizon all fail.
- `guard-summary.sh` and the `guards-report` step: the first lines, counts, tarball line and
  transaction links; the 40-line FAIL tail; exactly three rows; FAIL, NO RESULT and the
  FAIL-over-NO-RESULT rule in the artifact row.

It needs `bash`, `grep`, `tar`, `pnpm`, `curl`, `jq` and network access to Horizon testnet. There is
no positive no-custody case offline; the positive case is the real integration test in CI.

## Known limits

- `Math.sign(` fails the source scan (above).
- A seed directly after a word character, such as `x_S…`, is not matched: `\b` needs a non-word
  character before the `S`. Neither is a seed split across a concatenation, or encoded as hex or
  base64.
- Only the extensions in the scan surface are read (above).
- The source-count gate is "at least one source file under the target". Once one package has code,
  `packages/` passes the count even if another is empty; per-package coverage comes from the
  published-artifact matrix, which gates each tarball on its own.
- The no-custody static half is a smell check over four tokens. The custody guarantee is the
  integration test and the Horizon checks.
