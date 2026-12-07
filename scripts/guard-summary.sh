#!/usr/bin/env bash
# Renders one guard's result as a fragment for guards-report: line 1 is "PASS|FAIL<TAB><what it scanned>",
# and on FAIL the last 40 log lines follow. guards-report assembles the fragments into the single
# three-row table that is both the run summary and guards-report.md (SOW: "three checks marked PASS").
set -euo pipefail
OUTCOME="$1"; LOG="$2"
[ "$OUTCOME" = "success" ] && VERDICT="PASS" || VERDICT="FAIL"
SCANNED="$(grep -oE 'scanned-files=[0-9]+' "$LOG" | tail -n 1 | cut -d= -f2 || true)"
SOURCES="$(grep -oE 'source-files=[0-9]+' "$LOG" | tail -n 1 | cut -d= -f2 || true)"
DETAIL="${SCANNED:-0} file(s) scanned, ${SOURCES:-0} of them source code"
TARBALL="$(grep -oE 'tarball [^ ]+\.tgz holds [0-9]+ file' "$LOG" | tail -n 1 || true)"
[ -n "$TARBALL" ] && DETAIL="${DETAIL}; ${TARBALL}(s)"
TXS="$(grep -E '^no-custody: TX kind=' "$LOG" || true)"
if [ -n "$TXS" ]; then
  DETAIL="$(printf '%s\n' "$TXS" | grep -c .) testnet transaction(s) confirmed on Horizon:"
  while read -r _ _ KINDF HASH URL; do DETAIL="${DETAIL} ${KINDF#kind=} [${HASH:0:6}…${HASH: -6}](${URL})"; done <<< "$TXS"
fi
printf '%s\t%s\n' "$VERDICT" "$DETAIL"
[ "$VERDICT" = "FAIL" ] && tail -n 40 "$LOG"
exit 0
