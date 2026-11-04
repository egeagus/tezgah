<div align="center">

<img src="assets/banner.png" alt="Tezgah" width="100%">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.png">
  <img src="assets/logo-light.png" alt="Tezgah" height="46">
</picture>

### Did this payment actually clear, and what state is this customer in?

A **non-custodial USDC acceptance toolkit for Turkish merchants**, covering both one-off counter sales and recurring subscriptions.
No backend. No API key. No third party between the shopkeeper and the confirmation.

[![Stellar](https://img.shields.io/badge/Stellar-testnet-7B3FE4)](https://stellar.org)
[![USDC](https://img.shields.io/badge/USDC-issuer%20pinned-2775CA)](https://www.circle.com/usdc)
[![Packages](https://img.shields.io/badge/npm-3%20packages-CB3837?logo=npm&logoColor=white)](#what-ships)
[![Guards](https://img.shields.io/badge/CI-3%20named%20guards-3FB950)](#custody-enforced-by-three-named-ci-jobs)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

</div>

---

## Two unmet needs, and both are a payment-*status* problem

**The counter.** Esnaf (grocers, cafés, barbers, tourist-facing shops) increasingly get asked *"can I pay in USDC?"*, and in a high-inflation economy they have a real reason to accept and hold USD-denominated value. Their options today are hosted custodial gateways (a backend, a dashboard, webhooks, and a third party in custody of the flow) or foreign apps aimed at other regions.

**There is no client-side, non-custodial way for a shopkeeper to take a payment at the counter and know, *per order*, that the exact expected USDC arrived and confirmed, with under / over / wrong-asset all distinguished.**

**The subscription.** The recurring *pull* is already solved by the SEP-41 allowance, and it is worth being exact about what that is, because it is weaker than it is usually described:

> `approve(from, spender, amount, live_until_ledger)` grants **a single total allowance with an expiration ledger.** `transfer_from` draws it down **without changing when it expires**. A further `approve` **overwrites rather than accumulates**. Nothing renews per period.

It is a total spending cap over a window, **not a per-period one.**

The *failure* half is not solved at all. Every real subscription runs on **dunning**: when a charge fails you do not churn instantly, you mark the customer past-due, keep service through a grace window, retry on a schedule, and only then cancel. The shipped Soroban prior art stops at subscriber-initiated pause/resume/revoke, or flat states.

---

## What ships

| Package | What it is |
|---|---|
| **`@tezgah/core`** | The client-side status engine: `WAITING → RECEIVED → CONFIRMED \| UNDERPAID \| OVERPAID \| WRONG_ASSET \| EXPIRED`, reconciled against an exact expected amount, asset pinned strictly to Circle USDC by issuer. No key ever enters the library. |
| **`@tezgah/pos`** | A tablet PWA plus a SEP-7 `web+stellar:pay` request builder. **A static file the merchant can self-host, or open from disk.** |
| **`@tezgah/subscription`** | One Soroban contract holding the failure lifecycle: `Active`, `PastDue`, `Canceled`, a derived `Expired`, an on-chain `next_retry_at` backoff gate, and an `is_entitled` view for the grace window. |

---

## What we don't build

| Concern | What we use | Lines we write |
|---|---|---|
| Transaction building, Horizon/RPC | `@stellar/stellar-sdk` | none |
| Contract runtime | `soroban-sdk` crate | none |
| Token interface | SEP-41 allowance, unchanged | none |
| Payment request format | SEP-7 `web+stellar:pay` | none |

**QR at the counter on Stellar is not new**: the Beans merchant SDK already ships in-person QR point-of-sale, and we say so rather than let a reviewer find it. Our slice is thinner than a casual read suggests: **client-side, backend-free, per-order reconciliation of an exact expected amount.**

*Why integrating with Beans is not the fix for esnaf:* it is a thin client over a hosted API and webhook callbacks, it requires an API key, depends on that backend staying up and staying willing, and is not self-hostable. **A shopkeeper who accepts USDC specifically to avoid depending on an intermediary cannot solve that by adopting a different intermediary.** So `@tezgah/core` ships as an extractable, backend-free layer anyone can reuse. **Beans integrators included.**

*One correction we make against ourselves:* **StellarTools** is the closest thing to *both* Tezgah modes at once, and it is **MIT-licensed**, so the "you cannot self-host it" argument does **not** apply to it, and we do not make it. What is left is narrower and is what we claim: architecturally it is a Next.js + PostgreSQL server with a dashboard, which is the thing an esnaf is trying not to operate; functionally its published feature list names no past-due state, no grace window, no retry backoff and no failed-payment lifecycle.

---

## The gap, turned into a checkable fact

`stellar-protocol` issue **#1089, "Checkout with Stellar"**, was opened **2021-11-19** and closed **2022-06-29**, still carrying its `needs draft` label.

No draft SEP was produced from it, and **no SEP covering merchant checkout, per-order payment status, or reconciliation exists in the ecosystem set today.** Its scope was also anchor-mediated, not per-order status.

*The gap this fills is one the standards process opened, labelled, and closed without filling.*

---

## The dunning lifecycle

```mermaid
stateDiagram-v2
    [*] --> Active: approve: one total cap, one expiry
    Active --> Active: charge succeeds, period advances
    Active --> PastDue: insufficient balance, a LANDED tx
    PastDue --> Active: retry succeeds, counter cleared
    PastDue --> PastDue: charge before next_retry_at REVERTS
    PastDue --> Expired: grace window elapsed
    Expired --> Canceled: next charge, or a permissionless sweep(id)
    Canceled --> [*]
    note right of Expired
        Derived read, not a stored state.
        Entitlement has lapsed, the
        ledger has not yet been told.
    end note
```

**The contract never self-triggers anything.** Soroban contracts are passive, and this document does not claim otherwise. `charge(id)` is always called by the merchant's own worker, signing with the merchant's own key, outside the toolkit. Auto-cancel is evaluated **lazily** inside the next `charge`, or forced by an explicit **`sweep(id)`**, which is permissionless, takes no funds, and can be called by anyone, including the reviewer verifying this.

**`Expired` is a derived read, not a stored state.** Stored states are `Active`, `PastDue`, `Canceled`. `status(id)` reports `Expired` when the stored state is `PastDue` and the grace window has elapsed but **no transaction has yet landed to write `Canceled`**, entitlement has lapsed; the ledger has not yet been told.

**The buyer's protection is exactly two things, and we claim no third:** a total ceiling the merchant cannot exceed, and an expiry after which every `charge` reverts. The per-period discipline is the *contract's* rule, not the token's.

---

## The guard docs

| Doc | What's inside |
| --- | --- |
| [Architecture](docs/architecture.md) | Why the guards exist before the code, the fail closed rule, and the shared scan surface. |
| [Guards](docs/guards.md) | What each of the three jobs fails the build on, and how no-custody resolves its receipt. |

---

## Custody, enforced by three named CI jobs

Tezgah receives USDC into the **merchant's own wallet** and pulls only within a buyer-granted SEP-41 allowance. It never holds, receives or transmits a merchant key or a buyer key.

| Job | What it does |
|---|---|
| `no-server-side-signing` | Token-based scan (not line-based), so a line calling `Keypair.fromSecret` and `signTransaction(` still fails. Only the exact sanctioned wallet-kit delegation is excluded. |
| `no-custody` | **Runs the test rather than looking for its filename.** Fails red if the runner exits non-zero, or if the test finishes green without reporting a transaction hash and non-zero counts, so an empty file named `no-custody.test.ts` fails instead of passing. **And the receipt is not taken on the test's word:** the hash is resolved against Horizon and anything but HTTP 200 fails the build. |
| `no-signing-in-published-artifact` | Runs `npm pack`, unpacks the tarball, and scans **what would actually be published**, once per package, because pointing it at the repo root would leave two of the three unscanned. |

**Enforcement is the default, not an opt-in.** `TEZGAH_BUILD_STARTED` defaults to **on**; the pre-build skip has to be requested explicitly with `=0`. A CI job that forgets the variable now **fails the build instead of silently disarming every guard**, which is the fail-open shape these scripts exist to close.

**The gate is the *source* file count, not the scanned count.** `.json` is on the scan list and every npm tarball carries a `package.json`, so a non-zero *scanned* count was true by construction and proved nothing.

---

## What this proves, and what it doesn't

| | Status |
|---|---|
| Per-order reconciliation against an exact amount | **real**, on testnet, four classifications each with a tx hash |
| The full dunning lifecycle on chain | **real**, with landed and reverted transactions for each transition |
| The classification labels | **not on the explorer.** All four counter payments are *successful USDC payments* there: the label is computed in the client and is proven on screen in the walkthrough, not by the ledger |
| Mainnet | **nothing here runs on it.** This does not claim the code survives mainnet conditions |
| Users | **zero at ship.** Not a product in use |

### How the FAILED transactions come to exist at all

On the normal submission path Soroban tooling surfaces a revert during `simulateTransaction` and the transaction is **never submitted**: no ledger entry, no hash, nothing for a reviewer to open. The evidence harness therefore **deliberately bypasses preflight and submits anyway**, so a genuine failed entry lands in a ledger, given with its sequence and result code.

---

## Brutal honesty

- The counter mode is, at its core, **a SEP-7 QR builder plus Horizon/RPC polling that reconciles an exact amount. A few hundred lines.** Its value is that no client-side, non-custodial, order-reconciling library exists for Turkish esnaf today. The packaging and the reliability edges are the product, not novel cryptography.
- The subscription contract is roughly **150 to 200 lines**. The hardest part in Stripe terms, the retry schedule's business logic and customer notifications, partly lives off-chain in the merchant's worker. The contract holds the tamper-proof *state*.
- **The two modes share vocabulary, not code.** Earlier drafts justified funding two products in one grant by calling `@tezgah/core` a "shared core" that both consume. That is not what will be true, and no acceptance test could make it true: **D3 is a Rust contract and cannot import a TypeScript package.** The claim of a code dependency is **withdrawn rather than propped up with an invented import.**

## Status

Testnet at every phase. **`REFUNDED` is deliberately not in the shipped state set**: a merchant refunds manually; automating it is a second signing path and would widen the custody surface this is built to keep narrow.

## License

[MIT](LICENSE).
