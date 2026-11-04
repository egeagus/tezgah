# Guards

Three jobs plus the shared surface they read. Each takes its target as an argument and
none has a default, so a path added later without being listed shows up as an omission
in the workflow file rather than being silently unscanned.

```
./scripts/no-server-side-signing.sh <path> [<path> ...]
./scripts/no-custody.sh <path>
./scripts/no-signing-in-published-artifact.sh <package dir>
```

## `no-server-side-signing`

Grep based and runnable today. Fails on a signing call or on key material appearing in
the scan surface: `sign(`, `Keypair.fromSecret`, `fromRawEd25519Seed`, and a StrKey seed
matching `\bS[A-Z2-7]{55}\b`.

The seed pattern is case sensitive on purpose. A StrKey secret seed is uppercase base32
by definition, and matching case insensitively would fire on any 56 character lowercase
word and make the guard useless.

Before trusting `\b`, the script proves the grep engine honours it, because `\b` is a
GNU extension rather than POSIX. If the engine treats it as anything else, every pattern
below would match nothing and the guard would pass everything silently. It prefers
`ggrep` when one is installed.

## `no-custody`

Two halves.

The static half is a smell check: a toolkit owned keypair is a custody red flag.

The strong half runs the integration test rather than asserting that it exists. It
looks for a `no-custody` test file, runs it, and requires a receipt line of the form

```
no-custody: RECEIPT tx=<64 hex> toolkit_addresses=<n> destinations_checked=<n> signers_checked=<n>
```

then resolves that transaction hash against Horizon and requires HTTP 200. A test that
exits 0 without emitting a valid receipt is a failure, and so is a receipt whose hash
does not resolve.

An earlier version asserted a property of a filename rather than of an address. This one
runs the test.

## `no-signing-in-published-artifact`

Closes a hole the directory scan leaves open: `no-server-side-signing` scans a source
directory, so a dev script living outside that directory can be pointed at while CI
stays green.

This job scans what would actually be published. It runs `npm pack`, unpacks the
resulting tarball, and runs the same token scan over its contents. The evidence harness
that signs to produce landed transaction hashes is a dev script that is never packed,
and this job is what establishes that rather than a sentence claiming it.

One package per run. It takes a single package directory and the workflow runs it once
per published package.

## The enforcement flag

`TEZGAH_BUILD_STARTED=0` turns a missing target into a `SKIP` with the reason printed.
Any other value, including unset, turns the same condition into a `FAIL`. See
[architecture.md](architecture.md).
