#!/usr/bin/env bash
# Self-test for the CI guards: plants violations and checks that each guard fails on them.
#
# A guard that has never been seen to fail proves nothing when it is green. Every case
# below builds its fixture at run time in a `mktemp -d` scratch tree, runs the real guard
# script against it, and prints `ok` or `not ok`. The script exits 1 if any verdict is
# not the expected one.
#
# A FAIL counts only when the guard failed for the planted reason: each case names a line
# the guard's output must contain (the matched token, or the reason it printed). A FAIL
# for some other reason, for example a source count of zero, is `not ok`. That is also why
# every planted source tree carries one clean `.ts` file next to the violation.
#
# No seed is committed here: the fake seed is assembled with printf (`S` + 55 x `A`), so
# this file holds no string the seed pattern matches.
#
# The last two sections test the reporting path: guard-summary.sh, fed the logs the guards
# printed above (plus a no-custody PASS log, which no offline case can produce), and the
# guards-report step of .github/workflows/guards.yml, copied here line for line, which
# must turn the fragments into exactly three rows.
#
# Usage: bash scripts/test-guards.sh   (from anywhere; needs bash, grep, tar, pnpm, curl, jq,
# and network access to Horizon testnet, which the no-custody cases read)
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_GUARD="$HERE/no-server-side-signing.sh"
ART_GUARD="$HERE/no-signing-in-published-artifact.sh"
NC_GUARD="$HERE/no-custody.sh"
SUMMARY="$HERE/guard-summary.sh"

# The guards enforce by default (build_started in scan-extensions.sh). Every case runs with
# the variable unset, so the verdicts here are the ones a CI job gets when it forgets it.
# The no-custody overrides are unset too, so the caller's shell cannot change a verdict.
unset TEZGAH_BUILD_STARTED NO_CUSTODY_HORIZON NO_CUSTODY_TEST_CMD

ROOT="$(mktemp -d)"
# The published-artifact guard leaves its mktemp scratch dir for a CI runner to reclaim and
# names it on its "packing ... into <dir>" line. macOS mktemp ignores TMPDIR, so those dirs
# are collected from that line (see expect) and reclaimed here together with ROOT.
GUARD_SCRATCH=()
cleanup() { rm -rf "$ROOT" ${GUARD_SCRATCH[@]+"${GUARD_SCRATCH[@]}"}; }
trap cleanup EXIT

SEED="S$(printf 'A%.0s' $(seq 55))"
CASES=0
FAILURES=0
OUT=""

# expect <PASS|FAIL> <case name> <text the output must contain> <command...>
# Runs the command, takes exit 0 as PASS and anything else as FAIL, and leaves the
# output in OUT for a follow-up refute.
expect() {
  local want="$1" name="$2" needle="$3"
  shift 3
  local rc=0 got="PASS" scratch=""
  OUT="$("$@" 2>&1)" || rc=$?
  scratch="$(sed -n 's/^no-signing-in-published-artifact: packing .* into //p' <<< "$OUT")"
  [ -z "$scratch" ] || GUARD_SCRATCH+=("$scratch")
  [ "$rc" -eq 0 ] || got="FAIL"
  CASES=$((CASES + 1))
  if [ "$got" = "$want" ] && grep -qF -- "$needle" <<< "$OUT"; then
    echo "ok - $name"
  else
    echo "not ok - $name (expected $want with \"$needle\", got $got, exit $rc)"
    printf '%s\n' "$OUT" | sed 's/^/    /'
    FAILURES=$((FAILURES + 1))
  fi
}

# refute <case name> <text the last expect's output must NOT contain>
refute() {
  CASES=$((CASES + 1))
  if grep -qF -- "$2" <<< "$OUT"; then
    echo "not ok - $1 (output contains \"$2\")"
    printf '%s\n' "$OUT" | sed 's/^/    /'
    FAILURES=$((FAILURES + 1))
  else
    echo "ok - $1"
  fi
}

# line1 <case name> <exact first line the last expect's output must have>
line1() {
  local got
  got="$(head -n 1 <<< "$OUT")"
  CASES=$((CASES + 1))
  if [ "$got" = "$2" ]; then
    echo "ok - $1"
  else
    echo "not ok - $1 (first line is \"$got\", expected \"$2\")"
    FAILURES=$((FAILURES + 1))
  fi
}

