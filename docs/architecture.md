# Architecture

Tezgah is three npm packages, a set of testnet scripts that produce the evidence, and three CI
checks that hold the whole repository to one rule: no Tezgah code ever holds, receives or transmits
a private key.

The two halves, the counter (`@tezgah/core` and `@tezgah/pos`) and the dunning contract
(`@tezgah/subscription`), share the repository and that rule. They share no code.

## Layout

```
packages/
  core/            @tezgah/core: order states, muxed and memo order IDs, Horizon polling (TypeScript, published as dist/)
  pos/             @tezgah/pos: the counter app, a static PWA (Vite, plain TypeScript; published as source)
  subscription/    @tezgah/subscription: the Soroban contract (contract/), its committed WASM (wasm/)
                   and the TypeScript bindings generated from the deployed contract (src/, published as dist/)
tests/             testnet tests: the no-custody integration test, core on testnet, the counter app end to end
evidence/          the scripts that produce the scripted testnet transactions in EVIDENCE.md, and their records
scripts/           the three guard scripts, their shared scan surface, the summary renderer and the self-test
.github/workflows/ guards.yml (the three checks) and tests.yml (unit, contract and secret-scan jobs)
docs/              this file, guards.md and evidence-run.md
```

`tests/` and `evidence/` sign with throwaway testnet keys. Both sit outside `packages/`, so outside
the source scan, and `no-signing-in-published-artifact` proves that neither reaches a published
package. See [guards.md](guards.md).

```mermaid
flowchart LR
  subgraph merchant_device["Merchant's tablet or phone (browser)"]
    POS["@tezgah/pos<br/>counter app"] --> CORE["@tezgah/core"]
  end
  CORE -- "HTTPS GET only" --> HZ["Horizon<br/>(public testnet or self-hosted)"]
  WALLET["Customer's wallet<br/>(holds the customer's key)"] -- "signed payment" --> LEDGER[("Stellar testnet ledger")]
  HZ --- LEDGER
  SUBW["Subscriber's wallet"] -- "subscribe, approve, cancel" --> C["@tezgah/subscription<br/>contract instance"]
  SCHED["Scheduler with a fee-only account<br/>(the merchant's; out of scope)"] -- "charge, sweep" --> C
  C --- LEDGER
  C -- "transfer_from: subscriber to merchant" --> MERCHANT["Merchant's account"]
  WALLET -. "USDC straight to" .-> MERCHANT
```

## The counter

### Data flow

The shopkeeper types an amount, the app shows a payment request, the customer pays from their own
wallet, and the app reads the result from the ledger. Nothing in between belongs to Tezgah.

```mermaid
sequenceDiagram
  actor Shop as Shopkeeper
  participant POS as @tezgah/pos
  participant Core as @tezgah/core
  participant HZ as Horizon
  actor Cust as Customer wallet
  participant L as Ledger

  Shop->>POS: amount, Create QR
  POS->>Core: createOrder(merchant, amount, mode)
  Core->>HZ: GET / (network and latest ledger)
  HZ-->>Core: testnet, ledger N closed at T
  Core-->>POS: order: random 8-digit id, expires at T + 15 min (ledger time)
  POS->>Core: watcher.track(order), before the request is shown
  POS-->>Shop: SEP-7 request built with Sep7Pay (QR, Copy payment request, Copy address and amount)
  Cust->>L: payment signed in the customer's own wallet, to M... or to G... with the order id as memo
  loop every 5 s while an order is open, every 30 s when all are final
    Core->>HZ: GET /accounts/G/payments?cursor=c&order=asc&limit=200&join=transactions
    HZ-->>Core: payments after the cursor
    Core->>Core: classify each record, add it to its order, re-judge the state
  end
  Core-->>POS: order changed
  POS-->>Shop: CONFIRMED, UNDERPAID, OVERPAID, WRONG_ASSET or EXPIRED, with the transaction hashes
```

- **Order identification.** Each order gets a muxed address (`M…`: the merchant's `G…` plus the
  numeric order id). In memo mode the same order is redrawn as the plain `G…` with the order id as a
  `MEMO_TEXT` memo. Core matches a payment by its muxed id if it has one, otherwise by a text or id
  memo whose value is the order id, so a payment to either form of the same order counts.
- **The request.** `@tezgah/pos` builds it with `Sep7Pay` from `@stellar/typescript-wallet-sdk` and
  only re-encodes `+` as `%20` in the query; it writes no URI builder. The wallet SDK is loaded with a
  dynamic `import()` and prefetched once the app is idle, because it is large (about 440 KB gzip)
  and only the order screen needs it.
- **Reading.** Core polls Horizon with plain `fetch`. One cursor per merchant: every payment record
  is read once, in ledger order, and the cursor moves only past records that were processed. A failed
  poll leaves the cursor where it was, so the next successful poll re-reads whatever landed during a
  network drop. Failed polls back off exponentially up to 60 seconds.
- **Network check.** Every Horizon root read checks `network_passphrase`. An endpoint for another
  network fails with `WRONG_NETWORK` instead of silently matching nothing.
