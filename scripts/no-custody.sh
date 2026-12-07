#!/usr/bin/env bash
# CI guard: no-custody
#
# Asserts no code path where the toolkit holds funds or a key between parties.
# The STRONG form of this guard is a named Week 1 deliverable, not a footnote:
# an integration test asserting the toolkit address is never the destination of a
# payment and never the signer of a pull.
#
# WHAT THIS SCRIPT USED TO DO, AND WHY IT WAS COSMETIC: it asserted that Week 1
# deliverable with `find "$TEST_DIR" -type f -name '*no-custody*'`. An EMPTY file
# named `no-custody.test.ts` passed it. The script never ran the test, never
# looked at whether it was green, and never checked that it asserted anything
# about an address, so the single strongest claim here was enforced by a
# filename. It now RUNS the test, fails on a non-zero runner exit, and requires
# the test to write a receipt file naming at least one counter payment and at
# least one subscription charge it checked on testnet. A stub, an empty file, or
# a test that never touches the network now fails RED.
#
# AND THE RECEIPTS THEMSELVES ARE NOT TAKEN ON TRUST: the receipt pattern accepts
# any 64 hex characters, so a test could mint `tx=aaaa…aaaa` without ever having
# reached the network. EVERY hash is resolved against Horizon and must exist, have
# succeeded, carry exactly one signature, and sit in a ledger after the one testnet
# was at before the test ran. A receipt that names a transaction testnet does not
# carry, a failed one, or an old one is a self-declaration, not evidence.
#
# Usage: ./no-custody.sh <src-dir> [test-dir ...]
#   defaults: src ./src, test dirs ./src ./test ./tests
#   (./src is a test dir too: the TypeScript convention is `src/**/*.test.ts`,
#    while the Rust contract's tests live in `tests/`.)
#
# Environment:
#   TEZGAH_BUILD_STARTED=0   the ONLY way to get the pre-build SKIP back. Unset
#                            (or anything else) means enforce: "nothing to scan"
#                            and "test not run" are FAILures.
#   NO_CUSTODY_TEST_CMD      command that runs the named integration test.
#                            Default: pnpm exec vitest run --config tests/vitest.config.ts no-custody
#   NO_CUSTODY_HORIZON       Horizon base URL. Default: https://horizon-testnet.stellar.org.
#                            Only the self-test overrides it; CI never sets it.
#
# The guard sets NO_CUSTODY_RECEIPTS to a file it owns; the test appends one line
# per checked transaction: `no-custody: RECEIPT kind=<payment|charge> tx=<64 hex>`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The extension list and the file counter are shared with no-server-side-signing.sh
# so the two guards cannot drift apart again. See scripts/scan-extensions.sh.
# shellcheck source=./scan-extensions.sh
. "$HERE/scan-extensions.sh"

DIR="${1:-./src}"
if [ "$#" -gt 1 ]; then
  shift
  TEST_DIRS=("$@")
else
  TEST_DIRS=(./src ./test ./tests)
fi

# ---------------------------------------------------------------- scan surface

if [ ! -d "$DIR" ]; then
  if build_started; then
    echo "no-custody: FAIL — enforcing (TEZGAH_BUILD_STARTED is not 0) but target dir '$DIR' does not exist."
    echo "A guard with nothing to scan is a build failure, not a pass."
    echo "no-custody: scanned-files=0"
    echo "no-custody: source-files=0"
    exit 1
  fi
  echo "no-custody: SKIP — target dir '$DIR' does not exist yet (TEZGAH_BUILD_STARTED=0)."
  echo "no-custody: scanned-files=0"
  echo "no-custody: source-files=0"
  echo "The full assertion (toolkit is never a payment destination or a pull signer)"
  echo "is the named Week 1 deliverable and runs as an integration test once it lands."
  exit 0
fi

SCANNED="$(count_scanned_files "$DIR")"
SOURCES="$(count_source_files "$DIR")"
echo "no-custody: scanned-files=$SCANNED (target dir: $DIR)"
echo "no-custody: source-files=$SOURCES (of those, code: .ts/.js family, .rs, .html)"