# count <case name> <fixed text> <n>: exactly <n> lines of the last expect's output contain <text>.
count() {
  local got
  got="$(grep -cF -- "$2" <<< "$OUT" || true)"
  CASES=$((CASES + 1))
  if [ "$got" -eq "$3" ]; then
    echo "ok - $1"
  else
    echo "not ok - $1 ($got line(s) contain \"$2\", expected $3)"
    printf '%s\n' "$OUT" | sed 's/^/    /'
    FAILURES=$((FAILURES + 1))
  fi
}

# keep_log <file>: saves the last expect's output as a guard log for the summary cases.
keep_log() { printf '%s\n' "$OUT" > "$1"; }

new_dir() { mktemp -d "$ROOT/case.XXXXXX"; }

in_dir() {
  local dir="$1"
  shift
  (cd "$dir" && "$@")
}

# src_with <file> <line>: a source tree with one clean .ts file plus <file> holding <line>.
src_with() {
  local d
  d="$(new_dir)"
  printf 'export const total = 1 + 2;\n' > "$d/clean.ts"
  printf '%s\n' "$2" > "$d/$1"
  printf '%s' "$d"
}

# pkg <dir> <files-json>: a throwaway package outside the workspace. dist/, target/, tests/
# and evidence/ all exist on disk and hold only clean code; the `files` list decides which of
# them the tarball carries, so a FAIL can only come from the tarball listing checks.
pkg() {
  local d="$1"
  mkdir -p "$d/dist" "$d/target" "$d/tests" "$d/evidence"
  printf 'export const total = 1 + 2;\n' > "$d/dist/index.js"
  printf 'export const built = true;\n' > "$d/target/out.js"
  printf 'export const planted = 1;\n' > "$d/tests/planted.test.ts"
  printf 'export const planted = 1;\n' > "$d/evidence/planted.ts"
  printf '{"name":"guard-selftest","version":"0.0.0","files":%s}\n' "$2" > "$d/package.json"
}

echo "# no-server-side-signing"
expect PASS "source: a clean .ts passes" "no-server-side-signing: PASS" \
  bash "$SRC_GUARD" "$(src_with index.ts 'export const label = "counter";')"
keep_log "$ROOT/source-pass.log"
expect FAIL "source: Keypair.fromSecret( fails" ":Keypair.fromSecret" \
  bash "$SRC_GUARD" "$(src_with index.ts 'const kp = Keypair.fromSecret(process.env.KEY);')"
keep_log "$ROOT/source-fail.log"
expect FAIL "source: kit.signTransaction(x) fails (the exclusion is gone)" ":signTransaction(" \
  bash "$SRC_GUARD" "$(src_with index.ts 'await kit.signTransaction(x);')"
expect FAIL "source: basicNodeSigner(kp, p) fails" ":basicNodeSigner" \
  bash "$SRC_GUARD" "$(src_with index.ts 'const signer = basicNodeSigner(kp, p);')"
expect FAIL "source: authorizeEntry( fails" ":authorizeEntry(" \
  bash "$SRC_GUARD" "$(src_with index.ts 'await authorizeEntry(entry, kp, until, passphrase);')"
expect FAIL "source: Math.sign(1) fails (documented collision)" ":sign(" \
  bash "$SRC_GUARD" "$(src_with index.ts 'export const s = Math.sign(1);')"
expect FAIL "source: a generated seed inside .json fails" ":$SEED" \
  bash "$SRC_GUARD" "$(src_with config.json "{\"key\": \"$SEED\"}")"
expect FAIL "source: an empty directory fails" "zero SOURCE files" \
  bash "$SRC_GUARD" "$(new_dir)"
expect FAIL "source: a missing directory fails" "does not exist" \
  bash "$SRC_GUARD" "$ROOT/no-such-dir"

echo "# no-signing-in-published-artifact"
D="$(new_dir)"; pkg "$D" '["dist"]'
expect PASS "artifact: a clean dist/index.js passes" "no-signing-in-published-artifact: PASS" \
  bash "$ART_GUARD" "$D"
keep_log "$ROOT/artifact-pass.log"
D="$(new_dir)"; pkg "$D" '["dist", "target"]'
expect FAIL "artifact: target/ in files fails" "contains a node_modules/ or target/ path" \
  bash "$ART_GUARD" "$D"
D="$(new_dir)"; pkg "$D" '["dist", "tests"]'
expect FAIL "artifact: tests/ in files fails" "contains tests/ or evidence/" \
  bash "$ART_GUARD" "$D"
D="$(new_dir)"; pkg "$D" '["dist", "evidence"]'
expect FAIL "artifact: evidence/ in files fails" "contains tests/ or evidence/" \
  bash "$ART_GUARD" "$D"
