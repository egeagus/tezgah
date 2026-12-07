// Shared testnet helpers for tests/ and evidence/. Testnet only: every URL and the passphrase below
// are the public test network's. These helpers sign with the throwaway test accounts that
// evidence/setup.ts creates (plan section 8); they live outside packages/ and are never published.
//
// Amounts are bigint stroops (1 USDC = 10_000_000n). Horizon reports amounts as 7-decimal strings,
// and format7() produces exactly that form for comparisons.
//
// No helper ever prints or returns a secret seed. keypairFromEnv() reads one from the environment
// and errors name the variable, never its value.

import {
  Account,
  AccountRequiresMemoError,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  NotFoundError,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from '@stellar/stellar-sdk';
import type { Memo, Transaction, xdr } from '@stellar/stellar-sdk';

export const HORIZON_URL = 'https://horizon-testnet.stellar.org';
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const FRIENDBOT_URL = 'https://friendbot.stellar.org';
export const NETWORK_PASSPHRASE = Networks.TESTNET;
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

// Circle's testnet USDC (developers.circle.com/stablecoins/usdc-contract-addresses) and its
// Stellar Asset Contract id (Horizon /assets contract_id).
export const USDC_ISSUER = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const USDC = new Asset('USDC', USDC_ISSUER);
export const USDC_SAC = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

export const horizon = new Horizon.Server(HORIZON_URL);
export const rpcServer = new rpc.Server(RPC_URL);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function keypairFromEnv(name: string): Keypair {
  const value = process.env[name];
  if (!value) throw new Error(`missing environment variable ${name}`);
  try {
    return Keypair.fromSecret(value);
  } catch {
    throw new Error(`environment variable ${name} is not a valid secret seed`);
  }
}

// '12.5000000' for 125_000_000n: the 7-decimal form Horizon uses for every amount.
export function format7(n: bigint): string {
  const sign = n < 0n ? '-' : '';
  const abs = n < 0n ? -n : n;
  return `${sign}${abs / 10_000_000n}.${(abs % 10_000_000n).toString().padStart(7, '0')}`;
}

function parse7(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(s);
  if (!m) throw new Error(`not a 7-decimal amount: ${s}`);
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? '').padEnd(7, '0'));
}

// The Horizon account, or null when it does not exist on testnet.
export async function loadAccount(publicKey: string): Promise<Horizon.AccountResponse | null> {
  try {
    return await horizon.loadAccount(publicKey);
  } catch (e) {
    if (e instanceof NotFoundError) return null;
    throw e;
  }
}

function usdcLine(account: Horizon.AccountResponse) {
  return account.balances.find(
    (b) => 'asset_code' in b && b.asset_code === 'USDC' && b.asset_issuer === USDC_ISSUER,
  );
}

