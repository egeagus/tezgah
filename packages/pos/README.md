# @tezgah/pos

The counter app: a static web app (PWA) for a tablet or phone at the till. The shopkeeper types an amount, the app shows a payment QR for exactly that amount in USDC, and the order turns `CONFIRMED` on the device as soon as the payment's ledger is read. Turkish and English. Stellar testnet only.

There is no Tezgah server. The app is static files: it reads public payment data from a Horizon endpoint with `@tezgah/core` and never holds a key. The customer signs in their own wallet and the money goes straight to the merchant's account.

**Demo (Stellar testnet):** the public demo link is added here when the demo is deployed.

## Host it yourself

The npm package is the app's source. Build it with your merchant address and upload `dist/` to any static host:

```bash
npm pack @tezgah/pos
tar xzf tezgah-pos-*.tgz
cd package && npm install
VITE_TEZGAH_MERCHANT=G... npm run build
```

`VITE_TEZGAH_MERCHANT` is the merchant `G…` address the build opens with. Without it the app opens on Settings until a merchant is saved. `dist/` holds only HTML, JavaScript, CSS, the web manifest and icons: no server code, no API route, no function. Its URLs are relative, so it runs from any path.

The service worker needs a secure context (`https:` or `localhost`). Over plain `http://192.168.x.x` the app still works, but it cannot be installed, does not load offline, and Web Share is unavailable.

Requires Node 22.12 or later to build.

## How a sale works

1. Type the amount on the register (at most 2 decimals) and tap **Create QR**.
2. The app creates the order and starts watching for it **before** it shows the request. The QR and the **Copy payment request** button carry the same SEP-7 `pay` request: the order's address, the exact amount, Circle's testnet USDC and the testnet passphrase. Under the QR, the address and the amount each have their own Copy button, for wallets that cannot scan SEP-7 (the copied amount is always dot-decimal, `12.50`); the USDC issuer is under **Asset details**. There is no link that hands the request to a wallet app: on iOS no wallet app opens one.
3. The state label changes as payments arrive: **WAITING**, then **CONFIRMED**, **UNDERPAID**, **OVERPAID** or **WRONG ASSET**, or **EXPIRED** if nothing arrived before the order ran out (15 minutes, measured in ledger time). Once the order is paid or final, its state fills the top of the screen, readable across the counter: the word and its mark, the amounts and the short hash of each payment. Green means paid exactly (CONFIRMED) and nothing else. Each payment is listed below with its full transaction hash, linked to stellar.expert.
4. **New sale** returns to the register. Once the order has a payment and is paid or final, **Receipt** shows the order, the expected amount, the USDC received, the state and every hash. Share it (a PNG file through the device's share sheet, or text), save it as a PNG, or copy the text.

The six states in both languages. Where the label differs from the code (every Turkish label, and WRONG ASSET), the code is shown beside it, so each state's code is always on screen:

| Turkish | English (code) |
|---|---|
| BEKLENİYOR | WAITING |
| ONAYLANDI | CONFIRMED |
| EKSİK ÖDEME | UNDERPAID |
| FAZLA ÖDEME | OVERPAID |
| YANLIŞ VARLIK | WRONG ASSET (`WRONG_ASSET`) |
| SÜRESİ DOLDU | EXPIRED |

### What the QR asks for

The request follows the order's state until expiry:

- **WAITING**: the full amount.
- **UNDERPAID**: only the **remaining** amount, labelled "Remaining", to the same order. A top-up for that amount turns the order `CONFIRMED`, and it cannot overpay by repeating the full request.
- **WRONG ASSET**: the original request stays. The other-asset payment is flagged "Refund needed" and never counted.
- **CONFIRMED** or **OVERPAID**: the QR and the copy button disappear, so nobody pays twice by accident.
- **After expiry**: no request. A payment that lands after expiry is listed as "Arrived after expiry", not counted.

**Orders** (in the header menu) lists this device's last 50 orders for the current merchant. An order with a late or refund-flagged payment carries a "Needs attention" badge, for the shopkeeper to resolve.

### Memo mode

By default each order has its own muxed address (`M…`), so the customer types nothing. Some wallets reject `M…` addresses. On the order screen, **Customer's wallet says the address is invalid? Use memo instead** redraws the same order as the merchant's `G…` address plus the order number as a text memo (`memo_type=MEMO_TEXT`), and switches the device to memo mode for every later order. Turn it back off in Settings. A payment to either form matches the order.

### Offline

If the connection drops, a red banner under the header says so and the QR stays on screen: the customer's wallet pays over its own network. When the connection returns, the app re-reads every payment it missed and updates the order. The state never changes because of an outage. Orders and the read position are stored on the device, so a reload or a crash during an outage loses nothing.

## Settings

Settings are in the header menu. All settings are per device and stored in the browser's `localStorage`. Nothing secret is stored.

| Setting | Default | |
|---|---|---|
| Merchant account (`G…`) | the build's `VITE_TEZGAH_MERCHANT` | The address payments go to. Checked before saving. |
| Horizon URL | `https://horizon-testnet.stellar.org` | Any Horizon that serves testnet, self-hosted or from a provider. Every read checks the network passphrase: with a Horizon on another network, **Create QR** shows "This Horizon is not on testnet" and no order is created. |
| Memo mode (this device) | off | See [Memo mode](#memo-mode). |
| Language | the browser's language (Turkish if it starts with `tr`, otherwise English) | Also switchable from the header menu. |

The network (Stellar testnet) and the asset (Circle's testnet USDC, issuer `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`) are fixed.

## Honest notes

- **The built app embeds signing code it never calls.** `dist/` bundles `@stellar/stellar-sdk`, which `@tezgah/core` and the wallet SDK depend on, and that SDK contains Stellar's transaction-signing code as unused third-party code. The app never asks for, creates or stores a key and never signs anything. That is why `dist/` is never published to npm: the npm package is the source only, and CI scans exactly that tarball (`no-signing-in-published-artifact`) for signing calls and key material.
- **The wallet SDK reaches end of maintenance on 2027-01-01.** The payment request is built with `Sep7Pay` from `@stellar/typescript-wallet-sdk` 6.0.0, pinned to that exact version. Its maintainers have deprecated it and will not maintain it after 2027-01-01. It is a separate chunk of about 2.1 MB (about 450 KB gzipped), loaded in the background after the first screen.
- **Testnet only.** There is no mainnet configuration.

## License

MIT
