# @tezgah/core

A TypeScript library that runs in the browser and answers one question: **was this order paid exactly?**

It creates an order for a USDC amount, gives you the payment target to show the customer (a muxed address, or the plain address plus a memo), reads the merchant's payments from a Horizon endpoint and decides the order's state: `WAITING`, then `CONFIRMED`, `UNDERPAID`, `OVERPAID`, `WRONG_ASSET` or `EXPIRED`.

Stellar testnet only. It never holds a key (see [the last section](#it-never-holds-a-key)).

## Install

```bash
npm install @tezgah/core
```

ESM only, with TypeScript declarations. The one dependency is `@stellar/stellar-sdk` (for muxed addresses and address checks). At run time it needs only `fetch`, `AbortSignal.timeout`, `crypto.getRandomValues`, `BigInt` and `setTimeout`, which every current browser and Node 22.12+ have. It imports no Node module.

## Quick start

```ts
import { createOrder, formatAmount, OrderWatcher, paymentTarget, serializeOrder } from '@tezgah/core';

const merchant = 'GDYY2IJKSJD4ILROJ5OMLNDKDYBRHNKWRCT4OHTII47IYWK6VRASSKKX'; // your testnet G… address

// 1. Create the order. Its creation time and expiry come from the latest ledger, not the device clock.
const order = await createOrder({ merchant, amount: '12.5' }); // mode 'muxed', 15 minutes

// 2. Show the customer where to pay: an M… address in muxed mode, or the G… address plus a memo.
const { destination, memo } = paymentTarget(merchant, order.id, order.mode);
console.log(`Pay ${formatAmount(order.amount)} USDC to ${destination}${memo ? ` with memo ${memo}` : ''}`);

// 3. Watch the merchant's payments. Track the order BEFORE you show the payment request.
const watcher = new OrderWatcher({
  merchant,
  onOrderChange: (o) => {
    console.log(o.id, o.state, o.finalized ? 'final' : 'open');
    localStorage.setItem(`order-${o.id}`, serializeOrder(o)); // bigints become decimal strings
  },
  onSync: ({ online, cursor }) => {
    localStorage.setItem('cursor', cursor); // pass it back as `cursor` after a reload
    if (!online) console.log('Horizon unreachable; missed payments are re-read on reconnect');
  },
});
watcher.track(order);
await watcher.start(); // rejects with WRONG_NETWORK or HORIZON_UNAVAILABLE, and keeps polling either way

// Later: watcher.pollNow() (for example on the browser's `online` event), watcher.stop().
```

Turning the target into a QR code or a SEP-7 request is up to the app. `@tezgah/pos` builds a `web+stellar:pay` request with `Sep7Pay` from `@stellar/typescript-wallet-sdk`.

## Order states

The state is a pure function of the order's payments (`evaluateState`). It follows the **total** of Circle USDC received before expiry, not a single payment, so it does not depend on the order in which payments arrive. Amounts are `bigint` stroops (1 USDC = 10,000,000 stroops) and the comparison is exact: one stroop under is `UNDERPAID`, one stroop over is `OVERPAID`.

| State | When |
|---|---|
| `WAITING` | No payment to the order before expiry yet, and the order is not final. |
| `CONFIRMED` | The USDC received before expiry equals the amount exactly. |
| `UNDERPAID` | Some USDC arrived before expiry, but less than the amount. |
| `OVERPAID` | The USDC received before expiry is more than the amount. |
| `WRONG_ASSET` | Every payment before expiry is in another asset (XLM, or USDC from another issuer). |
| `EXPIRED` | The order became final with no payment before expiry. |

The rules:

- **Every payment is listed.** Each payment matched to the order is on `order.payments`, whatever its asset and whenever it landed. A payment shows up once, keyed by its Horizon operation id.
- **Top-ups count.** A second USDC payment adds to the total, so `UNDERPAID` turns into `CONFIRMED` when the total reaches the amount, and any extra USDC turns `CONFIRMED` into `OVERPAID`.
- **Another asset is flagged for refund and never counted** (`needsRefund(payment)`). An order with only such payments is `WRONG_ASSET`; once USDC arrives the state follows the USDC total and the other payment stays flagged.
- **States are final at expiry.** A `WAITING` order becomes `EXPIRED`; every other state stays as it is. After that the state never changes.
- **Late payments are listed, not counted.** A payment in a ledger that closed after expiry is on the order with `isLate(order, payment)` true, for the shopkeeper to resolve. An `EXPIRED` order with a late payment stays `EXPIRED`.
- **There is no "received but unconfirmed" state.** Horizon lists only operations in closed ledgers, and a Stellar payment in a closed ledger is final.

## How an order is identified

- **Muxed address (default).** The order id becomes the muxed id of the merchant's address (SEP-23 / CAP-27), so the customer pays an `M…` address and types nothing. `muxedAddress(merchant, id)`.
- **Memo mode.** `paymentTarget(merchant, id, 'memo')` returns the merchant's `G…` address and the order id as a decimal string. Put it in the payment request as a text memo (`memo_type=MEMO_TEXT`). Use it when a customer's wallet rejects the `M…` address.
- **Matching does not depend on the mode.** A payment matches an order by its muxed id if it has one, otherwise by an `id` memo or an all-digit `text` memo (at most 20 digits and within uint64). `order.mode` only says how the request is shown now, so switching a device to memo mode in the middle of an order keeps that order. There is no third method and no automatic detection.
- **Order ids are random 8-digit numbers** (`randomOrderId()`, uniform over 10,000,000 to 99,999,999 from `crypto.getRandomValues`), short enough to type as a memo by hand. There is no counter and nothing is stored. A wrong match needs two **open** orders of the same merchant to draw the same id, or a late payment for an old order to land while a new order with the same id is open. With 90 million ids and a 15-minute window, at counter volumes that is far less likely than a mistake at the counter. Neither ids nor amounts are ever matched by closeness.

## What it checks

- **The issuer.** Only Circle's testnet USDC counts: code `USDC` **and** issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (`USDC_ASSET`). USDC from any other issuer is another asset.
- **Path payments.** A SEP-7 request lets the wallet pay from another asset. A path payment (strict receive or strict send) is judged by the asset and amount the merchant actually received, never by what the customer sent. The sent asset and amount are kept on the payment as `sourceAsset` and `sourceAmount`.
- **Contract transfers.** A Stellar Asset Contract transfer to the order's `M…` address counts. A Soroban transaction cannot carry a memo, so only the muxed id can match it.
- **Ledger-time expiry.** `createdAt` is the close time of the latest ledger when the order was created, and `expiresAt = createdAt + ttlSeconds`. A payment in the ledger that closes exactly at `expiresAt` counts; one in a later ledger is late. The device clock only decides **when** to check; the decision uses the ledger close time Horizon reports.
- **Finality.** An order becomes final only after Horizon reports a latest ledger that closed after `expiresAt` **and** every payment up to that ledger has been read. The watcher reads that ledger before reading payments, so a payment inside the window cannot be missed.
- **Failed transactions are ignored.** Core never asks Horizon for failed transactions and drops any record whose transaction did not succeed.
- **Recovery after a network drop.** The watcher moves its cursor only past records it has processed. A failed poll reports `onSync({ online: false })` and leaves the cursor where it was, so the next successful poll re-reads every payment that landed in the meantime. Retries back off from the poll interval up to 60 seconds.

## Configuration

- **Horizon URL** (`horizonUrl` on `createOrder` and `OrderWatcher`). Default `https://horizon-testnet.stellar.org`. Any other Horizon that serves **testnet** works, self-hosted or from a provider; there is no vendor account, API key or Tezgah backend. Every read of the Horizon root checks the network passphrase, so an endpoint for another network fails loudly with `WRONG_NETWORK` instead of matching nothing.
- **TTL** (`ttlSeconds` on `createOrder`). Default 900 seconds (15 minutes); a positive integer.
- **Poll intervals** (`pollIntervalMs`, `idlePollIntervalMs` on `OrderWatcher`). Default 5 seconds while any tracked order is open and 30 seconds once all are final.
- **Cursor** (`cursor` on `OrderWatcher`). The resume point `onSync` reports, one per merchant and device. Without it the watcher starts after the ledger of the oldest open tracked order, or after the latest ledger.

The network, the asset and the issuer are fixed: testnet and Circle USDC only.

`createOrder` throws a `TezgahError` with one of these codes; the watcher's loop never throws and reports failures through `onSync`.

| Code | Meaning |
|---|---|
| `INVALID_AMOUNT` | Not a positive Stellar amount (digits, at most 7 decimals, at most int64 max). |
| `INVALID_ORDER_ID` | Outside uint64. |
| `INVALID_ADDRESS` | The merchant is not a `G…` public key. |
| `INVALID_HORIZON_URL` | Not an `http:` or `https:` URL. |
| `INVALID_TTL` | `ttlSeconds` is not a positive integer. |
| `WRONG_NETWORK` | The Horizon endpoint does not serve testnet. |
| `HORIZON_UNAVAILABLE` | Network error, timeout (15 seconds), non-2xx response or malformed JSON. |

## Known limits

- **Claimable balances** never reach `/payments`, and claiming one needs the merchant's signature. They are not matched to orders.
- **Account merges and account creation** move only XLM and cannot carry USDC to an order. They are not matched.
- **A payment with no order key** (no muxed id and no numeric memo) is not matched to any order.
- **An `http:` Horizon from an `https:` page.** A self-hosted Horizon served over `http:` works in Node, but a browser blocks it from a page served over `https:` (mixed content).
- **Polling cost.** While an order is open the watcher polls every 5 seconds: about 720 requests an hour per device, and about 120 an hour once every order is final. Horizon's documented default limit is 3600 requests an hour per IP; the limit on SDF's public testnet instance has not been verified. A self-hosted or provider Horizon removes the shared limit.
- **Horizon's status.** SDF describes Horizon as "nearing end-of-life", to be replaced by Stellar RPC and Portfolio APIs; no sunset date has been announced. The configurable endpoint is the mitigation: a self-hosted or provider Horizon keeps working.
- **Testnet only.** There is no mainnet configuration.

## It never holds a key

Core reads public data and nothing else: two kinds of `GET` request to Horizon (the root, and the merchant's payments). No function takes, creates or returns a secret key, and core builds and signs no transaction. The customer signs in their own wallet and the money goes straight to the merchant's account.

This is enforced in CI. The `no-server-side-signing` guard scans `packages/` (sources and tests) for signing calls and secret key material, and `no-signing-in-published-artifact` builds this package and scans its npm tarball, the compiled `dist/` included, exactly as it is published.

## License

MIT
