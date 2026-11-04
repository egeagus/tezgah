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
# the test to print a machine-readable receipt carrying the testnet transaction
# hash it ran against and non-zero counts for what it actually checked. A stub,
# an empty file, or a test that never touches the network now fails RED.
#
# AND THE RECEIPT ITSELF IS NO LONGER TAKEN ON TRUST: the receipt pattern accepts
# any 64 hex characters, so a test could mint `tx=aaaa…aaaa` without ever having
# reached the network. The hash is now RESOLVED against Horizon and anything but
# HTTP 200 fails the build. A receipt that names a transaction testnet does not
# carry is a self-declaration, not evidence.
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
#                            Default: npm test --silent -- --run no-custody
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

TEST_CMD="${NO_CUSTODY_TEST_CMD:-npm test --silent -- --run no-custody}"
echo "no-custody: running the strong-form integration test: $TEST_CMD"

OUT=""
trc=0
OUT="$(eval "$TEST_CMD" 2>&1)" || trc=$?
printf '%s\n' "$OUT"

if [ "$trc" -ne 0 ]; then
  echo "no-custody: FAIL — the no-custody integration test exited $trc (red)."
  exit 1
fi

# The receipt is what makes an empty or stubbed test impossible to pass. The test
# must print, on one line:
#
#   no-custody: RECEIPT tx=<64-hex> toolkit_addresses=<n> destinations_checked=<n> signers_checked=<n>
#
# where tx is the testnet transaction the assertion ran against and each count is
# NON-ZERO, i.e. the test derived at least one toolkit-owned address, examined at
# least one built payment operation's `destination`, and examined at least one
# `charge` envelope's signer set. A test that asserts nothing cannot emit this.
RECEIPT="$(printf '%s\n' "$OUT" \
  | grep -oE 'no-custody: RECEIPT tx=[0-9a-f]{64} toolkit_addresses=[1-9][0-9]* destinations_checked=[1-9][0-9]* signers_checked=[1-9][0-9]*' \
  | tail -n 1 || true)"

if [ -z "$RECEIPT" ]; then
  echo "no-custody: FAIL — the test exited 0 but emitted no valid no-custody receipt."
  echo "Expected one line of the form:"
  echo "  no-custody: RECEIPT tx=<64-hex> toolkit_addresses=<n> destinations_checked=<n> signers_checked=<n>   (every n >= 1)"
  echo "with a real testnet transaction hash and every count non-zero. A green run"
  echo "that checked no addresses, no destinations and no signers is not the Week 1"
  echo "deliverable — it is the filename check this guard was written to replace."
  exit 1
fi

# ---------------------------------------------- the receipt must RESOLVE

# A 64-hex string is not a transaction. The pattern above accepts ANY 64 hex
# characters, so `tx=aaaa…aaaa` satisfied it and the "receipt" attested to
# nothing beyond its own shape, a test that never touched the network could
# mint one. The hash is therefore resolved against Horizon: if testnet does not
# carry it, the receipt is a self-declaration and this guard fails red. That is
# the whole difference between a test that ran against the network and a test
# that printed a plausible string.
TX="${RECEIPT#*tx=}"
TX="${TX%% *}"
HORIZON_URL="https://horizon-testnet.stellar.org/transactions/$TX"
EXPLORER_URL="https://stellar.expert/explorer/testnet/tx/$TX"

if ! command -v curl >/dev/null 2>&1; then
  echo "no-custody: FAIL — curl is not available, so the receipt hash cannot be resolved."
  echo "An unresolvable receipt is not a receipt. Install curl on the runner; a missing"
  echo "tool is not a reason to take the hash on the test's word."
  exit 1
fi

echo "no-custody: resolving the receipt hash against Horizon: $HORIZON_URL"
HTTP_CODE=""
crc=0
HTTP_CODE="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 "$HORIZON_URL")" || crc=$?

if [ "$crc" -ne 0 ]; then
  echo "no-custody: FAIL — could not reach Horizon to resolve the receipt (curl exited $crc)."
  echo "The test asserts it ran against a real testnet payment, so the runner had network"
  echo "access while it ran. A resolution step that cannot reach the network is a failure,"
  echo "not a licence to skip the check."
  exit 1
fi

if [ "$HTTP_CODE" != "200" ]; then
  echo "no-custody: FAIL — Horizon returned HTTP $HTTP_CODE for receipt hash $TX."
  echo "Testnet does not carry this transaction, so the receipt attests to nothing. Any"
  echo "64-hex string satisfies the receipt PATTERN; only a hash the ledger actually"
  echo "holds satisfies the receipt."
  exit 1
fi

echo "no-custody: receipt hash resolved — Horizon returned HTTP 200 for $TX."
echo "no-custody: receipt transaction, open to check by hand: $EXPLORER_URL"

echo "no-custody: PASS (strong form) — the integration test ran green and asserted that"
echo "no toolkit-owned address appears in the destination of a built payment operation"
echo "or in the signer set of a charge envelope, against a testnet payment whose hash"
echo "Horizon resolves."
echo "$RECEIPT"