D="$(new_dir)"
printf '{"name":"guard-selftest","version":"0.0.0"}\n' > "$D/package.json"
expect FAIL "artifact: a package with only package.json fails (no source)" "zero SOURCE files" \
  bash "$ART_GUARD" "$D"
D="$(new_dir)"; mkdir -p "$D/packages/selftest"; pkg "$D/packages/selftest" '["dist"]'
expect PASS "artifact: a path without ./ packs the local directory" "tarball guard-selftest-0.0.0.tgz" \
  in_dir "$D" bash "$ART_GUARD" packages/selftest
refute "artifact: a path without ./ is not resolved as a GitHub repository" "ls-remote"

echo "# no-custody"
# Real testnet transactions from the research lab, all in ledgers long before any run of this
# script: a successful counter payment, a successful fee-signed charge, and a failed one.
PAY_TX=11a0631419b3e92dc2b993bfd4792c1ac70d52a78a1f0e255ab1de0591178e8c
CHARGE_TX=9107931c4f0f0941e20ded52182dbc13b6606688f8845a2ac9bcc2016a61c4e8
FAILED_TX=1a4bea6e6df41a639d92ac0a1617d554d69b75579cb8f5d56b0612edf64c8bb1

receipt() { printf 'no-custody: RECEIPT kind=%s tx=%s\n' "$1" "$2"; }

# custody <receipt lines> [extra source line]: runs the no-custody guard on a source tree with
# one clean .ts file (plus the extra line, if given) and a tests/ dir holding the named test
# file. The fake test command copies <receipt lines> into the receipt file the guard owns.
custody() {
  local d
  d="$(new_dir)"
  mkdir -p "$d/src" "$d/tests"
  printf 'export const total = 1 + 2;\n' > "$d/src/clean.ts"
  [ -z "${2:-}" ] || printf '%s\n' "$2" > "$d/src/wallet.ts"
  printf 'export {};\n' > "$d/tests/no-custody.test.ts"
  printf '%s' "$1" > "$d/receipts"
  env NO_CUSTODY_TEST_CMD="${NC_CMD:-cat '$d/receipts' >> \"\$NO_CUSTODY_RECEIPTS\"}" \
    bash "$NC_GUARD" "$d/src" "$d/tests"
}

expect FAIL "custody: no receipts fails" "reported 0 counter payment(s) and 0 subscription charge(s)" \
  custody ""
expect FAIL "custody: only a payment receipt fails" "reported 1 counter payment(s) and 0 subscription charge(s)" \
  custody "$(receipt payment "$PAY_TX")"
expect FAIL "custody: two old transactions fail (not after the starting ledger)" "it was not produced by this run" \
  custody "$(receipt payment "$PAY_TX"; receipt charge "$CHARGE_TX")"
expect FAIL "custody: a failed transaction as the charge fails" "did not succeed on chain (successful=false)" \
  custody "$(receipt charge "$FAILED_TX"; receipt payment "$PAY_TX")"
UPPER_PAY="$(printf '%s' "$PAY_TX" | tr 'a-f' 'A-F')"
expect FAIL "custody: only malformed receipt lines fail" "reported 0 counter payment(s) and 0 subscription charge(s)" \
  custody "$(receipt payment "$UPPER_PAY"; receipt refund "$CHARGE_TX"; receipt charge "${CHARGE_TX:1}"
    echo "no-custody: RECEIPT tx=$PAY_TX toolkit_addresses=1 destinations_checked=1 signers_checked=1"
    echo "  $(receipt charge "$CHARGE_TX")")"
NC_CMD="exit 1"
expect FAIL "custody: a test command that exits 1 fails" "the no-custody integration test exited 1 (red)" \
  custody ""
NC_CMD=""
expect FAIL "custody: a planted Keypair.random() fails (static half)" "custody smell" \
  custody "" 'const kp = Keypair.random();'
export NO_CUSTODY_HORIZON=http://127.0.0.1:9
expect FAIL "custody: an unreachable Horizon fails closed" "could not read the latest ledger from http://127.0.0.1:9/" \
  custody "$(receipt payment "$PAY_TX"; receipt charge "$CHARGE_TX")"
unset NO_CUSTODY_HORIZON

