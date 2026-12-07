#!/usr/bin/env bash
# CI guard: no-server-side-signing
#
# Fails the build if the toolkit source contains any signing call or key material.
# This is the SECONDARY check; the primary guarantee is architectural (the code
# only ever handles an unsigned-then-signed XDR and never receives a key).
#
# Runnable today against any source tree. Usage:
#   ./no-server-side-signing.sh <src-dir>   (default: ./src)
#
# NOTHING IS EXCLUDED. No Tezgah package calls a wallet API: the customer scans
# the QR and signs in their own wallet app, and the subscriber or the scheduler
# signs with their own tools. So every `signTransaction(` fails the build, with
# no carve-out.
#
# An earlier version excluded `signTransaction(` as the sanctioned client-side
# wallet call. That exclusion let `basicNodeSigner(kp).signTransaction(…)`
# through, and every function named `signTransaction`, own definitions
# included. The pattern list also lacked the stellar-sdk 17 signer APIs; in 17.x
# a bare `Keypair` can be passed as the `signTransaction` option without any
# banned token, so `basicNodeSigner` and `KeypairSigner` are now on the list.
#
# TWO WAYS THIS GUARD USED TO BE GREEN WITHOUT GUARDING ANYTHING, both closed here:
#   1. It exited 0 when the target directory did not exist, and it printed PASS
#      when the directory existed but held no file the include list selected. A
#      Week 4 CI job pointed at `./src` while the code lives in
#      `packages/core/src` would have gone green. It now prints the scanned-file
#      count AND the SOURCE-FILE COUNT, and a source count of zero is a FAIL
#      unless enforcement was explicitly turned off with TEZGAH_BUILD_STARTED=0.
#      The gate is the source count, not the scanned count: `.json` is on the
#      scan list and every npm tarball carries a `package.json`, so a scanned
#      count above zero was not evidence that any code had been read.
#   2. The scan ended in `|| true`, which swallowed grep exit codes >= 2, a real
#      scanner error (unreadable path, bad glob) was reported as PASS. grep's
#      "no match" (exit 1) and "error" (exit >= 2) are now told apart.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# The extension list and the file counter are shared with no-custody.sh so the
# two guards cannot drift apart again. See scripts/scan-extensions.sh.
# shellcheck source=./scan-extensions.sh
. "$HERE/scan-extensions.sh"

DIR="${1:-./src}"

if [ ! -d "$DIR" ]; then
  if build_started; then
    echo "no-server-side-signing: FAIL — enforcing (TEZGAH_BUILD_STARTED is not 0) but target dir '$DIR' does not exist."
    echo "A guard with nothing to scan is a build failure, not a pass."
    echo "no-server-side-signing: scanned-files=0"
    echo "no-server-side-signing: source-files=0"
    exit 1
  fi
  echo "no-server-side-signing: SKIP — target dir '$DIR' does not exist yet (TEZGAH_BUILD_STARTED=0)."
  echo "no-server-side-signing: scanned-files=0"
  echo "no-server-side-signing: source-files=0"
  echo "This guard runs against the toolkit source once Week 1 lands."
  exit 0
fi

SCANNED="$(count_scanned_files "$DIR")"
SOURCES="$(count_source_files "$DIR")"
echo "no-server-side-signing: scanned-files=$SCANNED (target dir: $DIR)"
echo "no-server-side-signing: source-files=$SOURCES (of those, code: .ts/.js family, .rs, .html)"

if [ "$SOURCES" -eq 0 ]; then
  if build_started; then
    echo "no-server-side-signing: FAIL — zero SOURCE files under '$DIR' ($SCANNED file(s) matched the wider scan surface)."
    echo "A guard that finds no violation in no code is not a passing guard, and a manifest"
    echo "is not code: every npm tarball carries a package.json, so a non-zero scanned count"
    echo "on its own proves nothing. Check that the CI job points at the directory the"
    echo "toolkit source actually lives in."
    exit 1
  fi
  echo "no-server-side-signing: SKIP — no source files to scan yet (TEZGAH_BUILD_STARTED=0)."
  exit 0
fi

# Patterns that indicate server-side signing or key material in the toolkit.
# Longest alternatives first so ERE leftmost-longest picks the specific token.
#
# `signAuthEntr(ies|y)\(` covers BOTH spellings deliberately. The SEP-43 and
# stellar-wallets-kit interface is `signAuthEntry` (SINGULAR); an earlier version
# of this list carried only the plural `signAuthEntries(`, and `\bsign\(` does not
# catch the singular either, so the real interface name was the one spelling the
# guard could not see. `ies` is listed before `y` so an engine that resolves
# alternation left-to-right rather than leftmost-longest still matches the plural.
#
# Known collision: `Math.sign(` fails (`\b` sits between `.` and `s`). The coding
# rule is to use a comparison instead.
PATTERNS='(Keypair\.fromSecret|fromRawEd25519Seed|signAuthEntr(ies|y)\(|signTransaction\(|basicNodeSigner|KeypairSigner|authorizeEntry\(|authorizeInvocation\(|signDecorated\(|signPayloadDecorated\(|signMessage\(|rawSecretKey\(|\.secret\(\)|\bsign\(|\bS[A-Z2-7]{55}\b)'

# -o prints one line per match as `file:line:token`, and every match is a hit.
#
# The extension list lives in scan-extensions.sh and is load-bearing, not
# incidental: `no-signing-in-published-artifact` reuses this scanner over an
# unpacked npm tarball, and a published package is not just the hand-written
# sources, a dual ESM/CJS build ships `dist/index.cjs`, and D2 is a static PWA
# whose client code most plausibly lives in an inline `<script>` in `index.html`.
RAW=""
rc=0
RAW="$(grep -rnoE "$PATTERNS" "$DIR" "${SCAN_INCLUDES[@]}" "${SCAN_EXCLUDES[@]}")" || rc=$?

# grep: 0 = matched, 1 = no match, >= 2 = the scanner itself failed.
if [ "$rc" -ge 2 ]; then
  echo "no-server-side-signing: FAIL — scanner error (grep exited $rc)."
  echo "This is NOT a pass. An unreadable path or a bad glob must fail the build"
  echo "rather than be swallowed into a green check."
  exit 1
fi

HITS="$RAW"

if [ -n "$HITS" ]; then
  echo "no-server-side-signing: FAIL — signing/key material found in toolkit:"
  echo "$HITS"
  exit 1
fi

echo "no-server-side-signing: PASS — no signing call or key material in $SCANNED scanned file(s) under $DIR ($SOURCES of them source)."