if [ "$SOURCES" -eq 0 ]; then
  if build_started; then
    echo "no-custody: FAIL — zero SOURCE files under '$DIR' ($SCANNED file(s) matched the wider scan surface)."
    echo "A guard that finds no violation in no code is not a passing guard, and a manifest"
    echo "is not code: every npm tarball carries a package.json, so a non-zero scanned count"
    echo "on its own proves nothing. Check that the CI job points at the directory the"
    echo "toolkit source actually lives in."
    exit 1
  fi
  echo "no-custody: SKIP — no source files to scan yet (TEZGAH_BUILD_STARTED=0)."
  exit 0
fi

# ------------------------------------------------------- static smell check

# A hardcoded toolkit-owned keypair would be a custody red flag. This is the
# WEAK half of the guard and is labelled as such; the assertion is below.
RAW=""
rc=0
RAW="$(grep -rnE '(Keypair\.random\(\)|Keypair\.fromSecret|TOOLKIT_SECRET|HOT_WALLET)' \
        "$DIR" "${SCAN_INCLUDES[@]}" "${SCAN_EXCLUDES[@]}")" || rc=$?

if [ "$rc" -ge 2 ]; then
  echo "no-custody: FAIL — scanner error (grep exited $rc)."
  echo "This is NOT a pass. An unreadable path or a bad glob must fail the build"
  echo "rather than be swallowed into a green check."
  exit 1
fi

if [ -n "$RAW" ]; then
  echo "no-custody: FAIL — toolkit appears to hold a keypair (custody smell):"
  echo "$RAW"
  exit 1
fi

echo "no-custody: PASS (static) — no toolkit-owned keypair in $SCANNED scanned file(s) under $DIR ($SOURCES of them source)."

# ------------------------------------------------------- strong form: run it

if ! build_started; then
  echo "no-custody: SKIP (strong form) — enforcement was explicitly turned off with TEZGAH_BUILD_STARTED=0."
  echo "The integration test is the Week 1 deliverable. This section runs on every run"
  echo "that does not opt out; CI never opts out."
  exit 0
fi

# Locate the named test file. This is only a LOCATOR that produces a useful error
# message, it is emphatically NOT the assertion. The assertion is the run below.
FOUND=""
for d in "${TEST_DIRS[@]}"; do
  [ -d "$d" ] || continue
  hits="$(find "$d" -type f -name '*no-custody*' 2>/dev/null || true)"
  [ -n "$hits" ] && FOUND="$FOUND$hits"$'\n'
done

if [ -z "${FOUND//[$'\n' ]/}" ]; then
  echo "no-custody: FAIL — no 'no-custody' test file found under: ${TEST_DIRS[*]}"
  echo "The Week 1 deliverable is a test asserting the toolkit address is never a"
  echo "payment destination and never a pull signer."
  exit 1
fi
echo "no-custody: test file(s) located:"
printf '%s' "$FOUND"

fail() { echo "no-custody: FAIL — $1"; exit 1; }
HORIZON="${NO_CUSTODY_HORIZON:-https://horizon-testnet.stellar.org}"   # override only for the self-test (scripts/test-guards.sh); CI never sets it
TEST_CMD="${NO_CUSTODY_TEST_CMD:-pnpm exec vitest run --config tests/vitest.config.ts no-custody}"
command -v curl >/dev/null 2>&1 || fail "curl is not available, so receipts cannot be confirmed on Horizon."
command -v jq >/dev/null 2>&1 || fail "jq is not available, so Horizon's JSON cannot be read; a missing tool is not a licence to take the receipt on trust."

# Where testnet stood BEFORE the test ran. Every transaction the test reports must be in a later
# ledger, so a hash from an earlier run, a stranger's old transaction, or a made-up hash cannot pass.
START_LEDGER="$(curl -sS --max-time 30 "$HORIZON/" | jq -r '.history_latest_ledger // empty' 2>/dev/null || true)"
[ -n "$START_LEDGER" ] || fail "could not read the latest ledger from $HORIZON/."
echo "no-custody: testnet ledger before the test: $START_LEDGER"

