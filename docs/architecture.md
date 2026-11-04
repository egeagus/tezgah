# Architecture

**The toolkit is not built yet.** What exists in this repository is the enforcement
surface: four shell guards and the workflow that runs three of them. This file records
what that surface is and how it is shaped.

## Why the guards exist before the code

Each guard names one property the toolkit has to hold and fails the build when it does
not. They are written first so that the first commit of real code is already under them,
rather than being audited afterwards.

## Fail closed, not fail quiet

A guard that exits 0 because it could not find anything to scan is not a guard, it is a
green tick. Every script here treats an absent target and an empty scan as failures.

`TEZGAH_BUILD_STARTED` is the one lever that changes this. While it is `0` a missing
directory is a `SKIP` with the reason printed. At any other value, including unset, the
same condition is a `FAIL`. The workflow sets it to `"1"` explicitly rather than relying
on the default, so the strong form cannot be skipped by an environment that forgot to
set it.

## The shared scan surface

`scripts/scan-extensions.sh` is not a job. It holds the extension list, the file
counters and the enforcement flag that the other guards read.

It exists because `no-server-side-signing.sh` and `no-custody.sh` guard the same claim
over the same tree, and when each kept its own list the two drifted: `.cjs` and `.json`
were added to one and never carried to the other, so a `Keypair.fromSecret` in
`dist/index.cjs` failed one guard and passed the other. The list lives in one file so a
fix to it cannot fail to reach both callers.

What is on it, and why:

| Extensions | Reason |
| --- | --- |
| `.ts .mts .cts .tsx .js .mjs .cjs .jsx` | Hand written and built JavaScript and TypeScript, both module systems. A dual ESM and CJS publish ships `dist/index.cjs` beside `dist/index.mjs`, and scanning one half is not scanning the build. |
| `.rs` | The Soroban contract. |
| `.html .htm` | The static page a merchant can open from a file. An inline `<script>` there is the most likely home for client code and was not being scanned at all before this list existed. |

## The workflow

`.github/workflows/guards.yml` runs three jobs. `no-signing-in-published-artifact` takes
a single package directory, and three packages are published, so that job runs three
times rather than once at the repository root. A single root run would scan the root
manifest and leave two of the three unscanned.

## Layout

```
scripts/
  scan-extensions.sh                 the shared surface, not a job
  no-server-side-signing.sh          job
  no-custody.sh                      job
  no-signing-in-published-artifact.sh  job
.github/workflows/guards.yml
```

See [guards.md](guards.md).