// Funds a new account with friendbot's 10,000 XLM and waits until Horizon serves it. An account
// that already exists is left alone (friendbot refuses a second funding with HTTP 400).
export async function friendbot(publicKey: string): Promise<void> {
  if (await loadAccount(publicKey)) return;
  const res = await fetch(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(publicKey)}`);
  if (!res.ok && res.status !== 400) throw new Error(`friendbot returned HTTP ${res.status} for ${publicKey}`);
  for (let i = 0; i < 15; i++) {
    if (await loadAccount(publicKey)) return;
    await sleep(2_000);
  }
  throw new Error(`friendbot: ${publicKey} still does not exist on Horizon after 30 s (HTTP ${res.status})`);
}

export interface Submitted {
  hash: string;
  ledger: number;
}

// The per-operation fee bid: the 90th percentile of the fees Horizon saw charged recently, and at
// least 1000 stroops, so a busy testnet does not leave the transaction waiting out its time bound.
async function classicFee(): Promise<string> {
  const res = await fetch(`${HORIZON_URL}/fee_stats`);
  if (!res.ok) throw new Error(`fee_stats: HTTP ${res.status}`);
  const body = (await res.json()) as { fee_charged: { p90: string } };
  return String(Math.max(Number(body.fee_charged.p90), 1000));
}

// The hash's result on Horizon: { hash, ledger } if it landed successfully, null if Horizon does not
// know it. A landed failure throws.
async function landedClassic(hash: string): Promise<Submitted | null> {
  const res = await fetch(`${HORIZON_URL}/transactions/${hash}`);
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`transactions/${hash}: HTTP ${res.status}`);
  const tx = (await res.json()) as { successful: boolean; ledger: number };
  if (!tx.successful) throw new Error(`transaction ${hash} landed and failed`);
  return { hash, ledger: tx.ledger };
}

// Builds, signs with `signer` (also the source account) and submits a classic transaction to Horizon.
// A rejected transaction throws with Horizon's result codes, which say why. Horizon's 504
// "Transaction Submission Timeout" and a dropped connection do not mean the transaction failed: the
// same signed envelope (same hash) is sent again, up to 3 times, and before each resend Horizon is
// asked whether that hash has already landed.
export async function submitClassic(
  signer: Keypair,
  operations: xdr.Operation[],
  memo?: Memo,
): Promise<Submitted> {
  const source = await horizon.loadAccount(signer.publicKey());
  const builder = new TransactionBuilder(source, { fee: await classicFee(), networkPassphrase: NETWORK_PASSPHRASE });
  for (const op of operations) builder.addOperation(op);
  if (memo) builder.addMemo(memo);
  const tx = builder.setTimeout(60).build();
  tx.sign(signer);
  const hash = Buffer.from(tx.hash()).toString('hex');
  for (let attempt = 0; ; attempt++) {
    if (attempt > 0) {
      const landed = await landedClassic(hash);
      if (landed) return landed;
    }
    try {
      const res = await horizon.submitTransaction(tx);
      return { hash: res.hash, ledger: res.ledger };
    } catch (e) {
      const response = (e as { response?: { status?: number; data?: { extras?: { result_codes?: unknown } } } }).response;
      const codes = response?.data?.extras?.result_codes;
      if (codes) {
        // A resend can lose the race against its own first submission landing (tx_bad_seq).
        const landed = attempt > 0 ? await landedClassic(hash) : null;
        if (landed) return landed;
        throw new Error(`transaction ${hash} rejected: ${JSON.stringify(codes)}`);
      }
      const retriable = response?.status === 504 || (response === undefined && !(e instanceof AccountRequiresMemoError));
      if (!retriable || attempt >= 3) throw e;
      await sleep(5_000);
    }
  }
}

// Adds the USDC trustline if the account lacks one. Returns the change_trust hash, or null if the
// trustline already existed.
export async function ensureTrustline(signer: Keypair): Promise<string | null> {
  const account = await loadAccount(signer.publicKey());
  if (!account) throw new Error(`ensureTrustline: ${signer.publicKey()} does not exist on testnet`);
  if (usdcLine(account)) return null;
  const { hash } = await submitClassic(signer, [Operation.changeTrust({ asset: USDC })]);
  return hash;
}

// USDC balance in stroops. Throws if the account has no USDC trustline, so a missing trustline is
// never mistaken for a zero balance.
export async function usdcBalance(publicKey: string): Promise<bigint> {
  const account = await loadAccount(publicKey);
  if (!account) throw new Error(`usdcBalance: ${publicKey} does not exist on testnet`);
  const line = usdcLine(account);
  if (!line) throw new Error(`usdcBalance: ${publicKey} has no USDC trustline`);
  return parse7(line.balance);
}

// Buys exactly `amount` USDC for the signer with its own XLM: a path payment strict-receive to
// itself, which crosses the testnet XLM/USDC AMM. The quote comes from /paths/strict-receive and the
// send-max is 1.5x the quote, so a small price move between quote and submit does not fail it.
export async function buyUsdc(signer: Keypair, amount: bigint): Promise<Submitted> {
  const quote = await horizon.strictReceivePaths([Asset.native()], USDC, format7(amount)).call();
  const best = quote.records
    .filter((r) => r.source_asset_type === 'native')
    .sort((a, b) => (parse7(a.source_amount) < parse7(b.source_amount) ? -1 : 1))[0];
  if (!best) {
    throw new Error(`buyUsdc: no XLM->USDC path for ${format7(amount)} USDC (has the testnet AMM gone? plan R-05)`);
  }
  const sendMax = (parse7(best.source_amount) * 3n + 1n) / 2n;
  return submitClassic(signer, [
    Operation.pathPaymentStrictReceive({
      sendAsset: Asset.native(),
      sendMax: format7(sendMax),
      destination: signer.publicKey(),
      destAsset: USDC,
      destAmount: format7(amount),
      path: best.path.map((p) => (p.asset_type === 'native' ? Asset.native() : new Asset(p.asset_code, p.asset_issuer))),
    }),
  ]);
}

// GET /transactions/{hash}. Retries a 404 for up to 30 s: Horizon ingests a Soroban transaction a
// few seconds after RPC reports it (plan R-24).
export async function horizonTx(hash: string): Promise<Horizon.HorizonApi.TransactionResponse> {
  for (let i = 0; ; i++) {
    const res = await fetch(`${HORIZON_URL}/transactions/${hash}`);
    if (res.ok) return (await res.json()) as Horizon.HorizonApi.TransactionResponse;
    if (res.status !== 404 || i >= 15) throw new Error(`horizonTx: HTTP ${res.status} for ${hash}`);
    await sleep(2_000);
  }
}

// GET /transactions/{hash}/operations. Narrow each record on its `type`.
export async function horizonOperations(hash: string): Promise<Horizon.HorizonApi.BaseOperationResponse[]> {
  const res = await fetch(`${HORIZON_URL}/transactions/${hash}/operations?limit=200`);
  if (!res.ok) throw new Error(`horizonOperations: HTTP ${res.status} for ${hash}`);
  const body = (await res.json()) as { _embedded: { records: Horizon.HorizonApi.BaseOperationResponse[] } };
  return body._embedded.records;
}

function sorobanDataOf(tx: Transaction): xdr.SorobanTransactionData {
  const envelope = tx.toEnvelope();
  if (envelope.type !== 'envelopeTypeTx' || envelope.value.tx.ext.type !== 'sorobanData') {
    throw new Error('prepared transaction carries no SorobanTransactionData');
  }
  return envelope.value.tx.ext.sorobanData;
}

export type LandedResponse = rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse;

// Sends without preflight and polls RPC until the transaction is no longer NOT_FOUND. Returns the
// final SUCCESS or FAILED response; judging it is the caller's job.
async function sendAndPoll(tx: Transaction): Promise<{ hash: string; response: LandedResponse }> {
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status !== 'PENDING' && sent.status !== 'DUPLICATE') {
    // errorResult is a TransactionResult; its base64 decodes with `stellar xdr decode`.
    const detail = sent.errorResult ? ` (TransactionResult ${sent.errorResult.toXdr('base64')})` : '';
    throw new Error(`sendTransaction ${sent.hash}: ${sent.status}${detail}`);
  }
  for (let i = 0; i < 60; i++) {
    const response = await rpcServer.getTransaction(sent.hash);
    if (response.status !== 'NOT_FOUND') return { hash: sent.hash, response };
    await sleep(1_000);
  }
  throw new Error(`getTransaction ${sent.hash}: still NOT_FOUND after 60 s`);
}

function contractEvents(response: LandedResponse): xdr.ContractEvent[] {
  return response.events?.contractEventsXdr.flat() ?? [];
}

export interface Invoked extends Submitted {
  returnValue: xdr.ScVal | undefined;
  events: xdr.ContractEvent[];
  // The prepared transaction's footprint, resources and resource fee. sendWithSorobanData reuses it
  // to land a call that simulation would refuse (plan 7.3).
  sorobanData: xdr.SorobanTransactionData;
}

// Prepares (simulates), signs with `signer` as the source account, sends and polls a contract call.
// A simulation failure throws before anything is sent; a FAILED result throws with the hash.
export async function invokeContract(
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<Invoked> {
  const source = await rpcServer.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const prepared = await rpcServer.prepareTransaction(tx);
  const sorobanData = sorobanDataOf(prepared);
  prepared.sign(signer);
  const { hash, response } = await sendAndPoll(prepared);
  if (response.status !== 'SUCCESS') throw new Error(`${method} on ${contractId} landed FAILED: ${hash}`);
  return { hash, ledger: response.ledger, returnValue: response.returnValue, events: contractEvents(response), sorobanData };
}

// Lands a contract call that simulation would refuse (plan 7.3): the same operation is rebuilt from
// the signer's current sequence with a SAVED SorobanTransactionData from an earlier successful call,
// whose footprint covers what the refusing path reads. The resource fee is raised by 20% and the
// inclusion fee is 100 stroops, so the total is 100 + resourceFee x 1.2. No preflight. Returns the
// landed response, SUCCESS or FAILED; asserting the expected contract error is the caller's job.
export async function sendWithSorobanData(
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[],
  saved: xdr.SorobanTransactionData,
): Promise<{ hash: string; response: LandedResponse }> {
  const data = new SorobanDataBuilder(saved).setResourceFee((saved.resourceFee * 12n) / 10n).build();
  const source = await rpcServer.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setSorobanData(data)
    .setTimeout(60)
    .build();
  tx.sign(signer);
  return sendAndPoll(tx);
}

// The USDC SAC balance of any address (G or C), by simulating balance(id). Nothing is sent, so the
// simulation's source only has to be a well-formed account; the issuer is used.
export async function sacBalance(address: string): Promise<bigint> {
  const tx = new TransactionBuilder(new Account(USDC_ISSUER, '0'), {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(new Contract(USDC_SAC).call('balance', new Address(address).toScVal()))
    .setTimeout(60)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result) {
    throw new Error(`sacBalance(${address}): simulation failed${'error' in sim ? `: ${sim.error}` : ''}`);
  }
  return BigInt(scValToNative(sim.result.retval));
}

// approve(from = signer, spender, amount, expirationLedger) on the USDC SAC, signed by the owner.
export async function sacApprove(
  signer: Keypair,
  spender: string,
  amount: bigint,
  expirationLedger: number,
): Promise<Invoked> {
  return invokeContract(signer, USDC_SAC, 'approve', [
    new Address(signer.publicKey()).toScVal(),
    new Address(spender).toScVal(),
    nativeToScVal(amount, { type: 'i128' }),
    nativeToScVal(expirationLedger, { type: 'u32' }),
  ]);
}

// The latest ledger sequence RPC knows (the base for approve's expiration ledger).
export async function latestLedger(): Promise<number> {
  return (await rpcServer.getLatestLedger()).sequence;
}

// Polls Horizon's newest ledger until its close time is at or after `t` (unix seconds). Waiting on
// LEDGER time, not wall time, is what makes a contract's `now >= t` check pass.
export async function waitForLedgerTime(t: number | bigint): Promise<{ sequence: number; closeTime: number }> {
  for (;;) {
    const res = await fetch(`${HORIZON_URL}/ledgers?order=desc&limit=1`);
    if (!res.ok) throw new Error(`waitForLedgerTime: HTTP ${res.status} from /ledgers`);
    const body = (await res.json()) as { _embedded: { records: { sequence: number; closed_at: string }[] } };
    const latest = body._embedded.records[0];
    if (!latest) throw new Error('waitForLedgerTime: /ledgers returned no record');
    const closeTime = Date.parse(latest.closed_at) / 1000;
    if (BigInt(closeTime) >= BigInt(t)) return { sequence: latest.sequence, closeTime };
    await sleep(2_000);
  }
}

// A manage_sell_offer selling `amount` USDC for XLM at `price` XLM per USDC. The default 1000 is
// far above the best resting bid (about 9.19 today), so the offer rests instead of filling (plan
// R4 section 2). The USDC it locks raises the account's selling liabilities, which is what makes a
// later transfer_from fail with SAC error 10 (sub3, plan 7.2). Throws if the offer did not rest.
export async function placeRestingSellOffer(
  signer: Keypair,
  amount: bigint,
  price = '1000',
): Promise<{ hash: string; offerId: string }> {
  const { hash } = await submitClassic(signer, [
    Operation.manageSellOffer({ selling: USDC, buying: Asset.native(), amount: format7(amount), price }),
  ]);
  const offers = await horizon.offers().forAccount(signer.publicKey()).limit(200).call();
  const resting = offers.records
    .filter((o) => o.selling.asset_code === 'USDC' && o.selling.asset_issuer === USDC_ISSUER)
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1))[0];
  if (!resting) throw new Error(`placeRestingSellOffer: offer from ${hash} did not rest (it filled or was deleted)`);
  return { hash, offerId: String(resting.id) };
}

// Deletes an offer placed by placeRestingSellOffer (amount 0 removes it).
export async function cancelOffer(signer: Keypair, offerId: string): Promise<string> {
  const { hash } = await submitClassic(signer, [
    Operation.manageSellOffer({ selling: USDC, buying: Asset.native(), amount: '0', price: '1', offerId }),
  ]);
  return hash;
}

// next_retry_at from a Tezgah subscription event (charged, charge_failed or canceled; plan 5.7).
// The key is present on all three (sparse = false); a void value decodes to null and means "no
// further retry". A missing key means the event is not one of ours, which throws.
export function nextRetryFromEvent(event: xdr.ContractEvent): bigint | null {
  const data: unknown = scValToNative(event.body.v0.data);
  if (data === null || typeof data !== 'object' || !('next_retry_at' in data)) {
    throw new Error('event data has no next_retry_at key: not a Tezgah subscription event');
  }
  const value = (data as { next_retry_at: unknown }).next_retry_at;
  return value === null || value === undefined ? null : BigInt(value as bigint | number);
}
