<div align="center">

<img src="assets/banner.png" alt="Tezgah" width="100%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
  <img src="assets/logo-light.png" alt="Tezgah" height="46">
</picture>

### Prove a payment's state instead of being told it.

An open-source USDC toolkit on Stellar that never holds a key: a counter app that confirms a specific order on the merchant's device, and a Soroban contract that records why and when a subscription charge failed.
Stellar testnet only.

**Website:** [tezgah-site-inky.vercel.app](https://tezgah-site-inky.vercel.app)

[![Stellar](https://img.shields.io/badge/Stellar-testnet%20only-7B3FE4)](https://stellar.org)
[![USDC](https://img.shields.io/badge/USDC-Circle%20issuer%20only-2775CA)](https://www.circle.com/usdc)
[![Packages](https://img.shields.io/badge/npm-3%20packages-CB3837?logo=npm&logoColor=white)](#the-three-packages)
[![Checks](https://img.shields.io/badge/CI-3%20custody%20checks-3FB950)](#how-custody-is-enforced)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

</div>

---

## What Tezgah is

A merchant who receives USDC on Stellar can see money arrive in their wallet, but cannot see whether a specific order was paid in full, in the right asset, without a vendor's backend doing the matching. Tezgah closes that gap in two places, under one principle: a merchant should be able to prove a payment's state, not be told it.

- **At the counter.** `@tezgah/core` and `@tezgah/pos` confirm an exact USDC order on the merchant's own device. There is no Tezgah server, no vendor account and no API key: the app reads the ledger from a Horizon endpoint the merchant configures.
- **In subscriptions.** `@tezgah/subscription` is a Soroban contract that holds the failure half of a subscription: a retry schedule with an on-chain refusal of early calls, a failure count and the reason each charge failed, where a subscriber can check them.

The customer signs in their own wallet and the money goes straight to the merchant's account; a subscription charge moves USDC straight from the subscriber to the merchant. Tezgah never holds, receives or transmits a private key, and three CI checks enforce that ([below](#how-custody-is-enforced)).

The two halves share a repository, a builder and that principle. They share no code. A café that takes counter payments and sells a monthly membership would use both; a shop without memberships uses only the counter.

Everything here runs on Stellar **testnet**. Every payment and every stored state in the evidence has a testnet transaction you can open; what the chain cannot show (the counter's labels and the grace-window check) is shown in the walkthrough video. See [EVIDENCE.md](EVIDENCE.md).

## Status and honest limits

- **No users.** Tezgah has no users. Nothing here proves behaviour on mainnet, and there is no mainnet configuration: the network, Horizon and RPC defaults and the USDC issuer are testnet values.
- **No third-party security audit** has been done.
- **The counter labels are not on the explorer.** `CONFIRMED`, `UNDERPAID`, `OVERPAID`, `WRONG_ASSET` and `EXPIRED` are computed in the app. On stellar.expert every counter payment is an ordinary payment, so the labels are shown in the walkthrough video next to their transaction hashes.
- **Horizon is "nearing end-of-life".** SDF describes Horizon that way, to be replaced by Stellar RPC and Portfolio APIs; no sunset date has been announced. The counter reads Horizon, and the Horizon URL is configurable, so a self-hosted or provider Horizon keeps it working. Moving to RPC is future work.
- **The wallet SDK reaches end of maintenance on 2027-01-01.** The payment request is built with `Sep7Pay` from `@stellar/typescript-wallet-sdk` 6.0.0, pinned to that exact version. Its maintainers have deprecated it.
- **The built demo bundle contains signing code it never calls.** The counter app's compiled `dist/` bundles `@stellar/stellar-sdk`, which contains Stellar's transaction-signing code as unused third-party code. The app never asks for, creates or stores a key. That is why `dist/` is never published: the `@tezgah/pos` npm package is the app's source, and CI scans exactly that tarball.
- **Polling budget.** While an order is open, the counter polls Horizon every 5 seconds: about 720 requests an hour per device, and about 120 an hour once every order is final. Horizon's documented default limit is 3,600 requests an hour per IP; the limit on SDF's public testnet instance has not been verified. A self-hosted or provider Horizon removes the shared limit.
- **Pull requests from forks are red on `no-custody`.** GitHub gives fork pull requests no secrets, so the testnet integration test cannot sign. Pushes and branches in this repository run it with the test secrets.
- **The contract never runs on its own.** Someone has to call `charge(id)` when it is due. In this sprint the evidence script does; a live merchant needs their own scheduler, which is out of scope.

## Legal note

The toolkit is jurisdiction-neutral open source. This sprint is testnet-only and asks no merchant to take mainnet USDC. Whether a given merchant may accept USDC is that merchant's own legal question.

The project comes from the Stellar Türkiye chapter, and the counter app ships in Turkish and English, but merchants in Türkiye are not its launch users: Türkiye's central bank has barred using crypto assets in payments since 30 April 2021 (Regulation on the Disuse of Crypto Assets in Payments).

## The three packages

| Package | What it is | |
|---|---|---|
| [`@tezgah/core`](https://www.npmjs.com/package/@tezgah/core) | A TypeScript library that runs in the browser and answers one question: was this order paid exactly? | [README](packages/core/README.md) |
| [`@tezgah/pos`](https://www.npmjs.com/package/@tezgah/pos) | The counter app: a static web app (PWA) for a tablet or phone at the till, in Turkish and English. The npm package is its source; build it with your merchant address and host `dist/` anywhere. | [README](packages/pos/README.md) |
| [`@tezgah/subscription`](https://www.npmjs.com/package/@tezgah/subscription) | The dunning contract: the compiled WASM that is deployed on testnet, and its generated TypeScript bindings. | [README](packages/subscription/README.md) |

The demo URL of the counter app is in [EVIDENCE.md](EVIDENCE.md).

## The counter

### How a sale works

1. The shopkeeper types an amount and taps **Create QR**.
2. `@tezgah/core` creates the order and starts watching the merchant's payments **before** the app shows the request.
3. The app shows a SEP-7 `web+stellar:pay` request as a QR code and a **Copy payment request** button; under the QR, the address and the amount each have their own **Copy** button, for wallets that cannot scan it. The request fixes the destination, the exact amount and Circle's USDC issuer, and it is built with `Sep7Pay` from SDF's `@stellar/typescript-wallet-sdk`; Tezgah writes no URI builder of its own.
4. The customer pays from their own wallet. The money goes straight to the merchant's account.
5. The screen turns from `WAITING` to the final state as soon as the payment's ledger is read. A Stellar payment is final once it is in a closed ledger, so there is no "received but unconfirmed" state.
6. The shopkeeper gets an on-screen receipt (order, amount, state, transaction hashes) to save as a PNG or share.

If the network drops, a banner says so and the QR stays on screen. When the connection returns, the app re-reads every payment it missed. Orders and the read position are stored on the device.

### Order states

The state follows the **total** of Circle USDC received before the order expires (15 minutes by default, measured in ledger time). Amounts are compared exactly, to the stroop.

| State | When |
|---|---|
| `WAITING` | No payment to the order yet, and the order has not expired. |
| `CONFIRMED` | The USDC received before expiry equals the amount exactly. |
| `UNDERPAID` | Some USDC arrived before expiry, but less than the amount. A top-up that reaches the amount turns it `CONFIRMED`. |
| `OVERPAID` | The USDC received before expiry is more than the amount. |
| `WRONG_ASSET` | Every payment before expiry is in another asset: XLM, or anything other than Circle's USDC. Such a payment is flagged for refund and never counted. |
| `EXPIRED` | The order expired with no payment. |

Every payment to an order is listed on it. States are final at expiry: a payment that lands later is listed as late, for the shopkeeper to resolve, and does not change the state.

What core checks:

- **The issuer.** Only USDC from Circle's testnet issuer (`GBBD47IF…LLFLA5`) counts. A token from another issuer cannot reach the merchant unless the merchant trusts it, so the realistic wrong asset is XLM.
- **Path payments.** A SEP-7 request lets the wallet pay from another asset. Core judges the USDC the merchant actually received, not what the customer sent.
- **The Horizon endpoint.** The public testnet Horizon by default, or any other Horizon that serves testnet. Every read checks the network, so an endpoint for another network fails loudly instead of matching nothing.

### How an order is identified

- **Muxed address (default).** Each order gets a muxed address (SEP-23 / CAP-27): the merchant's address plus a numeric order ID. The customer types nothing. Order IDs are random 8-digit numbers.
- **Memo mode.** If a customer's wallet rejects that address, the shopkeeper taps **Customer's wallet says the address is invalid? Use memo instead** once. The same order is redrawn as the merchant's plain `G…` address plus the order ID as a text memo, and that device stays in memo mode for later orders until it is turned off in Settings.

A payment to either form matches the order. There is no automatic detection and no third method, and no order is ever identified by a small change in the amount.

### The remaining-amount QR

The request on screen follows the order's state:

| State | What the QR asks for |
|---|---|
| `WAITING` | The full amount. |
| `UNDERPAID` | Only the **remaining** amount, labelled "Remaining", to the same order. Paying it turns the order `CONFIRMED`; the customer cannot overpay by scanning the full request again. |
| `WRONG_ASSET` | The original request. The other-asset payment stays flagged "Refund needed". |
| `CONFIRMED`, `OVERPAID` | Nothing: the request disappears, so nobody pays twice by accident. |
| After expiry | Nothing. |

## The dunning contract

Real subscriptions run on dunning: a failed charge makes the customer past-due, service continues for a grace window, the charge is retried on a schedule, then the subscription is canceled. On Stellar the recurring pull already works through a SEP-41 allowance; `@tezgah/subscription` records what happens when that pull fails.

Each merchant deploys their own instance, with the plan fixed in the constructor: merchant address, USDC, amount per period, interval, retry delays and grace window. **The contract has no admin and no upgrade function**, so nobody can redirect funds. The trade-off: a fix ships as a new deployment, and subscribers approve again.

**Deployed on testnet** (the evidence instance, 1 USDC every 5 minutes): [`CDDF52QPDX6GE6WJC62ONWRBEYD7BHIZUWYFEHGUEBZLR3YVNXS26PFB`](https://stellar.expert/explorer/testnet/contract/CDDF52QPDX6GE6WJC62ONWRBEYD7BHIZUWYFEHGUEBZLR3YVNXS26PFB). The package README gives the WASM's SHA-256 and how to compare it with what is on chain.

### How a subscription runs

1. The subscriber calls `subscribe(subscriber)`, which needs their signature. The first charge is allowed from then.
2. The subscriber calls `approve` once on the USDC token, naming this contract's address as spender, for N periods' total with an expiry. Only the contract can draw on that allowance.
3. Anyone may call `charge(id)`: it can only pay the fixed amount to the fixed merchant. Money moves only inside `charge`, straight from subscriber to merchant, and never rests in the contract.
4. A live merchant's scheduler calls `charge(id)` when it is due and **signs with a fee-only account**, not with the merchant's account.

### States

Stored: `Active`, `PastDue`, `Canceled`. Derived: `Expired`, reported by `status(id)` when the retries are exhausted and grace has passed but no transaction has yet written `Canceled`.

- **Success** transfers the plan amount, clears the failure count and returns to `Active`. A successful charge buys one period starting when it lands, so the subscriber is never charged for a period without service.
- **Shortfall** moves nothing. Before moving funds the contract checks the subscriber's balance and allowance; a shortfall writes `PastDue` with a reason and the next retry time.
- **Transfer error** is caught with `try_transfer_from` and stored as `TransferFailed` instead of reverting.
- After the last retry fails there is no further retry time: once grace is also over, the next `charge(id)` or `sweep(id)` writes `Canceled`.
- `cancel(id)` needs the subscriber's signature and writes `Canceled` with the reason `BySubscriber`, so a voluntary exit is never stored as a failed payment. Revoking the allowance on the token instead is recorded as `AllowanceUnavailable`.
- `is_entitled(id)` says whether the subscriber should still have service: false until the first successful charge, true while `Active` after a successful charge, true while `PastDue` inside the grace window, false from the end of grace and false once `Canceled`.

### Timing and defaults

The next charge is allowed one interval after a success, or at the next retry time after a failure; anything earlier is refused with `TooEarly`. So at most one period's amount moves per interval, on top of the allowance's total cap, and nobody can use up the retries in one ledger.

Defaults, set in the constructor as durations: **3 retries after the first failure, 1, 2 and 4 intervals apart, and a grace window of 1 interval counted from the end of the paid period.** The evidence instance uses a 5-minute interval, so the whole failure path runs in one session:

| Event | Next charge allowed | `is_entitled` |
|---|---|---|
| `subscribe` | at once | false (never paid) |
| charge succeeds at `t0` | `t0` + 5 min | true until `t0` + 10 min (paid period plus grace) |
| failure 1 | 5 minutes later | true while inside grace |
| failure 2 | 10 minutes later | false from `t0` + 10 min |
| failure 3 | 20 minutes later | false |
| failure 4 | none: retries exhausted, `status` reports `Expired` | false |
| the next `charge` or `sweep` | none: writes `Canceled` | false |

Between the end of grace and the last retry the stored state stays `PastDue`, so a retry that succeeds still returns the subscription to `Active`, starting a new period when it lands and charging nothing for the time without service. These are testnet values; a monthly plan would set its own, for example retries after 1, 3 and 7 days and 3 days of grace.

### Functions

| Function | Auth | |
|---|---|---|
| `subscribe(subscriber) -> u64` | subscriber | creates an `Active` subscription and returns its id |
| `charge(id)` | anyone | charges once, or records a failure, or writes `Canceled` when the retries and grace are over |
| `sweep(id)` | anyone | writes `Canceled` when the retries and grace are over; moves no funds |
| `cancel(id)` | subscriber | writes `Canceled` with the reason `BySubscriber` |
| `is_entitled(id) -> bool` | read-only | see [States](#states) |
| `status(id)` | read-only | `Active`, `PastDue`, `Canceled` or the derived `Expired` |
| `get(id)` | read-only | the stored record: subscriber, state, failures, reason, paid until, next charge time |
| `plan()` | read-only | the plan fixed at deployment |

### Events

Every recorded success, failure and cancellation emits one named contract event. All three carry the reason, the failure count and the next retry time, so the retry spacing can be read from the transactions.

| Event | Written by | Carries |
|---|---|---|
| `charged` | a successful charge | state `Active`, amount, paid until, next charge time |
| `charge_failed` | a recorded failure | state `PastDue`, reason (`InsufficientBalance`, `AllowanceUnavailable` or `TransferFailed`), failure count, next retry time |
| `canceled` | `charge`, `sweep` or `cancel` writing `Canceled` | state `Canceled`, reason (`BySubscriber` or the last failure's), failure count |

### Errors

A refused call reverts and emits nothing; its transaction shows the contract error.

| Code | Name | When |
|---|---|---|
| 1 | `NotFound` | no subscription has this id |
| 2 | `TooEarly` | `charge` or `sweep` before it is allowed |
| 3 | `AlreadyCanceled` | `charge`, `sweep` or `cancel` on a `Canceled` subscription |
| 4 | `InvalidPlan` | the constructor arguments were rejected |

## How custody is enforced

Three automated checks run on every push and pull request and fail the build on any violation. Each reports what it scanned, refuses to pass on nothing (zero source files is a FAIL), and enforces by default: the pre-build skip has to be requested explicitly with `TEZGAH_BUILD_STARTED=0`, and CI never requests it.

| Check | What it scans | What fails it |
|---|---|---|
| `no-server-side-signing` | `packages/`, the code that gets published | Any call that signs a transaction or handles a secret key (`Keypair.fromSecret`, `signTransaction(`, `basicNodeSigner`, and others), or a secret seed. Nothing is excluded. |
| `no-custody` | `packages/` and `tests/` | A keypair held by the toolkit in `packages/`; then an integration test on real testnet transactions. It fails if the test is red, if it reports fewer than one counter payment and one subscription charge, or if any reported transaction is missing on Horizon, failed, older than the run or carries more than one signature. |
| `no-signing-in-published-artifact` | each npm package, packed with pnpm exactly as it would be published | The same signing and key scan over the unpacked tarball, compiled `dist/` included. It runs once per package. |

The no-custody integration test checks, for a counter payment, that the destination is the configured merchant account (muxed form included) and that the transaction carries one signature, the test customer's. For a subscription charge it checks that the subscriber's USDC falls and the merchant's rises by exactly the plan amount, that the contract's USDC balance is unchanged, and that the signer is a fee-only account that is neither merchant nor subscriber. Each run uses a fresh subscription, and runs do not overlap.

**Where the results are.** The `guards-report` job writes one three-row table, one row per check, to the run's summary page and to `guards-report.md`. GitHub shows workflow run pages only to signed-in users, even for public repositories, so the table from the final green run is also committed as [guards-report.md](guards-report.md), which anyone can read without a login. [docs/guards.md](docs/guards.md) describes each script in detail.

**Test keys.** `tests/` and the end-to-end scripts in `evidence/` sign with builder-owned, throwaway testnet accounts. Their secrets live only in GitHub Actions secrets and on the builder's machine, never a real merchant's or customer's key, and never in the repository. Both folders sit outside `packages/` and so outside the first scan; that is safe only because `no-signing-in-published-artifact` proves neither is in any published package.

## Evidence

[EVIDENCE.md](EVIDENCE.md) links everything, and every item in it is marked done, or not done with the reason:

- the three npm pages and the demo URL, with the steps to pay a test order with Freighter on testnet;
- the latest CI run and `guards-report.md`;
- stellar.expert testnet links for the counter payments (`CONFIRMED`, `UNDERPAID`, `OVERPAID`, `WRONG_ASSET`, a path payment and a memo-mode payment);
- the contract address and the subscription transactions: subscribe, approve, a charge signed by a fee-only account, every `PastDue` write of one failure run, the `Canceled` write, a subscriber's `cancel`, and the two refused calls with their contract errors;
- the wallet table and the walkthrough video.

## Prior work and the gap

- **Beans merchant SDK** ships QR point-of-sale as a client of Beans' hosted API (API key and backend), though it can pay into the merchant's account. Contributing to Beans is not the fix: avoiding one intermediary cannot be solved by adopting another.
- **Scopuly's stellar-payment-button, the stellar-qr npm package and Lettuce** (a Stellar POS web app) build a SEP-7 request and QR in the browser but do not check that an order was paid; Scopuly's button leaves that to the integrator. **stellar-payment-watcher** streams payments on a server with no order matching.
- **StellarTools (Payroutes)** (MIT) runs checkout and subscriptions as a Next.js and PostgreSQL server, with its past-due and retry logic in that database. Adding dunning to its contract while the lifecycle stays on the server would leave two sources of truth.
- **Vowena** (vowena/protocol, Apache-2.0) is the closest on-chain prior art. Per its README, it emits a failed-payment event and cancels when its grace period ends; it has no retry schedule with an on-chain refusal of early calls, no failure count and no reason codes. Those three are what the dunning contract adds. Tezgah is not a pull request to Vowena: Vowena runs as one shared instance set up by an admin, so adding dunning would change a deployment its users share, while Tezgah is one instance per merchant plan with no admin. **We will offer the retry and reason-code logic to Vowena after the sprint.**
- Refusing a charge after cancellation is not new (SorobanPay does it); Tezgah keeps it as a guard, not a differentiator. Soroban recurring-payment contracts are a crowded field (also PayStream, Recurra, SYNCRO); Tezgah does not compete on the recurring pull, only on what happens when it fails. **slippay** (four flat states) and **Subfy** (pause, resume and revoke over an allowance, per its own description) hold no failure lifecycle.
- **stellar-protocol issue #1089** ("Checkout with Stellar", 2021 to 2022) closed without a SEP for per-order payment status.

**The gap.** No open-source tool confirms an exact order on the merchant's device without a vendor backend, and no Soroban contract holds a subscription's retry schedule and failure reasons where a buyer can check them.

## Out of scope

- Mainnet deployment; testnet costs nothing and puts no real funds behind new code.
- Holding or storing user keys; the three checks enforce it.
- A Tezgah backend, dashboard or alerting service.
- Converting USDC to local currency (an anchor and compliance problem).
- Assets other than Circle USDC for orders and subscriptions.
- Automated refunds (they would add a signing path).
- Identifying orders by small amount changes.
- Email or SMS notifications, and a hosted scheduler for `charge(id)`.
- A third-party security audit.

## Docs

| Doc | What's inside |
|---|---|
| [Architecture](docs/architecture.md) | The packages, the data flows and the trust boundaries. |
| [Guards](docs/guards.md) | What each of the three checks scans and fails the build on. |

## License

[MIT](LICENSE).
