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