echo "# guard-summary"
TAB="$(printf '\t')"
# The lines no-custody.sh prints on a green run, for the two lab transactions above.
NC_PASS_LOG="$ROOT/no-custody-pass.log"
{
  echo "no-custody: scanned-files=7 (target dir: packages)"
  echo "no-custody: source-files=5 (of those, code: .ts/.js family, .rs, .html)"
  echo "no-custody: TX kind=payment $PAY_TX https://stellar.expert/explorer/testnet/tx/$PAY_TX"
  echo "no-custody: TX kind=charge $CHARGE_TX https://stellar.expert/explorer/testnet/tx/$CHARGE_TX"
  echo "no-custody: transactions-checked=2"
} > "$NC_PASS_LOG"
# A guard step that died after 50 lines without printing its counts.
LONG_LOG="$ROOT/long-fail.log"
for i in $(seq 50); do echo "log line $i"; done > "$LONG_LOG"

expect PASS "summary: a source PASS log gives its counts" "PASS" \
  bash "$SUMMARY" success "$ROOT/source-pass.log"
line1 "summary: source PASS first line" "PASS${TAB}2 file(s) scanned, 2 of them source code"
refute "summary: a PASS fragment carries no log tail" "no-server-side-signing:"
expect PASS "summary: a source FAIL log gives its counts and the log tail" ":Keypair.fromSecret" \
  bash "$SUMMARY" failure "$ROOT/source-fail.log"
line1 "summary: source FAIL first line" "FAIL${TAB}2 file(s) scanned, 2 of them source code"
expect PASS "summary: an artifact PASS log gives the delegate's counts and the tarball line" "PASS" \
  bash "$SUMMARY" success "$ROOT/artifact-pass.log"
line1 "summary: artifact PASS first line" \
  "PASS${TAB}2 file(s) scanned, 1 of them source code; tarball guard-selftest-0.0.0.tgz holds 2 file(s)"
expect PASS "summary: a no-custody PASS log links both transactions" "PASS" \
  bash "$SUMMARY" success "$NC_PASS_LOG"
line1 "summary: no-custody PASS first line" \
  "PASS${TAB}2 testnet transaction(s) confirmed on Horizon: payment [${PAY_TX:0:6}…${PAY_TX: -6}](https://stellar.expert/explorer/testnet/tx/$PAY_TX) charge [${CHARGE_TX:0:6}…${CHARGE_TX: -6}](https://stellar.expert/explorer/testnet/tx/$CHARGE_TX)"
expect PASS "summary: a step outcome other than success is FAIL" "log line 50" \
  bash "$SUMMARY" cancelled "$LONG_LOG"
line1 "summary: a log without counts gives zero counts" "FAIL${TAB}0 file(s) scanned, 0 of them source code"
count "summary: the FAIL tail is the last 40 log lines" "log line " 40
refute "summary: the FAIL tail starts after line 10" "log line 10"

echo "# guards-report"
# The guards-report step of .github/workflows/guards.yml (plan 6.6), line for line. guards.yml runs it
# under `bash -eo pipefail` in a directory holding fragments/; change both copies together.
# (`read -d ''` rather than `$(cat <<…)`: bash 3.2, the macOS bash, misparses `case … PASS)` inside
# a heredoc in a command substitution. read returns 1 at end of input, hence `|| true`.)
IFS= read -r -d '' REPORT_STEP <<'STEP' || true
F=fragments
verdict() { if [ -f "$1" ]; then head -n 1 "$1" | cut -f1; else echo "NO RESULT"; fi; }
detail()  { if [ -f "$1" ]; then head -n 1 "$1" | cut -f2; else echo "the job did not report"; fi; }
A_V="PASS"; A_D=""
for s in core pos subscription; do
  v="$(verdict "$F/summary-3-$s.md")"
  case "$v" in PASS) ;; FAIL) A_V="FAIL" ;; *) [ "$A_V" = FAIL ] || A_V="NO RESULT" ;; esac
  A_D="${A_D}@tezgah/$s $v ($(detail "$F/summary-3-$s.md")) · "
done
{
  echo "# guards-report"; echo
  echo "Run: $RUN_URL  "; echo "Commit: $COMMIT  "; echo "Generated: $(date -u +%Y-%m-%dT%H:%M:%SZ)"; echo
  echo "| Check | Verdict | What it scanned |"
  echo "|---|---|---|"
  echo "| no-server-side-signing (packages/) | $(verdict "$F/summary-1-no-server-side-signing.md") | $(detail "$F/summary-1-no-server-side-signing.md") |"
  echo "| no-custody (packages/, tests/) | $(verdict "$F/summary-2-no-custody.md") | $(detail "$F/summary-2-no-custody.md") |"
  echo "| no-signing-in-published-artifact | $A_V | ${A_D% · } |"
  for f in "$F"/summary-*.md; do
    if [ -f "$f" ] && [ "$(wc -l < "$f")" -gt 1 ]; then
      echo; echo "<details><summary>$(basename "$f" .md): last log lines</summary>"; echo; echo '```'; tail -n +2 "$f"; echo '```'; echo "</details>"
    fi
  done
} > guards-report.md
cat guards-report.md >> "$GITHUB_STEP_SUMMARY"
STEP