- **Expiry in ledger time.** `expiresAt` is the close time of the latest ledger at creation plus the
  TTL. A payment counts if its ledger closed at or before `expiresAt`. When an order is due, the watcher
  reads the Horizon root **before** draining the payments, so every ledger up to the root's close time
  has been read when the order is made final. The device clock is only used to estimate when to look.
- **State.** The state follows the total of Circle USDC (issuer `GBBD47IF…LLFLA5`) received before
  expiry, compared to the stroop with `bigint` arithmetic. For a path payment it is the USDC the
  merchant received. Any other asset is flagged for refund and never counted. A later payment is
  listed as late and changes nothing.
- **On the device.** Settings, orders and the cursor live in `localStorage`, keyed by merchant
  (`tezgah.settings`, `tezgah.orders.<G>`, `tezgah.cursor.<G>`). There is no other storage.

### What is published, and where the demo comes from

`@tezgah/core` is published as compiled `dist/`. `@tezgah/pos` is published as its **source**
(`index.html`, `src/`, `public/`, `vite.config.ts`, `tsconfig.json`); a merchant builds it with
`VITE_TEZGAH_MERCHANT=<G…>` and hosts the static `dist/` anywhere. The built bundle is never
published, because it bundles `@stellar/stellar-sdk`, whose signing code (unused by the app) would
fail the published-artifact check. The demo is such a build, with the evidence merchant as its
default merchant, deployed as static files to a free static host.

## The dunning contract

### Data flow

```mermaid
sequenceDiagram
  actor Sub as Subscriber
  participant C as Contract instance
  participant T as USDC token (SAC)
  actor Fee as Fee-only account
  actor M as Merchant

  Sub->>C: subscribe(subscriber), signed by the subscriber
  C-->>Sub: id
  Sub->>T: approve(subscriber, contract, N periods, expiry)
  Fee->>C: charge(id), signed only by the fee account
  C->>T: balance and allowance check
  alt both cover the plan amount
    C->>T: try_transfer_from(contract, subscriber, merchant, amount)
    T-->>M: exactly the plan amount
    C-->>C: Active, failures 0, event charged
  else shortfall or transfer error
    C-->>C: PastDue, reason, failures + 1, next retry time, event charge_failed
  end
  Sub->>C: cancel(id), signed by the subscriber: Canceled, BySubscriber, event canceled
```

- **One instance per merchant plan.** The plan (merchant, token, amount, interval, retry delays,
  grace) is fixed in `__constructor`. There is no admin, no setter and no upgrade function, so nobody
  can redirect funds; a fix ships as a new deployment and subscribers approve again.
- **Who signs what.** `subscribe` and `cancel` need the subscriber's signature. `charge` and `sweep`
  need no signature at all: anyone may call them, and they can only move the fixed amount to the
  fixed merchant. The contract authorises its own `transfer_from` as the approved spender. A live
  merchant's scheduler therefore needs a fee-paying account, not the merchant's key.
