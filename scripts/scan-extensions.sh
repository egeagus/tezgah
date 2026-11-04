#!/usr/bin/env bash
# Shared scan surface for the Tezgah CI guards.
#
# WHY THIS FILE EXISTS: `no-server-side-signing.sh` and `no-custody.sh` guard the
# same claim ("the toolkit never holds a key") over the same tree. When the two
# kept private extension lists they drifted: `*.cjs` and `*.json` were added to
# one and never carried to the other, so a `Keypair.fromSecret` in `dist/index.cjs`
# or a `TOOLKIT_SECRET` in a JSON config failed one guard and passed the other.
# The list lives here once so a fix to it cannot fail to reach both callers.
#
# WHAT IS ON THE LIST AND WHY:
#   .ts .mts .cts .tsx .js .mjs .cjs .jsx  hand-written and built JavaScript /
#     TypeScript, both module systems. A dual ESM/CJS publish ships `dist/index.cjs`
#     alongside `dist/index.mjs`; scanning only one half is not scanning the build.
#   .rs                                     the Soroban contract.
#   .html .htm                              D2 is a static PWA a merchant can open
#     from a file. An inline `<script>` in `index.html` is the most likely home for
#     that client code, and it was not being scanned at all before this list.
#   .json .toml .yml .yaml .env             a raw `S…` seed or a `TOOLKIT_SECRET`
#     is key material regardless of the extension it hides behind; config, lockfiles,
#     CI workflows and `.env` files are where one actually gets pasted.
#
# `dist/` is deliberately NOT excluded, the built artifact is exactly what the
# published-artifact guard is about. `node_modules`, `.git` and `target/` are
# excluded because they are dependency and build-tool output, not toolkit code
# (and `@stellar/stellar-sdk` legitimately contains `Keypair.fromSecret`).

# The list is split in two halves because they answer different questions.
# SOURCE_INCLUDES is code: hand-written or emitted by a build. CONFIG_INCLUDES
# is where a pasted secret hides. BOTH halves are scanned; only the source half
# is COUNTED as evidence that the guard looked at anything (see
# count_source_files below for why that distinction is load-bearing).
SOURCE_INCLUDES=(
  --include='*.ts'   --include='*.mts'  --include='*.cts'  --include='*.tsx'
  --include='*.js'   --include='*.mjs'  --include='*.cjs'  --include='*.jsx'
  --include='*.rs'
  --include='*.html' --include='*.htm'
)

CONFIG_INCLUDES=(
  --include='*.json' --include='*.toml' --include='*.yml'  --include='*.yaml'
  --include='.env'   --include='.env.*' --include='*.env'
)

# The scan surface is still ONE list, assembled from the two halves rather than
# written out a second time, so the halves cannot drift from the whole.
SCAN_INCLUDES=("${SOURCE_INCLUDES[@]}" "${CONFIG_INCLUDES[@]}")

SCAN_EXCLUDES=(
  --exclude-dir='node_modules'
  --exclude-dir='.git'
  --exclude-dir='target'
)

# _count_matching <dir> <include-arg>...
#
# Prints the number of files the given include arguments actually select under
# <dir>. It is computed BY grep with the very same include arguments, not by a
# second copy of the extensions in a find expression, so a count can never
# describe a different surface than the scan does.
# (A zero-byte file is not counted; it also cannot contain a key.)
#
# The `|| true` here is safe in a way the one this round removed from the scan was
# not: grep exits 1 when nothing matched, and callers run under `set -euo pipefail`,
# so without it a legitimately empty tree would kill the guard before it could
# print WHY it failed. Any other grep failure also lands here as a count of 0,
# which the callers treat as a FAIL, it degrades to the strict side, not the
# green side. The scan itself, below in each caller, still distinguishes grep's
# "no match" (exit 1) from "scanner error" (exit >= 2).
_count_matching() {
  local dir="$1"
  shift
  local list=""
  list="$(grep -rl '' "$dir" "$@" "${SCAN_EXCLUDES[@]}" 2>/dev/null)" || true
  if [ -z "$list" ]; then
    printf '0'
  else
    printf '%s\n' "$list" | wc -l | tr -d ' '
  fi
}

# count_scanned_files <dir>
#
# Every file the scan actually reads: source plus config. Reported for
# transparency, it says how wide the scan was, but it is NOT the gate.
count_scanned_files() {
  _count_matching "$1" "${SCAN_INCLUDES[@]}"
}

# count_source_files <dir>
#
# The SOURCE half only, and this is the number every caller gates on.
#
# WHY THE GATE IS NOT count_scanned_files: `scanned-files=N > 0` was offered as
# the answer to "the guard was green because it scanned nothing", and it did not
# answer it. `.json` is on the scan list and EVERY npm tarball contains a
# `package.json`, so for `no-signing-in-published-artifact`, which scans an
# unpacked tarball: N >= 1 was unconditional and the check passed by
# construction, not by evidence. A tarball carrying a manifest and no code at
# all cleared it. Counting only code (`.ts .mts .cts .tsx .js .mjs .cjs .jsx
# .rs .html .htm`) makes zero mean "there was no code here to scan", which is
# the thing the check was supposed to catch. Config files are still scanned, 
# a pasted seed is key material wherever it hides, they are just not evidence
# that any scanning happened.
count_source_files() {
  _count_matching "$1" "${SOURCE_INCLUDES[@]}"
}

# build_started
#
# THE DEFAULT IS ENFORCE. An unset TEZGAH_BUILD_STARTED means the guards enforce;
# the pre-build SKIP has to be asked for explicitly with TEZGAH_BUILD_STARTED=0.
# Any other value: including a typo: enforces, because the failure mode worth
# preventing is a disarmed guard, not an over-strict one.
#
# WHY IT IS THIS WAY ROUND: the default used to be 0, which made the whole guard
# set fail-open. A missing target directory, a zero file count, and the strong
# `no-custody` integration test were all skipped with exit 0 whenever nobody had
# set the variable, and nothing in the repository set it, so that was every run.
# A CI job that forgets one line of `env:` is exactly the failure mode these
# scripts were rewritten to close, one level up. Forgetting it now fails the
# build instead of silently disarming it.
#
# `.github/workflows/guards.yml` sets the flag to 1 explicitly anyway, so the
# value CI runs under is visible in the workflow rather than inherited from this
# default, and turning enforcement off has to be a legible edit to that file.
build_started() {
  [ "${TEZGAH_BUILD_STARTED:-1}" != "0" ]
}
