#!/usr/bin/env bash
# CI guard: no-signing-in-published-artifact
#
# Closes a hole that was declared and then left open: `no-server-side-signing`
# scans a source DIRECTORY, so a hostile reader can point at a dev script that
# lives outside that directory and observe that CI is still green. This job
# instead scans WHAT WOULD ACTUALLY BE PUBLISHED: it runs `npm pack`, unpacks the
# resulting tarball, and runs the exact same token scan over its contents.
#
# The evidence harness that signs `charge` to produce the landed subscription tx
# hashes is a dev script that is never packed, and this job is what proves it,
# rather than an assertion.
#
# ONE PACKAGE PER RUN. Three packages are published (@tezgah/core,
# @tezgah/pos, @tezgah/subscription) and this script takes a SINGLE package
# directory, so the CI job runs it once per package. Pointing it at the repo root
# once would scan the root manifest and leave two of the three unscanned.
#
# Usage: ./no-signing-in-published-artifact.sh <package-dir>   (default: .)
#
# Environment:
#   TEZGAH_BUILD_STARTED=0   the ONLY way to get the pre-build SKIP back. Unset
#                            (or anything else) means enforce, so a missing
#                            package.json is a FAIL and a mis-pointed CI job
#                            cannot report a green check for a package it never
#                            packed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=./scan-extensions.sh
. "$HERE/scan-extensions.sh"

PKG_DIR="${1:-.}"

if [ ! -f "$PKG_DIR/package.json" ]; then
  if build_started; then
    echo "no-signing-in-published-artifact: FAIL — enforcing (TEZGAH_BUILD_STARTED is not 0) but no package.json at '$PKG_DIR'."
    echo "Nothing was packed, so nothing was scanned. That is a build failure, not a"
    echo "pass: check that the job points at the package directory."
    echo "no-signing-in-published-artifact: scanned-files=0"
    echo "no-signing-in-published-artifact: source-files=0"
    exit 1
  fi
  echo "no-signing-in-published-artifact: SKIP — no package.json at '$PKG_DIR' (TEZGAH_BUILD_STARTED=0)."
  echo "no-signing-in-published-artifact: scanned-files=0"
  echo "no-signing-in-published-artifact: source-files=0"
  echo "This guard runs against the packed tarball once the packages exist in Week 4."
  exit 0
fi

WORK="$(mktemp -d)"
echo "no-signing-in-published-artifact: packing '$PKG_DIR' into $WORK"

# --silent keeps npm's own chatter out of the captured filename.
TARBALL_NAME="$(npm pack --silent --pack-destination "$WORK" "$PKG_DIR")"
TARBALL="$WORK/$TARBALL_NAME"

if [ ! -f "$TARBALL" ]; then
  echo "no-signing-in-published-artifact: FAIL — npm pack produced no tarball."
  exit 1
fi

tar -xzf "$TARBALL" -C "$WORK"

# npm tarballs always unpack under a single top-level `package/` directory.
if [ ! -d "$WORK/package" ]; then
  echo "no-signing-in-published-artifact: FAIL — unexpected tarball layout in $TARBALL."
  exit 1
fi

echo "no-signing-in-published-artifact: scanning published contents of $TARBALL_NAME"

# The delegate prints its own `scanned-files=N` and `source-files=N` lines over the
# UNPACKED tarball and fails on a SOURCE count of zero, so "the tarball shipped no
# code this scanner can read" is a failure here too, not a silent green. The gate
# is the source count precisely because of this job: every npm tarball contains a
# `package.json`, and `.json` is on the scan list, so `scanned-files >= 1` was
# unconditionally true here and proved nothing at all.
"$HERE/no-server-side-signing.sh" "$WORK/package"

echo "no-signing-in-published-artifact: PASS — the published artifact of '$PKG_DIR' contains no signing call or key material."
echo "no-signing-in-published-artifact: NOTE — scratch dir $WORK is left for the CI runner to reclaim."
