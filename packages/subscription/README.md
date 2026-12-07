# @tezgah/subscription

A Soroban dunning contract for USDC subscriptions on Stellar **testnet**, published as the deployed WASM and its generated TypeScript bindings.

When a charge fails, the subscription is not dropped on the spot. It goes past-due, keeps service through a grace window, is retried on a fixed schedule, and is canceled only after the retries and the grace window have both run out. Every recorded success, failure and cancellation emits a named contract event that carries the reason, the failure count and the next retry time.

There is no admin and no upgrade path. The plan is fixed when the contract is created. A fix ships as a new deployment, and subscribers approve again.

## Deployed testnet contract

| Instance | Contract | Plan |
|---|---|---|
| Evidence (the one these bindings point at) | `CDDF52QPDX6GE6WJC62ONWRBEYD7BHIZUWYFEHGUEBZLR3YVNXS26PFB` | 1 USDC every 300 s, retries after 300, 600 and 1200 s, grace 300 s |
| CI (used by the repository's test suite) | `CAH36PSL2PYE4XSNN5FEWKUZC4ELCBQGMDPZOEDTEKFD4K5GUK6DJ2ZJ` | the same plan, a different merchant |

Token for both: the Circle testnet USDC Stellar Asset Contract, `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

`networks.testnet.contractId` in the bindings is the evidence instance. To talk to any other deployment, pass its `contractId` explicitly.

## WASM and how to check it

The package ships the exact WASM that is deployed: `wasm/tezgah_subscription.wasm` (export `@tezgah/subscription/wasm`), built with stellar-cli 30.0.1 from `packages/subscription/contract`.

SHA-256: `bd69f3b7d8af1940adf2421d67130a508f1d172b7e9844979fe76f37f8eb590f`

Compare it with what is on chain:

```bash
stellar contract fetch --id CDDF52QPDX6GE6WJC62ONWRBEYD7BHIZUWYFEHGUEBZLR3YVNXS26PFB --network testnet --out-file deployed.wasm
shasum -a 256 deployed.wasm node_modules/@tezgah/subscription/wasm/tezgah_subscription.wasm
```

Both lines must print the hash above.

## Reading a subscription with the bindings

```ts
import { Client, networks } from '@tezgah/subscription';

const client = new Client({ ...networks.testnet, rpcUrl: 'https://soroban-testnet.stellar.org' });

const plan = (await client.plan()).result;                 // simulated, read-only
const sub = (await client.get({ id: 1n })).result;         // Result<Subscription, SubscriptionError>
const status = (await client.status({ id: 1n })).result;   // Active | PastDue | Canceled | Expired
const entitled = (await client.is_entitled({ id: 1n })).result;
```

Read-only calls are simulations: they need no account and no signature. This package never signs anything. `subscribe`, `cancel` and `charge` return an `AssembledTransaction` that your own wallet or scheduler signs and sends; see the `@stellar/stellar-sdk` documentation for how that works.

The bindings were generated with `stellar-js generate` (`@stellar/stellar-sdk` 17.5.0) from the evidence contract and are not edited by hand. The `bindings` script adds only two things to the generator's output: a header on each file naming the contract id and the WASM's SHA-256, and one line at the end of `src/types.ts` that declares `SubscriptionError` as a type, because `stellar-js generate` 17.5.0 emits it only as a value although `client.ts` uses it as a type.

## The plan

Each deployment carries one plan, set by the constructor and never changed:

| Field | Type | Meaning |
|---|---|---|
| `merchant` | address | receives every charge |
| `token` | address | the USDC Stellar Asset Contract |
| `amount` | i128 | per period, in the token's 7-decimal units, > 0 |
| `interval` | u64 | seconds per period, > 0 |
| `retry_delays` | vec&lt;u64&gt; | seconds to the retry after the k-th failure, each > 0 |
| `grace` | u64 | seconds of service after the end of the paid period |

The constructor rejects `amount <= 0`, `interval == 0` or any zero delay with `InvalidPlan`, and nothing is created. `grace = 0` (no grace) and an empty `retry_delays` (the first failure is final) are valid.

A monthly plan would be `interval 2592000`, `retry_delays [86400, 172800, 345600]` (retries 1, 3 and 7 days after the first failure), `grace 259200` (service ends on day 3 of dunning).

## Functions

| Function | Auth | What it does |
|---|---|---|
| `__constructor(merchant, token, amount, interval, retry_delays, grace)` | none | runs once, atomically with creation; it cannot be called again |
| `subscribe(subscriber) -> u64` | subscriber | creates an Active subscription and returns its id (ids start at 1); the first charge is allowed at once; no event |
| `charge(id)` | none, anyone may call | refused with `AlreadyCanceled` on a Canceled subscription; writes Canceled if the retries and grace are over; refused with `TooEarly` before the next allowed time; otherwise checks the balance, then the allowance, then calls `transfer_from` and records a success or a failure |
| `sweep(id)` | none | writes Canceled when the retries and grace are over, and moves no funds; otherwise `TooEarly` (or `AlreadyCanceled`) |
| `cancel(id)` | subscriber | writes Canceled with reason `BySubscriber`; the failure count is left as it was |
| `is_entitled(id) -> bool` | none, read-only | `state != Canceled` and the subscription was paid and `now < paid_until + grace` |
| `status(id) -> Status` | none, read-only | the stored state, with Expired derived for a PastDue subscription whose retries and grace are over |
| `get(id) -> Subscription` | none, read-only | the stored record: subscriber, state, failures, reason, paid_until, next_charge_at |
| `plan() -> Plan` | none, read-only | the plan |

A recorded failure is a **successful** transaction: the subscription moves to PastDue and the event is published. A refused call (`TooEarly`, `AlreadyCanceled`, `NotFound`) fails the transaction, changes nothing and emits nothing.

Funds move only inside `charge`, only with `transfer_from` from the subscriber to the plan's merchant, and only for the plan amount. The contract never holds a token balance. A successful charge starts a new period at the time it lands (`paid_until = now + interval`), so time during which the subscriber had no service is never charged for.

The contract never acts by itself. Someone has to call `charge(id)` when it is due: a live merchant runs their own scheduler, which signs with a fee-paying account, not with the merchant's account.

## States and timing

Stored states: Active, PastDue, Canceled. `status(id)` also reports Expired, which is never stored.

Next allowed charge:

| After | next_charge_at |
|---|---|
| subscribe | now |
| a success | landing time + interval |
| failure k (1 ≤ k ≤ len(retry_delays)) | landing time + retry_delays[k−1] |
| failure len(retry_delays)+1 | none (retries exhausted) |
| Canceled, by any path | none |

With the deployed plan (interval 300 s, delays [300, 600, 1200], grace 300 s), `s` the subscribe time and `t0` the first successful charge, each attempt landing at the earliest allowed time:

| Event | Ledger time | Written | next_charge_at | paid_until | is_entitled after | status |
|---|---|---|---|---|---|---|
| subscribe | s | Active, failures 0 | s | none | false (never paid) | Active |
| charge succeeds | t0 | Active, failures 0 | t0+300 | t0+300 | true until t0+600 | Active |
| charge before t0+300 | | refused, TooEarly | unchanged | | | |
| charge fails (failure 1) | t1 = t0+300 | PastDue, failures 1, reason | t1+300 | t0+300 | true while now < t0+600 (grace) | PastDue |
| retry 1 fails (failure 2) | t2 = t1+300 | PastDue, failures 2 | t2+600 | t0+300 | false from t0+600 | PastDue |
| retry 2 fails (failure 3) | t3 = t2+600 | PastDue, failures 3 | t3+1200 | t0+300 | false | PastDue |
| retry 3 fails (failure 4) | t4 = t3+1200 | PastDue, failures 4 | none | t0+300 | false | Expired (derived) |
| charge or sweep | t5 ≥ t4 | Canceled, reason of failure 4, failures 4 | none | | false | Canceled |

From the first failure to the last retry is 300 + 600 + 1200 = 2100 s (7 intervals). `is_entitled` turns false exactly at `paid_until + grace`. A retry that succeeds at any point writes Active with `paid_until = landing time + interval`.

## Failure reasons

| Reason | When | State written |
|---|---|---|
| `InsufficientBalance` | the subscriber's balance is below the plan amount (no trustline reads as 0); no transfer is attempted | PastDue |
| `AllowanceUnavailable` | the balance is enough but the allowance to this contract is below the amount: never approved, too small, expired or set to 0; no transfer is attempted | PastDue |
| `TransferFailed` | both checks passed but `transfer_from` failed (for example the merchant has no trustline or is at its limit, or the subscriber's funds are locked in offers) | PastDue, with `token_error` |
| `BySubscriber` | the subscriber called `cancel(id)` | Canceled |

## Events

Every recorded success, failure and cancellation emits exactly one event. Topic 0 is the event name and topic 1 the subscription id. All three carry `reason`, `failures` and `next_retry_at` under the same keys; a void value is written as an explicit void key, not dropped.

| Event | Data |
|---|---|
| `charged` | `state` (Active), `amount`, `reason` (always void: success), `failures` (0), `paid_until`, `next_retry_at` (the next allowed charge time) |
| `charge_failed` | `state` (PastDue), `reason`, `failures`, `next_retry_at` (void after the last retry), `token_error` (the token's contract error code 10, 11 or 13, set only for TransferFailed) |
| `canceled` | `state` (Canceled), `reason` (BySubscriber or the reason of the last failure), `failures`, `next_retry_at` (always void) |

The bindings export the matching types `ChargedEvent`, `ChargeFailedEvent` and `CanceledEvent`.

## Error codes

The codes are frozen. The bindings export them as `SubscriptionError`.

| Code | Name | Meaning |
|---|---|---|
| 1 | `NotFound` | no subscription has this id |
| 2 | `TooEarly` | `charge` or `sweep` before it is allowed |
| 3 | `AlreadyCanceled` | `charge`, `sweep` or `cancel` on a Canceled subscription |
| 4 | `InvalidPlan` | the constructor arguments were rejected |

## Approving the contract (subscribers)

The subscriber grants this contract a SEP-41 allowance on the USDC contract with `approve(from, spender, amount, live_until_ledger)`:

- It is **one total** allowance per (subscriber, contract), not a per-period one. Approve the total for N periods, for example 12 × the plan amount.
- It expires at a **ledger number**, not a date. Testnet closes about 17,280 ledgers a day, and `live_until_ledger` can be at most about 180 days ahead. After that ledger the allowance reads as 0 and the next charge fails with `AllowanceUnavailable`.
- A new `approve` overwrites the old one. Set it to 0 before setting a new value, to avoid the approve race.
- Approving 0 is how a subscriber revokes without calling `cancel`: the next charge fails and dunning runs.
- Several subscriptions of the same subscriber on one deployment share that single allowance.
- Approve works for an address that has no USDC trustline yet; the allowance is contract data.

A subscriber who wants service until the end of the paid period calls `cancel` at the end of that period: `is_entitled` is false as soon as the subscription is Canceled.

## No admin, no upgrade

The contract has no admin, no setter and no `update_current_contract_wasm`. The exported functions are exactly the nine in the table above. The plan cannot change after creation. A fix is a new deployment, and subscribers approve again.

## Storage and TTL

The plan and the id counter live in instance storage; each subscription is a persistent entry. Every write (`subscribe`, a recorded `charge`, a `sweep` or `cancel` that writes Canceled) extends the subscription entry and the instance to 60 days (1,036,800 ledgers) once they fall below 30 days. Read-only calls extend nothing. An entry that is never written again is archived when its TTL runs out; since protocol 23 a simulation restores an archived entry automatically, for a fee.

## License

MIT
