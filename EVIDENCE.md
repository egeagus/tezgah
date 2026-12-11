# Tezgah: evidence of completion (Stellar InstaWards, Stellar Türkiye)

**Status:** not complete yet. Done: the Deliverable 3 contract and subscription transactions, the CI run and its
no-custody transactions, the test accounts, the error-code, event and label tables. Not done, each with its reason
in its row: the six Deliverable 1 counter payments, the walkthrough video, the wallet table and the Varial
walkthrough, the three npm pages, the demo URL, the committed `guards-report.md`, and the named contract tests in
the video.

**Status legend:** every table row under the three Deliverable headings carries a Status cell: "Done", or
"Not done: &lt;reason&gt;" (SOW 6.1 step 1; checked by `node evidence/check-links.ts EVIDENCE.md`). All links are
Stellar **testnet**.

**Repository:** https://github.com/egeagus/tezgah. It is private while it is built; the date it became public is
written here when it does (see [Notes](#notes-and-honest-limits)).

## Day-30 check (about 15 minutes)

1. **This file.** Every row below carries Done, or Not done with its reason.
2. **CI.** [guards-report.md](guards-report.md) (committed, readable without a login) is one table with exactly
   three rows, each marked PASS with a non-zero count of what it scanned; the no-custody row links the two testnet
   transactions it confirmed. The same table is the summary of the latest guards run on `main`:
   https://github.com/egeagus/tezgah/actions/workflows/guards.yml?query=branch%3Amain (run used for this file:
   https://github.com/egeagus/tezgah/actions/runs/47923579775). GitHub shows run summaries only to signed-in users
   (see [Notes](#notes-and-honest-limits)); the committed file is the same text.
3. **Counter links (Deliverable 1).** On stellar.expert the asset reads "USDC GBBD…FLA5"; hover over it or click
   it to see the full issuer, which starts GBBD47IF and ends LLFLA5. The destination is an abbreviated M…
   address; click it to see "Multiplexed id: &lt;order ID&gt;", the number printed in the table. WRONG_ASSET shows
   XLM; the path payment shows XLM sent and USDC received; the memo payment shows the order ID in the memo field.
4. **Video.** Each label appears next to its hash; compare the first and last six characters, which are printed
   in the tables below. Timestamps per segment are in the Deliverable 2 table.
5. **Contract and subscription links (Deliverable 3).** Open each and expand the operation to see the event.
   Every event carries state, reason, failures and next_retry_at: on `charged` the reason is void (success) and
   next_retry_at is the next allowed charge; a void next_retry_at means no further retry. stellar.expert shows a
   void value as `()` and a reason as `["InsufficientBalance"]`. On the two failed transactions the expanded
   operation shows the contract error ("Execution error N"); the codes are mapped in
   [Error codes](#error-codes).
6. **npm pages and the demo URL.** Open the demo: it starts on the register (keypad). Type 1 and tap
   "QR oluştur" (Turkish) or "Create QR" (English; the app follows the browser's language): the payment QR
   appears; nothing is paid. The steps to pay a test order with Varial (formerly Freighter) are
   [below](#pay-a-test-order-with-varial-formerly-freighter-on-testnet).

## Test accounts (testnet)

|Role | Account (full G…) | stellar.expert | USDC trustline | Status |
|---|---|---|---|---|
| merchant (test merchant: the demo's default merchant, the Deliverable 1 destination, the plan's merchant) | GBQFXMGIQ4VIC62LFFNNG5TFXFEEHRNJL6BNGLQS42TPX5M6SVG6X3YX | https://stellar.expert/explorer/testnet/account/GBQFXMGIQ4VIC62LFFNNG5TFXFEEHRNJL6BNGLQS42TPX5M6SVG6X3YX | yes | Done |
| customer (signs the scripted Deliverable 1 payments) | GBOE7SR6BD3JVHYY5C63QPDFDP43UU6G4EPMVYWWWULEV2ZWUSMEQ372 | https://stellar.expert/explorer/testnet/account/GBOE7SR6BD3JVHYY5C63QPDFDP43UU6G4EPMVYWWWULEV2ZWUSMEQ372 | yes | Done |
| fee (signs every charge, the sweep and the two refused calls; deploys the contract) | GBAV6PS2V7GHNX6SQVFWUTKJVZBUBBDO55DB5EE2LRE6QK7STLI2BUTH | https://stellar.expert/explorer/testnet/account/GBAV6PS2V7GHNX6SQVFWUTKJVZBUBBDO55DB5EE2LRE6QK7STLI2BUTH | **no: it cannot hold or receive USDC** | Done |
| sub1 (failure run, subscription 1) | GCH5LIMKIY5FP7YL2625KICSDZ4FQOUVSISK4NQIR54MNBZULWM66OU3 | https://stellar.expert/explorer/testnet/account/GCH5LIMKIY5FP7YL2625KICSDZ4FQOUVSISK4NQIR54MNBZULWM66OU3 | yes | Done |
| sub2 (allowance revoked, subscription 2) | GDEYSTKUIYRY7OB7ZVV4OBAGHMVEI4SIRLCNTEUACX6XDJH42OLFQJZX | https://stellar.expert/explorer/testnet/account/GDEYSTKUIYRY7OB7ZVV4OBAGHMVEI4SIRLCNTEUACX6XDJH42OLFQJZX | yes | Done |
| sub3 (TransferFailed, subscription 3) | GDI7T7QW4OASLDKH6IYJ74WHYAYIUUOVG4MXWMRZDBDBRPNINIWZ6LFK | https://stellar.expert/explorer/testnet/account/GDI7T7QW4OASLDKH6IYJ74WHYAYIUUOVG4MXWMRZDBDBRPNINIWZ6LFK | yes | Done |
| sub4 (voluntary cancel, subscription 4) | GBMDJVPTRSF2HWQGV6EVWPRKVAFO5RTO55MVO5SSTUJ4JM2YZQBRNP7L | https://stellar.expert/explorer/testnet/account/GBMDJVPTRSF2HWQGV6EVWPRKVAFO5RTO55MVO5SSTUJ4JM2YZQBRNP7L | yes | Done |
| ci-merchant (merchant of the CI contract instance and the CI counter payment) | GCLELC2CXAULABTXBTKYII7EEJFPFSXCSUT7X2AVK4H4QY3YJQOZJIMJ | https://stellar.expert/explorer/testnet/account/GCLELC2CXAULABTXBTKYII7EEJFPFSXCSUT7X2AVK4H4QY3YJQOZJIMJ | yes | Done |
| ci-customer (signs the CI counter payment) | GAR5LQRCMGLCPPEP4JO7ALBPO7IZZGN63JNBQG5NEXKSTU4AVNGGRXYJ | https://stellar.expert/explorer/testnet/account/GAR5LQRCMGLCPPEP4JO7ALBPO7IZZGN63JNBQG5NEXKSTU4AVNGGRXYJ | yes | Done |
| ci-subscriber (subscribes in each CI run) | GDJHV6ICZVAWT3F2IG53LT4HZNV4DFDJZPR6MTZQDQNVCW4GSE6TKVGZ | https://stellar.expert/explorer/testnet/account/GDJHV6ICZVAWT3F2IG53LT4HZNV4DFDJZPR6MTZQDQNVCW4GSE6TKVGZ | yes | Done |
| ci-fee (signs the CI charge) | GCM4R2MB4TRBDD72DYOBIJ2B7ZBPBDR3LADBZFUOVRJUSXBQ4RX3NG6V | https://stellar.expert/explorer/testnet/account/GCM4R2MB4TRBDD72DYOBIJ2B7ZBPBDR3LADBZFUOVRJUSXBQ4RX3NG6V | **no** | Done |
| local-customer (local test runs; signs the e2e verification payments, see [Notes](#notes-and-honest-limits)) | GDADUHSGAXIU23THDG2XGSK5FO5CMUZZJKCI6K42Z7P4WPRFZEDQU6X4 | https://stellar.expert/explorer/testnet/account/GDADUHSGAXIU23THDG2XGSK5FO5CMUZZJKCI6K42Z7P4WPRFZEDQU6X4 | yes | Done |

"Signed by" cells and the Deliverable 3 rows use these role names. "Fee-only" means the fee account above: neither
the merchant nor a subscriber, and without a USDC trustline. Public keys are also in
[evidence/accounts.json](evidence/accounts.json); every account is a builder-owned, throwaway testnet account.

## Deliverable 1 — @tezgah/core

|Item | Status | Link | Notes |
|---|---|---|---|
| npm page @tezgah/core 0.1.0 | Not done: published at release (T-071) | — | |
| Latest green guards run on `main` | Done | https://github.com/egeagus/tezgah/actions/runs/47923579775 (all runs on `main`: https://github.com/egeagus/tezgah/actions/workflows/guards.yml?query=branch%3Amain) | Commit `0665bec`. Three rows, each PASS: no-server-side-signing (62 files scanned, 39 of them source code); no-custody (2 testnet transactions confirmed on Horizon, below); no-signing-in-published-artifact (@tezgah/core 21 files, @tezgah/pos 13, @tezgah/subscription 7). The run page needs a GitHub sign-in. |
| [guards-report.md](guards-report.md), the same table without a login | Not done: committed from the final green run after the repository is public (T-072) | — | |
| Published tarballs scanned (core, pos, subscription) | Not done: after publishing (T-071) | — | `npm pack` from the registry; source guard PASS on the unpacked package; per-file SHA-256 equal to the same-commit pack |

### Counter payments (exactly six links, produced in the recorded session)

Wallet-test payments are in the Deliverable 2 wallet table, not here.

|Outcome | Expected | Order ID (number; M… or memo) | Paid | Signed by | Transaction | Hash first6…last6 | Video timestamp | Status |
|---|---|---|---|---|---|---|---|---|
| CONFIRMED | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |
| UNDERPAID | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |
| OVERPAID | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |
| WRONG_ASSET | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |
| Path payment (XLM in, exact USDC out, CONFIRMED) | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |
| Memo mode | — | — | — | — | — | — | — | Not done: produced in the recorded session (H-06) |

### no-custody rows (from the linked CI run)

|Check | Transaction | Signed by | What the test confirmed | Status |
|---|---|---|---|---|
| Counter payment | [491d62…62ddd7](https://stellar.expert/explorer/testnet/tx/491d62c52d5f6ed3d1b21f58018d96b9428c8ff27c97e76c91f606146b62ddd7) | ci-customer | 0.1000000 USDC to ci-merchant's muxed address (Multiplexed id 65829909); one signature, the customer's | Done |
| Subscription charge | [0ac10e…a9f6af](https://stellar.expert/explorer/testnet/tx/0ac10e09b3af17b28125ca46d29ee37ad717f241dde4eec7a2d1b4297da9f6af) | ci-fee | 1.0000000 USDC from ci-subscriber to ci-merchant; the contract's USDC balance unchanged; the signer is neither merchant nor subscriber | Done |

## Deliverable 2 — @tezgah/pos

|Item | Status | Link | Notes |
|---|---|---|---|
| npm page @tezgah/pos 0.1.0 | Not done: published at release (T-071) | — | |
| Demo URL (opens on the register; a QR after an amount) | Not done: the release build is deployed and linked at release (T-072) | — | |
| Walkthrough video (timestamps per segment) | Not done: recorded in the recorded session (H-06) | — | |
| A full payment taken through the app (wallet-signed) | Not done: made in the wallet session and the recorded session (H-05, H-06) | — | |

### Wallet table

Every wallet-signed payment goes in the Transaction(s) column here, not in the Deliverable 1 table.

|Wallet | Version | Platform | Testnet | Opens web+stellar:pay (scan / link) | Accepts muxed (M…) | Memo-mode result | Transaction(s) | Date | Status |
|---|---|---|---|---|---|---|---|---|---|
| Varial (formerly Freighter) | — | browser extension | — | — | — | — | — | — | Not done: tested in the wallet session (H-05) |
| Varial (formerly Freighter) | — | iOS or Android | — | — | — | — | — | — | Not done: tested in the wallet session (H-05) |
| xBull | — | PWA on a phone (wallet.xbull.app) | — | — | — | — | — | — | Not done: tested in the wallet session (H-05) |
| xBull | — | browser extension | — | — | — | — | — | — | Not done: tested in the wallet session (H-05) |
| LOBSTR | — | mobile | — | — | — | — | — | — | Not done: its testnet support is checked in the wallet session (H-05) |
| Albedo | — | web | — | — | — | — | — | — | Not done: not tested (optional; owner's decision) |

### Sep7Pay and muxed destinations

|Question | Answer | Evidence | Status |
|---|---|---|---|
| Does Sep7Pay accept an M… destination? | Yes | unit test `Sep7Pay accepts a muxed destination` in [packages/pos/test/request.test.ts](packages/pos/test/request.test.ts) | Done |

### TR → EN labels

The video's main flow is in the English interface; one segment switches to Turkish. The labels on screen:

|Turkish | English | Meaning | Status |
|---|---|---|---|
| BEKLENİYOR | WAITING | state WAITING | Done |
| ONAYLANDI | CONFIRMED | state CONFIRMED | Done |
| EKSİK ÖDEME | UNDERPAID | state UNDERPAID | Done |
| FAZLA ÖDEME | OVERPAID | state OVERPAID | Done |
| YANLIŞ VARLIK | WRONG ASSET | state WRONG_ASSET | Done |
| SÜRESİ DOLDU | EXPIRED | state EXPIRED | Done |
| İade gerekli | Refund needed | a payment in another asset, to be refunded by the shopkeeper | Done |
| Süre dolduktan sonra geldi | Arrived after expiry | a payment after the order's expiry, listed for the shopkeeper | Done |
| QR oluştur | Create QR | register button | Done |
| Ödeme isteğini kopyala | Copy payment request | order screen button | Done |
| ÖDEME ADRESİ / TUTAR / KALAN TUTAR / MEMO (ÖDEME NOTU) | PAY TO / AMOUNT / REMAINING / MEMO | order screen rows under the QR, each with its own Copy button | Done |
| Kopyala | Copy | copies one row's address, amount or memo | Done |
| Varlık ayrıntıları | Asset details | order screen section that holds the USDC issuer | Done |
| Müşterinin cüzdanı adres geçersiz mi diyor? Memo kullan | Customer's wallet says the address is invalid? Use memo instead | switches the device to memo mode | Done |

### Pay a test order with Varial (formerly Freighter) on testnet

1. Install the Varial (formerly Freighter) browser extension, create a wallet, and switch its network to
   **Testnet**.
2. Fund the account with testnet XLM: use Varial's Friendbot button on testnet.
3. Add the asset **USDC** issued by `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (Circle's testnet
   USDC). This creates the trustline.
4. Get test USDC at https://faucet.circle.com: choose Stellar Testnet and paste your address (a captcha; 20 USDC
   per address every 2 hours).
5. Open the demo URL (Deliverable 2 table). Type an amount, for example 1, and tap "Create QR" ("QR oluştur").
   Under the QR the order screen shows two rows, each with its own "Copy" button: "PAY TO" (an address starting
   with M) and "AMOUNT" (in USDC). The USDC issuer is under "Asset details".
6. In Varial: Send, paste the M… address copied from "PAY TO", choose USDC, enter exactly the amount copied from
   "AMOUNT", review and confirm. Do not add a memo.
7. The counter screen changes from WAITING to **CONFIRMED** and lists the payment with its full transaction hash.
   Click the hash: stellar.expert (testnet) shows the USDC payment from issuer GBBD47IF…LLFLA5 to the merchant's
   M… address.

If Varial refuses the M… address, tap "Customer's wallet says the address is invalid? Use memo instead" on the
order screen: "PAY TO" then shows the merchant's G… address and a "MEMO" row shows the order number, each with its
own "Copy" button. Send the USDC to the G… address with the order number as the memo.

|Walkthrough | Transaction | Status |
|---|---|---|
| The steps above, followed word for word on a fresh order | — | Not done: followed word for word in the wallet session (H-05); rewritten to memo mode if Varial rejects the M… address |

## Deliverable 3 — @tezgah/subscription

The evidence instance runs the testnet defaults: interval 5 minutes, retries 5, 10 and 20 minutes after the
first failure, grace 5 minutes. Every transaction below was sent by `evidence/subscription.ts` on 2026-12-07 and is
recorded, with its ledger, close time, decoded events and the reads after it, in
[evidence/runs/subscription.json](evidence/runs/subscription.json). Close times are the ledger close times
(UTC); next_retry_at is a Unix time, shown with its UTC time.

|Item | Status | Link | Notes |
|---|---|---|---|
| npm page @tezgah/subscription 0.1.0 (lists `dist/` bindings and `wasm/tezgah_subscription.wasm`) | Not done: published at release (T-071) | — | |
| Contract address (evidence instance) | Done | https://stellar.expert/explorer/testnet/contract/CDDF52QPDX6GE6WJC62ONWRBEYD7BHIZUWYFEHGUEBZLR3YVNXS26PFB | No admin and no upgrade function. |
| WASM: SHA-256 of the committed `wasm/tezgah_subscription.wasm` = the on-chain WASM hash | Done | upload [f5ae88…524458](https://stellar.expert/explorer/testnet/tx/f5ae88092bbd8f410ba011e6bdb0ea8b92ba65638abf85a44ba1bae853524458) | `bd69f3b7d8af1940adf2421d67130a508f1d172b7e9844979fe76f37f8eb590f`; `node evidence/deploy.ts evidence` re-checks it with `stellar contract fetch`. |
| Plan (constructor arguments) | Done | deploy [6bf2d1…df52cb](https://stellar.expert/explorer/testnet/tx/6bf2d1c4d77c378c5fce07e2f9fd4390a66f8aebb1b68d5a7cef8cf35edf52cb) | merchant = merchant; token = USDC (contract CBIELTK6…DAMA); amount 1.0000000 USDC; interval 300 s; retry delays 300, 600, 1200 s; grace 300 s. Signed by fee. |
| Subscriber-signed subscribe (sub1) | Done | [d2658f…dca766](https://stellar.expert/explorer/testnet/tx/d2658f70c946635ce231bfcc541374fba3cb38b3a4819257387f417350dca766) | Signed by sub1; returns id 1. 20:31:39. |
| Approve naming the contract as spender (sub1) | Done | [3baeff…c5c053](https://stellar.expert/explorer/testnet/tx/3baeff284a1fc91a9c3b5de3c4140cac6d44e784eb7c14f704fafa5e48c5c053) | Signed by sub1 on the USDC token: spender CDDF52QP…26PFB, 12.0000000 USDC (12 periods), expiry ledger 6147650. 20:31:44. |
| Fee-only charge | Done | [2b0e19…27beea](https://stellar.expert/explorer/testnet/tx/2b0e198a55bd5b06d87f5dc1b6fcd2fc7fd9836af9a84cf2fd90a1e67c27beea) | Signed by fee. 1.0000000 USDC from sub1 to merchant; that transfer is the transaction's only balance change, so the contract's USDC balance is unchanged. Event `charged`: Active · reason void · failures 0 · next_retry_at 1796675809 (20:36:49, one interval after the charge landed at 20:31:49). |

### Failure run (InsufficientBalance, subscription 1)

sub1 started with exactly 1.0000000 USDC, one period, so after the paid charge above it holds nothing. Every
write is signed by fee.

|# | Transaction | Ledger close time (UTC) | Event: state · reason · failures · next_retry_at | Spacing from previous | Status |
|---|---|---|---|---|---|
| PastDue 1 | [aeb945…53f41a](https://stellar.expert/explorer/testnet/tx/aeb945949e1d173b018a81bf3db47cb174726c90786fc83832fa6843ad53f41a) | 2026-12-07 20:36:54 | `charge_failed`: PastDue · InsufficientBalance · 1 · 1796676114 (20:41:54) | — (5:05 after the paid charge) | Done |
| PastDue 2 | [4cd560…06af94](https://stellar.expert/explorer/testnet/tx/4cd56089f85d40106646c0250f68a077fe3995346c9b00106c16bef98506af94) | 2026-12-07 20:41:59 | `charge_failed`: PastDue · InsufficientBalance · 2 · 1796676719 (20:51:59) | 5:05 | Done |
| PastDue 3 | [aee3d1…dbab41](https://stellar.expert/explorer/testnet/tx/aee3d1ebb070290e425878b47df62dea92bd7cf893cc93cebc4f1fabb0dbab41) | 2026-12-07 20:52:04 | `charge_failed`: PastDue · InsufficientBalance · 3 · 1796677924 (21:12:04) | 10:05 | Done |
| PastDue 4 | [d1d045…b2686e](https://stellar.expert/explorer/testnet/tx/d1d0450798e427b3b9a5719343b2901706a143999aa5e528f6a11ff1fab2686e) | 2026-12-07 21:12:09 | `charge_failed`: PastDue · InsufficientBalance · 4 · void (no further retry) | 20:05 | Done |
| Canceled (sweep) | [10d015…8f11c5](https://stellar.expert/explorer/testnet/tx/10d015dcc8ae119a6007627298a695e60cf2238cd347171274e79204368f11c5) | 2026-12-07 21:12:14 | `canceled`: Canceled · InsufficientBalance · 4 · void | 0:05 | Done |

The spacing is at least the scheduled 5, 10 and 20 minutes: the contract refuses an earlier charge with TooEarly,
and the script sends each retry once ledger time reaches the stored next_retry_at. `token_error` is void on all
four. Reads after each write (simulated, recorded in the run file): `is_entitled` true after PastDue 1 (inside
the grace window, which ends at 20:41:49), false from PastDue 2; `status` Expired after PastDue 4 until the sweep
wrote Canceled.

### AllowanceUnavailable (subscription 2, the revoke path)

|Step | Transaction | Ledger close time (UTC) | Signed by | Event or effect | Status |
|---|---|---|---|---|---|
| subscribe (id 2) | [302cda…5a7bda](https://stellar.expert/explorer/testnet/tx/302cda12699f56dd70956781f5d21119f184c6dfff459e83d7a7bd5b8c5a7bda) | 2026-12-07 20:31:59 | sub2 | returns id 2 | Done |
| approve 12 periods | [405f0a…76fbd0](https://stellar.expert/explorer/testnet/tx/405f0a102e0e02473725137365f37ec477d8941a42770b2199021314b676fbd0) | 2026-12-07 20:32:04 | sub2 | spender the contract, 12.0000000 USDC, expiry ledger 6147654 | Done |
| charge | [d8fdfc…9e0113](https://stellar.expert/explorer/testnet/tx/d8fdfca6e8dc08a351dffa58eb4c99120896b24539d65af5f174ed312f9e0113) | 2026-12-07 20:32:09 | fee | `charged`: Active · void · 0 · 1796675829 (20:37:09); 1.0000000 USDC sub2 → merchant | Done |
| revoke: approve 0 | [fb6c02…5d7a52](https://stellar.expert/explorer/testnet/tx/fb6c024354b21552f4b4bebae7099819cef789df30a395a41c1789ebb35d7a52) | 2026-12-07 20:32:14 | sub2 | allowance for the contract set to 0 on the USDC token | Done |
| charge after the revoke | [ecd894…166bc3](https://stellar.expert/explorer/testnet/tx/ecd894ecee373667d34f62ce3e5edb2cac59acac56206f3ce9cb4cfa9a166bc3) | 2026-12-07 20:37:14 | fee | `charge_failed`: PastDue · **AllowanceUnavailable** · 1 · 1796676134 (20:42:14); sub2 still holds 1 USDC, so the reason is the allowance | Done |

Subscription 2 stays PastDue: revoking the allowance on the token is recorded as AllowanceUnavailable. Contrast
the voluntary cancel on subscription 4, recorded as BySubscriber.

### TransferFailed (subscription 3)

|Step | Transaction | Ledger close time (UTC) | Signed by | Event or effect | Status |
|---|---|---|---|---|---|
| subscribe (id 3) | [06782a…c6dcd7](https://stellar.expert/explorer/testnet/tx/06782a4713f21bc1dd0924e9e525d822ac0c50175de597f9a99ef9d7ebc6dcd7) | 2026-12-07 20:32:19 | sub3 | returns id 3 | Done |
| approve 12 periods | [4593fe…053ab8](https://stellar.expert/explorer/testnet/tx/4593fe12de58ac5380f8697f282955f43cdde2e16032a758616de00a3f053ab8) | 2026-12-07 20:32:24 | sub3 | spender the contract, 12.0000000 USDC, expiry ledger 6147658 | Done |
| charge | [f53ee8…27993b](https://stellar.expert/explorer/testnet/tx/f53ee8c13e3e755589429f6e384a2523484720fabb6aece80b954ba46d27993b) | 2026-12-07 20:32:29 | fee | `charged`: Active · void · 0 · 1796675849 (20:37:29); 1.0000000 USDC sub3 → merchant | Done |
| resting sell offer | [b11418…91a6e9](https://stellar.expert/explorer/testnet/tx/b11418a593eb4ceb8e9012c0f4680356216c942da434d65d5328dd9aad91a6e9) | 2026-12-07 20:32:34 | sub3 | offer 1135759 sells sub3's remaining 1.0000000 USDC for XLM far above the market price, so it rests on the order book and reserves that USDC | Done |
| charge with the USDC reserved | [f79cae…474038](https://stellar.expert/explorer/testnet/tx/f79caeea74857e5f846ee683abd4ef83e84f475c6d3a0d1b2b1561a02c474038) | 2026-12-07 20:37:34 | fee | `charge_failed`: PastDue · **TransferFailed** · 1 · 1796676154 (20:42:34) · token_error 10. Balance and allowance checks passed; the token's `transfer_from` failed with its error 10 (balance error: the USDC is reserved by the offer), and the contract caught it with `try_transfer_from` and stored it instead of reverting | Done |

### Subscriber cancel (subscription 4)

|Step | Transaction | Ledger close time (UTC) | Signed by | Event or effect | Status |
|---|---|---|---|---|---|
| subscribe (id 4) | [fabac9…8362d2](https://stellar.expert/explorer/testnet/tx/fabac9ee113e4a1df56657f949e07ab9045ab07116cca05ee727b253d28362d2) | 2026-12-07 20:32:39 | sub4 | returns id 4 | Done |
| approve 12 periods | [15761c…80fb3e](https://stellar.expert/explorer/testnet/tx/15761c0b979b6ecf3704881bf1a0347a97271839925e79dd8327fa07b880fb3e) | 2026-12-07 20:32:44 | sub4 | spender the contract, 12.0000000 USDC, expiry ledger 6147662 | Done |
| charge | [11dda3…2fe1da](https://stellar.expert/explorer/testnet/tx/11dda395d48c2f3f4ede143598a566d3dce226588dcd9600590b7d585d2fe1da) | 2026-12-07 20:32:49 | fee | `charged`: Active · void · 0 · 1796675869 (20:37:49); 1.0000000 USDC sub4 → merchant | Done |
| subscriber-signed `cancel(4)` | [30fbea…961057](https://stellar.expert/explorer/testnet/tx/30fbeaa8f012fe6466c51cc36a0ba40cbdbf4b9d2b33d19a547b2fdcf5961057) | 2026-12-07 20:32:54 | sub4 | `canceled`: Canceled · **BySubscriber** · failures 0 · next_retry_at void. A voluntary exit is never stored as a failed payment | Done |

### Refused calls

A refused call fails in simulation, so a normal client never sends it. The script sent each one anyway, reusing the
resource footprint of an earlier successful charge, so the contract itself refused it in a closed ledger: the
transaction is failed (fee charged, no state change, no event). Expand the operation on stellar.expert to see
"Execution error N".

|Refusal | Transaction | Ledger close time (UTC) | Contract error | Status |
|---|---|---|---|---|
| Charge refused with TooEarly (5 s after the paid charge; the next charge was allowed from 20:36:49) | [366d21…921d41](https://stellar.expert/explorer/testnet/tx/366d21cb59da59ee5044b54eda9611e9dfa97cc90a2bef8f25bf8002fa921d41) | 2026-12-07 20:31:54 | `Error(Contract, #2)`: TooEarly | Done |
| Charge after Canceled (subscription 1, 5 s after the sweep) | [a35414…4035f8](https://stellar.expert/explorer/testnet/tx/a35414cb064296175bfd7681218e2c79d6eca7aab619d014a98ee142b54035f8) | 2026-12-07 21:12:19 | `Error(Contract, #3)`: AlreadyCanceled | Done |

Both refusals are `charge` calls, signed by fee. A `sweep` while a retry is still due is refused the same way
(TooEarly); it is not sent on chain separately and is proven by the contract test
`sweep_while_a_retry_is_due_is_too_early`.

### Error codes

From the generated `SubscriptionError` constant in
[packages/subscription/src/types.ts](packages/subscription/src/types.ts):

|Code | Name | When | Status |
|---|---|---|---|
| 1 | NotFound | no subscription has this id | Done |
| 2 | TooEarly | `charge` or `sweep` before it is allowed | Done |
| 3 | AlreadyCanceled | `charge`, `sweep` or `cancel` on a Canceled subscription | Done |
| 4 | InvalidPlan | the constructor arguments were rejected | Done |

### Events

|Event | Written by | Keys in its data | Status |
|---|---|---|---|
| `charged` | a successful charge | id, state, amount, paid_until, reason, failures, next_retry_at | Done |
| `charge_failed` | a charge that cannot move the funds (PastDue) | id, state, reason, failures, next_retry_at, token_error | Done |
| `canceled` | `sweep`, or `charge`, after the last retry; the subscriber's `cancel` | id, state, reason, failures, next_retry_at | Done |

The same keys are on all three: reason, failures and next_retry_at. A void reason on `charged` means success; a
void next_retry_at means no further retry; token_error is set only for TransferFailed. Every key is written even
when its value is void.

### Named contract tests

The SOW names these tests; the video shows them passing.

|Test | What it proves | Video timestamp | Status |
|---|---|---|---|
| `merchant_cannot_transfer_from_directly` | the token refuses a merchant who tries to draw on the allowance without the contract | — | Not done: shown passing in the recorded video (H-06) |
| `late_retry_starts_new_period_no_backcharge` | a successful late retry buys one period from when it lands, with no charge for the time without service | — | Not done: shown passing in the recorded video (H-06) |
| `try_transfer_from_err_is_caught_and_stored` | a token transfer error is caught and stored as TransferFailed instead of reverting | — | Not done: shown passing in the recorded video (H-06) |
| `is_entitled_true_in_grace_false_from_grace_end` | the grace-window test: is_entitled is true while PastDue inside grace and false from the end of grace | — | Not done: shown passing in the recorded video (H-06) |

Secondary: the `contract` job's summary in the tests workflow lists their `ok` lines
(https://github.com/egeagus/tezgah/actions/runs/47923579954; it needs a GitHub sign-in).

## Notes and honest limits

- Counter labels are computed in the app; they are shown in the video next to their hashes, not on the explorer.
- GitHub run summaries need a sign-in: "You must be logged in to a GitHub account to view workflow run
  information, including for public repositories" (docs.github.com, "Using workflow run logs"). On 2026-12-07 a
  signed-out browser opened a public run of another repository whose summary is known: the page showed "Sign in to
  view logs" and not the summary. The committed [guards-report.md](guards-report.md) is the same table without a
  sign-in. This is a deviation from SOW 4.1 "readable without a login", approved by the owner on 2026-12-07.
- No users; testnet only; nothing here proves behaviour on mainnet; no third-party audit.
- Testnet reset: none since the evidence was produced (see [Testnet reset](#testnet-reset)).
- Repository visibility: private during the build; public since a date written here when it is made public (the
  owner's decision).
- The demo's built JavaScript contains stellar-sdk's signing functions as unused third-party code; the npm packages
  do not (no-signing-in-published-artifact).
- SDF describes Horizon as "nearing end-of-life" (no sunset date announced); the configurable Horizon endpoint is
  the mitigation.
- `@stellar/typescript-wallet-sdk` is deprecated upstream (maintenance ends 2027-01-01); the SOW names it.
- Pull requests from forks are red on no-custody: GitHub gives them no secrets.
- `evidence/runs/*.json` keep every scripted transaction's hash, ledger, close time and decoded events as data.
- stellar.expert's event rendering was checked on a rehearsal `charge_failed` (a throwaway instance): with the
  operation expanded it shows state, reason, failures, next_retry_at and token_error, a void value as `()`. The
  decoded events of every transaction above are also in
  [evidence/runs/subscription.json](evidence/runs/subscription.json).
- **e2e verification payments.** The counter app's end-to-end test (`tests/pos-e2e.test.ts`), run against the live
  demo, pays the merchant real testnet USDC, signed by local-customer. These e2e verification payments show on the
  merchant's account page; they are not among the six Deliverable 1 links.

## Testnet reset

None has happened since the evidence was produced: on 2026-12-08 `node evidence/subscription.ts --verify` re-read
all 25 recorded transactions from Horizon. If a reset lands before the review, the script redeploys the contract
and regenerates the scripted links, the wallet-signed payments and the video are re-recorded, and this section
gives the date and what was re-run. The procedure is in
[docs/evidence-run.md](docs/evidence-run.md#after-a-testnet-reset).