# fragments <dir> [<name>=<success|failure>:<log> ...]: renders each fragment with guard-summary.sh
# into <dir>/fragments, the layout download-artifact (merge-multiple) gives the guards-report job.
fragments() {
  local d="$1" arg rest
  shift
  mkdir -p "$d/fragments"
  for arg in "$@"; do
    rest="${arg#*=}"
    bash "$SUMMARY" "${rest%%:*}" "${rest#*:}" > "$d/fragments/summary-${arg%%=*}.md"
  done
}

# report <dir>: runs the step there, on an empty step summary as a fresh job has, and prints the run
# summary it wrote; exits 1 if guards-report.md is not the same text.
report() {
  : > "$1/step-summary.md"
  (cd "$1" && RUN_URL=https://github.com/egeagus/tezgah/actions/runs/1 COMMIT=0000000 \
    GITHUB_STEP_SUMMARY="$1/step-summary.md" bash -eo pipefail -c "$REPORT_STEP" \
    && cmp -s guards-report.md step-summary.md && cat step-summary.md)
}

SRC_OK="1-no-server-side-signing=success:$ROOT/source-pass.log"
NC_OK="2-no-custody=success:$NC_PASS_LOG"
ART_OK="success:$ROOT/artifact-pass.log"

D="$(new_dir)"
fragments "$D" "$SRC_OK" "$NC_OK" "3-core=$ART_OK" "3-pos=$ART_OK" "3-subscription=$ART_OK"
expect PASS "report: five PASS fragments give the run summary and guards-report.md" "| Check | Verdict | What it scanned |" \
  report "$D"
count "report: exactly three | PASS | cells" "| PASS |" 3
count "report: exactly three check rows" "| no-" 3
line1 "report: the file starts with its heading" "# guards-report"
expect PASS "report: the artifact row lists the three packages on one line" \
  "| no-signing-in-published-artifact | PASS | @tezgah/core PASS (2 file(s) scanned, 1 of them source code; tarball guard-selftest-0.0.0.tgz holds 2 file(s)) · @tezgah/pos PASS (" \
  report "$D"
expect PASS "report: the no-custody row links both transactions" \
  "| no-custody (packages/, tests/) | PASS | 2 testnet transaction(s) confirmed on Horizon: payment [${PAY_TX:0:6}…" \
  report "$D"
refute "report: an all-PASS report has no log tails" "<details>"

D="$(new_dir)"
fragments "$D" "$SRC_OK" "$NC_OK" "3-core=$ART_OK" "3-pos=failure:$ROOT/source-fail.log" "3-subscription=$ART_OK"
expect PASS "report: one FAIL package makes the artifact row FAIL" "| no-signing-in-published-artifact | FAIL | " \
  report "$D"
count "report: a FAIL package leaves two | PASS | cells" "| PASS |" 2
expect PASS "report: the FAIL package's log tail is under the table" "<details><summary>summary-3-pos: last log lines</summary>" \
  report "$D"

D="$(new_dir)"
fragments "$D" "$SRC_OK" "$NC_OK" "3-core=$ART_OK" "3-pos=$ART_OK"
expect PASS "report: a missing package fragment makes the artifact row NO RESULT" "| no-signing-in-published-artifact | NO RESULT | " \
  report "$D"
count "report: the missing package is named in the row" "@tezgah/subscription NO RESULT (the job did not report)" 1
count "report: a missing package still gives three rows" "| no-" 3

D="$(new_dir)"
fragments "$D" "$SRC_OK" "$NC_OK" "3-core=$ART_OK" "3-pos=failure:$ROOT/source-fail.log"
expect PASS "report: FAIL wins over NO RESULT in the artifact row" "| no-signing-in-published-artifact | FAIL | " \
  report "$D"

D="$(new_dir)"
fragments "$D" "$SRC_OK" "3-core=$ART_OK" "3-pos=$ART_OK" "3-subscription=$ART_OK"
expect PASS "report: a missing no-custody fragment is NO RESULT" "| no-custody (packages/, tests/) | NO RESULT | the job did not report |" \
  report "$D"
count "report: a missing guard fragment still gives three rows" "| no-" 3

echo "test-guards: $CASES case(s), $FAILURES not ok"
[ "$FAILURES" -eq 0 ]