- **Funds never rest in the contract.** `try_transfer_from` moves USDC straight from subscriber to
  merchant. A token error is caught and stored as `TransferFailed` (with the token's error code)
  instead of reverting.
- **Refusals.** Functions return `Result<_, SubscriptionError>` with frozen codes: 1 `NotFound`,
  2 `TooEarly`, 3 `AlreadyCanceled`, 4 `InvalidPlan`. A refused call reverts and emits nothing; a
  recorded failure is a **successful** transaction that writes `PastDue` and emits `charge_failed`.
- **Events.** `charged`, `charge_failed` and `canceled` all carry `reason`, `failures` and
  `next_retry_at`. They are declared with `sparse = false`, so a `None` stays in the event as an
  explicit void key instead of being dropped.

### States

```mermaid
stateDiagram-v2
  [*] --> Active: subscribe
  Active --> Active: charge succeeds
  Active --> PastDue: charge fails (reason, failures 1)
  PastDue --> Active: a retry succeeds (new period from when it lands)
  PastDue --> PastDue: a retry fails (failures + 1)
  PastDue --> Expired: last retry failed and grace is over (derived, not stored)
  Expired --> Canceled: the next charge or sweep
  Active --> Canceled: cancel (BySubscriber)
  PastDue --> Canceled: cancel (BySubscriber)
  Canceled --> [*]
```

`Expired` is what `status(id)` reports between the end of grace after the last retry and the
transaction that writes `Canceled`; the stored state is still `PastDue`. `is_entitled(id)` is one
formula for every state: not `Canceled`, paid at least once, and `now < paid_until + grace`.

## What runs where

| Piece | Where it runs | When | Key it holds |
|---|---|---|---|
| `@tezgah/pos` and `@tezgah/core` | the merchant's browser, from static files | while the app is open | none |
| Horizon | SDF's public testnet Horizon, or the merchant's own | always, not Tezgah's | none |
| Customer wallet | the customer's device | when the customer pays | the customer's, never leaves the wallet |
| Contract instance | the Stellar testnet ledger | only inside a transaction someone sends | none |
| Scheduler for `charge(id)` | the merchant's own (out of scope) | when a charge is due | a fee-only account's |
| CI checks | GitHub Actions | on push and pull request | throwaway testnet keys, in Actions secrets, in one step's env |
| `evidence/` scripts | the builder's machine | once per evidence run ([evidence-run.md](evidence-run.md)) | throwaway testnet keys, in a secrets directory outside the repository |

### Trust boundaries

- **The toolkit boundary is `packages/`.** Code there never asks for, creates or stores a key. The
  source scan, the packed-tarball scan and the no-custody static half check this on every build.
- **The signing boundary is the wallet.** A counter payment is signed in the customer's wallet; a
  subscription is signed by the subscriber; a charge by a fee-only account that holds no USDC
  trustline, so it can neither hold nor receive the plan's asset.
- **The data boundary is Horizon.** Core trusts the Horizon the merchant configures to report the
  ledger, and checks only that it serves testnet. A merchant who does not trust SDF's instance can
  point the app at their own.
- **Test keys stay outside the toolkit.** `tests/` and `evidence/` sign with builder-owned, throwaway
  testnet accounts. Their secrets live in GitHub Actions secrets and on the builder's machine, never in
  the repository and never in a published package.

## Why nothing has to keep running after day 30

Nothing of Tezgah's is a service:

- the counter app is static files, and the npm package is its source, so any merchant can build and
  host it without Tezgah; if the demo host disappears, nothing else depends on it;
- core talks to Horizon directly from the browser; there is no Tezgah backend, account, API key,
  queue or database;
- the contract never runs on its own: it acts only when a subscriber, the merchant's scheduler or
  anyone else sends a transaction, and it has no admin who would have to stay reachable;
- the evidence run is finished and recorded in `evidence/runs/`; its scripts are re-run only by hand
  (after a testnet reset, for example);
- the CI workflows run on push and pull request only; neither has a `schedule` trigger.

## Fail-closed guards

The three checks are written to fail red rather than pass green when something is missing:

- a missing target directory, a missing `package.json`, zero source files, a scanner error, a red
  integration test and a receipt Horizon cannot confirm are all failures;
- the gate is the count of **source** files, not of all scanned files, because every npm tarball
  carries a `package.json` and a manifest is not code;
- enforcement is the default: only `TEZGAH_BUILD_STARTED=0` turns a missing target into a `SKIP`,
  and the workflow sets the flag to `"1"` explicitly;
- every guard step runs under `bash -eo pipefail`, so `guard | tee guard.log` fails when the guard
  fails;
- the no-custody guard does not take the test's word: it confirms every reported transaction on
  Horizon itself.

The details, patterns and arguments are in [guards.md](guards.md).

## Decision record (short)

| Decision | Chosen | Rejected, and why |
|---|---|---|
| How core reads payments | Polling `/accounts/{G}/payments` with a stored cursor | Streaming (SSE): its own reconnect, dedup and catch-up logic, and a separate path for expiry; polling is one loop for live updates, recovery and expiry, at up to 5 s of delay |
| When an order expires | Ledger close time at creation plus the TTL | The device clock, which a counter tablet may have wrong by minutes |
| Order ids | Random 8-digit numbers | A per-device counter (two devices collide); 13-digit timestamps (too long to type as a memo) |
| Memo type in the request | `MEMO_TEXT`, and core matches text or id memos | `MEMO_ID` only: xBull refuses any other `memo_type` than `MEMO_TEXT` |
| Payment request | `Sep7Pay` as is, `+` re-encoded as `%20` | A Tezgah URI builder; the raw `+`, which a wallet decoding with `decodeURIComponent` misreads |
| `@tezgah/pos` on npm | The app's source | The built bundle, which contains the SDK's signing code and would fail the published-artifact check |
| Contract shape | One instance per plan, plan fixed in the constructor, no admin, no upgrade | A shared instance or an admin, which could redirect funds |
| Retry policy | `retry_delays` and `grace` as durations in the constructor | Multiples of the interval, which a monthly plan with 1, 3 and 7 days could not express |
| When `Canceled` is written | The first `charge` or `sweep` after the last retry failed **and** grace is over; earlier, `TooEarly` | Cancelling as soon as retries run out, which contradicts the derived `Expired` when grace outlasts the retries |
| Event maps | `sparse = false`: `reason`, `failures` and `next_retry_at` on all three events | The sparse default, which drops `None` fields from the events |
| CI's contract and merchant | A separate CI instance and CI merchant | Sharing the evidence instance, which would bury the evidence run under CI calls |
| What the no-custody guard checks | Every receipt on Horizon: exists, succeeded, newer than the run, one signature; the custody claims are the test's assertions | HTTP 200 on the last receipt only (accepts failed, old or foreign transactions); re-deriving every assertion in the guard |
| How the artifact guard packs | `pnpm -C <dir> pack` | `npm pack packages/x`, which npm reads as a GitHub shorthand |
| Run summary | One `guards-report` job writes one three-row table, also committed as `guards-report.md` | Every guard job writing its own summary, which shows more than three PASS headings |
| Refused calls on chain | Re-send with the footprint of an earlier successful charge, without simulation | Hand-built footprints, which fail with a storage error instead of the contract error |