# Receipts go to a FILE the guard owns, one line per checked transaction:
#   no-custody: RECEIPT kind=<payment|charge> tx=<64 lowercase hex>
# Not stdout: vitest 5 silences console output of passing tests when it detects an AI agent,
# which turned a green local run into a "missing receipt".
RECEIPTS="$(mktemp)"
export NO_CUSTODY_RECEIPTS="$RECEIPTS"
echo "no-custody: running the strong-form integration test: $TEST_CMD"
OUT=""; trc=0
OUT="$(eval "$TEST_CMD" 2>&1)" || trc=$?
printf '%s\n' "$OUT"
[ "$trc" -eq 0 ] || fail "the no-custody integration test exited $trc (red)."

VALID="$(grep -E '^no-custody: RECEIPT kind=(payment|charge) tx=[0-9a-f]{64}$' "$RECEIPTS" || true)"
N_PAYMENT="$(printf '%s\n' "$VALID" | grep -c 'kind=payment' || true)"
N_CHARGE="$(printf '%s\n' "$VALID" | grep -c 'kind=charge' || true)"
if [ "$N_PAYMENT" -lt 1 ] || [ "$N_CHARGE" -lt 1 ]; then
  fail "the test exited 0 but reported $N_PAYMENT counter payment(s) and $N_CHARGE subscription charge(s); one of each is required (a test that checked nothing cannot pass)."
fi

# EVERY receipt is confirmed on Horizon, not only the last: it must exist (HTTP 200), it must have
# SUCCEEDED (a failed transaction also resolves with 200), it must be NEW (ledger > START_LEDGER),
# and it must carry exactly ONE signature (SOW: "it carries one signature"). The custody claims
# about destination, signer and balance changes are the test's assertions (tests/no-custody.test.ts).
# 404/429/5xx and connection errors (000) are retried: Horizon ingests a Soroban transaction a few
# seconds after RPC reports it. curl's -w prints 000 itself on a connection failure, so the exit status
# is captured separately: `|| echo 000` would have produced "000000", which matched no case and never
# retried (reproduced).
CHECKED=0
while read -r _ _ KINDF TXF; do
  KIND="${KINDF#kind=}"; TX="${TXF#tx=}"
  BODY="$(mktemp)"; CODE="000"
  for _attempt in 1 2 3 4 5 6 7 8 9 10; do
    CODE="$(curl -sS -o "$BODY" -w '%{http_code}' --max-time 30 "$HORIZON/transactions/$TX" 2>/dev/null)" || true
    CODE="${CODE:-000}"
    case "$CODE" in 200) break ;; 404|429|5??|000) sleep 3 ;; *) break ;; esac
  done
  [ "$CODE" = "200" ] || fail "Horizon returned HTTP $CODE for the $KIND receipt $TX."
  SUCCESSFUL="$(jq -r '.successful' "$BODY" 2>/dev/null || true)"
  [ "$SUCCESSFUL" = "true" ] || fail "the $KIND transaction $TX did not succeed on chain (successful=$SUCCESSFUL)."
  LEDGER="$(jq -r '.ledger // empty' "$BODY" 2>/dev/null || true)"
  case "$LEDGER" in ''|*[!0-9]*) fail "the $KIND transaction $TX has no readable ledger number." ;; esac
  [ "$LEDGER" -gt "$START_LEDGER" ] \
    || fail "the $KIND transaction $TX is in ledger $LEDGER, not after $START_LEDGER: it was not produced by this run."
  NSIG="$(jq -r '.signatures | length' "$BODY" 2>/dev/null || true)"
  [ "$NSIG" = "1" ] || fail "the $KIND transaction $TX carries ${NSIG:-?} signature(s), not exactly one."
  echo "no-custody: TX kind=$KIND $TX https://stellar.expert/explorer/testnet/tx/$TX"
  CHECKED=$((CHECKED + 1))
done <<< "$VALID"

echo "no-custody: transactions-checked=$CHECKED"
echo "no-custody: PASS (strong form) — the integration test ran green, and each of its $CHECKED testnet"
echo "transaction(s) exists on Horizon, succeeded, carries one signature, and landed after ledger $START_LEDGER (this run)."
