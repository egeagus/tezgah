// End-to-end tests of the built POS app in the installed Google Chrome (playwright-core, channel
// 'chrome'). Local only, not run in CI.
//
//   pnpm exec vitest run --config tests/vitest.config.ts pos-e2e
//
// Without POS_URL the app is built with the CI merchant as its default merchant and served from
// packages/pos/dist by an in-process static server on 127.0.0.1. With POS_URL=https://… the build
// and the server are skipped and every test runs against that origin (the live demo). Build
// @tezgah/core first: the POS build imports its dist/.
//
// Every test opens a fresh browser context, so localStorage starts empty. Payments, when a test
// needs one, are made by the local test customer through tests/lib/testnet.ts; no payment driver
// lives under packages/. Those tests read its secret from the environment:
//
//   set -a && source "$TEZGAH_SECRETS_DIR/local-ci.env" && set +a

import { execFileSync } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { Memo, Operation } from '@stellar/stellar-sdk';
import { parseSep7Uri, Sep7Pay } from '@stellar/typescript-wallet-sdk';
import { isValidMerchant, muxedAddress, NETWORK_PASSPHRASE, parseAmount, randomOrderId, readRoot, serializeOrder, USDC_ISSUER } from '@tezgah/core';
import type { Order } from '@tezgah/core';
import jsQR from 'jsqr';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { format7, HORIZON_URL, keypairFromEnv, submitClassic, USDC } from './lib/testnet.ts';

const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'packages/pos/dist');
// Where the layout test saves its screenshots: $SCRATCH/e2e when the ENV prelude set SCRATCH.
const SHOTS = join(process.env.SCRATCH ?? tmpdir(), 'e2e');
const accounts = JSON.parse(await readFile(join(ROOT, 'evidence/accounts.json'), 'utf8')) as {
  evidence: { merchant: string };
  ci: { merchant: string };
};
// The app's default merchant: the live demo is built with the evidence merchant (D-12), the local
// build below with the CI merchant.
const MERCHANT = process.env.POS_URL ? accounts.evidence.merchant : accounts.ci.merchant;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

// Serves `dir` on 127.0.0.1; "/" is index.html. Paths outside `dir` are not reachable.
function serve(dir: string): Promise<Server> {
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    const file = normalize(join(dir, path === '/' ? 'index.html' : decodeURIComponent(path)));
    if (!file.startsWith(dir)) {
      res.writeHead(403).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let server: Server | undefined;
let browser: Browser;
let baseUrl: string;

beforeAll(async () => {
  if (process.env.POS_URL) {
    baseUrl = process.env.POS_URL;
  } else {
    execFileSync('pnpm', ['--filter', '@tezgah/pos', 'run', 'build'], {
      cwd: ROOT,
      env: { ...process.env, VITE_TEZGAH_MERCHANT: accounts.ci.merchant },
      stdio: 'inherit',
    });
    server = await serve(DIST);
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  }
  browser = await chromium.launch({ channel: 'chrome', headless: true });
});

afterAll(async () => {
  await browser?.close();
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(undefined)));
});

// A fresh context (empty localStorage) with the app loaded.
async function openApp(options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext(options);
  const page = await context.newPage();
  await page.goto(baseUrl);
  return page;
}

// Types an amount on the register keypad and creates the order; resolves once the QR is drawn.
async function createOrderFor(page: Page, keys: readonly string[], createLabel: string): Promise<Locator> {
  for (const key of keys) await page.locator(`[data-key="${key}"]`).click();
  await page.getByRole('button', { name: createLabel }).click();
  const canvas = page.locator('canvas[data-uri]');
  await canvas.waitFor();
  return canvas;
}

function parsePay(uri: string): Sep7Pay {
  const request = parseSep7Uri(uri);
  expect(request).toBeInstanceOf(Sep7Pay);
  return request as Sep7Pay;
}

// The local test customer (TEZGAH_TEST_CUSTOMER_SECRET from local-ci.env) pays `amount` USDC to
// `destination`, an M… address or the G… address with the order id as a text memo. Resolves with
// the transaction hash once its ledger has closed.
async function pay(destination: string, amount: bigint, memo?: string): Promise<string> {
  const { hash } = await submitClassic(
    keypairFromEnv('TEZGAH_TEST_CUSTOMER_SECRET'),
    [Operation.payment({ destination, asset: USDC, amount: format7(amount) })],
    memo === undefined ? undefined : Memo.text(memo),
  );
  return hash;
}

// Pays exactly what a request asks for: its destination, amount and memo.
async function payRequest(uri: string): Promise<string> {
  const request = parsePay(uri);
  return pay(request.destination!, parseAmount(request.amount!), request.memo);
}

// Orders, Settings and the language switch are in the header menu.
async function fromMenu(page: Page, name: string): Promise<void> {
  await page.locator('[data-action="menu"]').click();
  await page.locator('#menu').getByRole('button', { name, exact: true }).click();
}

// The state's code as shown on screen: beside a translated label, or the label itself where the two
// are the same (English WAITING), so the screen never prints it twice.
async function stateCode(page: Page): Promise<string | null> {
  const code = page.locator('[data-status] [data-state-code]');
  return (await code.count()) > 0 ? code.textContent() : page.locator('[data-status] .label').textContent();
}

// Waits until the order screen shows `label` (the localized state) and returns the code shown with it.
async function stateShown(page: Page, label: string, timeout = 30_000): Promise<string | null> {
  await page.locator('[data-status] .label').filter({ hasText: new RegExp(`^${label}$`) }).waitFor({ timeout });
  return stateCode(page);
}

// The countdown in seconds ("Time left: 14:58" -> 898).
async function secondsLeft(page: Page): Promise<number> {
  const match = /(\d+):(\d{2})/.exec((await page.locator('[data-countdown]').textContent()) ?? '');
  expect(match).not.toBeNull();
  return Number(match![1]) * 60 + Number(match![2]);
}

// Neither part of the request (the QR and "Copy payment request") is in the DOM.
async function expectNoRequest(page: Page): Promise<void> {
  expect(await page.locator('canvas').count()).toBe(0);
  expect(await page.locator('[data-request-copy]').count()).toBe(0);
}

// No link on the page opens the request: the app has no "open in a wallet app" link, since no iOS
// app handles one.
async function expectNoRequestLink(page: Page, uri: string): Promise<void> {
  expect(await page.evaluate((u) => Array.from(document.querySelectorAll('a')).some((a) => a.getAttribute('href') === u), uri)).toBe(false);
}

describe('pos-e2e', () => {
  it('the interface switches between Turkish and English', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      // The build has a default merchant, so the app opens on the register, in the device language.
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('en');
      await page.getByText('Enter the amount (USDC)').waitFor();
      await page.getByRole('button', { name: 'Create QR' }).waitFor();

      await fromMenu(page, 'TR');
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('tr');
      await page.getByText('Tutarı girin (USDC)').waitFor();
      await page.getByRole('button', { name: 'QR oluştur' }).waitFor();
      await page.getByRole('button', { name: 'Menü' }).click();
      await page.locator('#menu').getByRole('button', { name: 'Ayarlar' }).waitFor();
      await page.keyboard.press('Escape');
      expect(await page.getByText('Enter the amount (USDC)').count()).toBe(0);
      // The decimal key follows the language: "," in Turkish.
      expect(await page.locator('[data-key="decimal"]').textContent()).toBe(',');

      // The choice is kept across a reload.
      await page.reload();
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('tr');
      await page.getByText('Tutarı girin (USDC)').waitFor();

      await fromMenu(page, 'EN');
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('en');
      await page.getByRole('button', { name: 'Menu' }).click();
      await page.locator('#menu').getByRole('button', { name: 'Settings' }).waitFor();
      expect(await page.locator('[data-key="decimal"]').textContent()).toBe('.');
    } finally {
      await page.context().close();
    }
  });

  it('settings reject an invalid merchant with a translated error and save a valid one', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      await fromMenu(page, 'Ayarlar');
      const merchant = page.locator('input[name="merchant"]');
      // The build's default merchant is filled in.
      expect(await merchant.inputValue()).toBe(MERCHANT);

      await merchant.fill('GABC');
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await page.getByRole('alert').getByText('Geçerli bir G… adresi girin').waitFor();

      await merchant.fill(accounts.evidence.merchant);
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await page.getByText('Tutarı girin (USDC)').waitFor(); // saved: back on the register

      await page.reload();
      await fromMenu(page, 'Ayarlar');
      expect(await page.locator('input[name="merchant"]').inputValue()).toBe(accounts.evidence.merchant);
    } finally {
      await page.context().close();
    }
  });

  it('shows a QR for an amount and decodes to the same request', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      for (const key of ['1', '2', 'decimal', '5', '0']) await page.locator(`[data-key="${key}"]`).click();
      expect(await page.locator('[data-amount]').textContent()).toBe('12,50');
      const canvas = await createOrderFor(page, [], 'QR oluştur');

      const uri = (await canvas.getAttribute('data-uri'))!;
      const orderId = BigInt((await page.locator('[data-order-id]').textContent())!);
      const request = parsePay(uri);
      expect(request.destination).toBe(muxedAddress(MERCHANT, orderId));
      expect(request.amount).toBe('12.5');
      expect(request.assetCode).toBe('USDC');
      expect(request.assetIssuer).toBe(USDC_ISSUER);
      expect(request.networkPassphrase).toBe(NETWORK_PASSPHRASE);

      // The image itself encodes the same string.
      const image = await canvas.evaluate((c: HTMLCanvasElement) => {
        const data = c.getContext('2d')!.getImageData(0, 0, c.width, c.height);
        return { width: data.width, height: data.height, pixels: Array.from(data.data) };
      });
      expect(image.width).toBeGreaterThanOrEqual(300);
      const decoded = jsQR.default(Uint8ClampedArray.from(image.pixels), image.width, image.height);
      expect(decoded?.data).toBe(uri);

      // "Copy payment request" carries the same request as the QR, and no link opens it.
      expect(await page.locator('[data-request-copy]').getAttribute('data-copy')).toBe(uri);
      await expectNoRequestLink(page, uri);
    } finally {
      await page.context().close();
    }
  });

  it('use memo instead switches the device and persists across reload', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      const canvas = await createOrderFor(page, ['2'], 'Create QR');
      const orderId = (await page.locator('[data-order-id]').textContent())!;
      expect(parsePay((await canvas.getAttribute('data-uri'))!).destination).toBe(muxedAddress(MERCHANT, BigInt(orderId)));

      // The same order is redrawn as the plain address plus a memo carrying the order id.
      await page.getByRole('button', { name: "Customer's wallet says the address is invalid? Use memo instead" }).click();
      const memoCanvas = page.locator('canvas[data-uri*="memo_type=MEMO_TEXT"]');
      await memoCanvas.waitFor();
      const uri = (await memoCanvas.getAttribute('data-uri'))!;
      const request = parsePay(uri);
      expect(request.destination).toBe(MERCHANT);
      expect(request.memo).toBe(orderId);
      expect(request.memoType as string).toBe('MEMO_TEXT');
      expect(request.amount).toBe('2');
      expect(await page.locator('[data-order-id]').textContent()).toBe(orderId);
      expect(await page.locator('[data-request-copy]').getAttribute('data-copy')).toBe(uri);
      expect(await page.getByRole('button', { name: "Customer's wallet says the address is invalid? Use memo instead" }).count()).toBe(0);

      // The device stays in memo mode: after a reload the setting is on and a new order is a memo order.
      await page.reload();
      await fromMenu(page, 'Settings');
      expect(await page.locator('input[name="memoMode"]').isChecked()).toBe(true);
      await page.getByRole('button', { name: 'Register' }).click();
      const next = parsePay((await (await createOrderFor(page, ['3'], 'Create QR')).getAttribute('data-uri'))!);
      expect(next.destination).toBe(MERCHANT);
      expect(next.memoType as string).toBe('MEMO_TEXT');
      expect(next.memo).toBe((await page.locator('[data-order-id]').textContent())!);
    } finally {
      await page.context().close();
    }
  });

  it('confirms an exact payment with its hash and hides the request', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      const canvas = await createOrderFor(page, ['decimal', '1'], 'QR oluştur'); // 0,10 USDC
      expect(await stateShown(page, 'BEKLENİYOR')).toBe('WAITING');
      const hash = await payRequest((await canvas.getAttribute('data-uri'))!);

      // No refresh: the screen moves on by itself once the payment's ledger has closed.
      expect(await stateShown(page, 'ONAYLANDI')).toBe('CONFIRMED');
      const link = page.getByRole('link', { name: hash, exact: true });
      expect(await link.getAttribute('href')).toBe(`https://stellar.expert/explorer/testnet/tx/${hash}`);
      // A paid order asks for nothing: no QR, no "Copy payment request".
      await expectNoRequest(page);
    } finally {
      await page.context().close();
    }
  });

  it('an underpaid order asks for the remaining amount and a top-up confirms it', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      const canvas = await createOrderFor(page, ['2'], 'QR oluştur');
      const first = parsePay((await canvas.getAttribute('data-uri'))!);
      expect(first.amount).toBe('2');
      const partHash = await pay(first.destination!, 15_000_000n); // 1.50 of 2.00
      expect(await stateShown(page, 'EKSİK ÖDEME')).toBe('UNDERPAID');

      // The QR and the copy button carry one request for the remaining 0.50, to the same order.
      const rest = page.locator('canvas[data-uri*="amount=0.5&"]');
      await rest.waitFor({ timeout: 30_000 });
      expect(await page.locator('canvas').count()).toBe(1);
      const uri = (await rest.getAttribute('data-uri'))!;
      const request = parsePay(uri);
      expect(request.amount).toBe('0.5');
      expect(request.destination).toBe(first.destination);
      expect(await page.locator('[data-request-copy]').getAttribute('data-copy')).toBe(uri);

      const topUpHash = await payRequest(uri);
      expect(await stateShown(page, 'ONAYLANDI')).toBe('CONFIRMED');
      await page.getByRole('link', { name: partHash, exact: true }).waitFor();
      await page.getByRole('link', { name: topUpHash, exact: true }).waitFor();
      await expectNoRequest(page);
    } finally {
      await page.context().close();
    }
  });

  it('a memo-mode payment confirms', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      await fromMenu(page, 'Ayarlar');
      await page.locator('input[name="memoMode"]').check();
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await page.getByText('Tutarı girin (USDC)').waitFor();

      const canvas = await createOrderFor(page, ['decimal', '1'], 'QR oluştur');
      const uri = (await canvas.getAttribute('data-uri'))!;
      const request = parsePay(uri);
      expect(request.destination).toBe(MERCHANT);
      expect(request.memoType as string).toBe('MEMO_TEXT');
      expect(request.memo).toBe(await page.locator('[data-order-id]').textContent());

      const hash = await payRequest(uri); // G… + MEMO_TEXT with the order id
      expect(await stateShown(page, 'ONAYLANDI')).toBe('CONFIRMED');
      await page.getByRole('link', { name: hash, exact: true }).waitFor();
    } finally {
      await page.context().close();
    }
  });

  it('a payment made while offline appears after reconnect', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      const canvas = await createOrderFor(page, ['decimal', '1'], 'Create QR');
      const uri = (await canvas.getAttribute('data-uri'))!;
      expect(await stateShown(page, 'WAITING')).toBe('WAITING');

      await page.context().setOffline(true);
      await page.locator('[data-banner]').getByText('Offline. Payments will be checked when the connection returns.').waitFor();
      // The QR stays up: the customer's wallet pays over its own network.
      expect(await page.locator('canvas[data-uri]').getAttribute('data-uri')).toBe(uri);

      const hash = await payRequest(uri);
      // The payment is on the ledger, but the device cannot see it, and the drop changes no state.
      expect(await stateCode(page)).toBe('WAITING');

      await page.context().setOffline(false);
      expect(await stateShown(page, 'CONFIRMED', 20_000)).toBe('CONFIRMED');
      await page.getByRole('link', { name: hash, exact: true }).waitFor();
      await page.locator('[data-banner]').getByText('Back online. Missed payments were checked.').waitFor();
    } finally {
      await page.context().close();
    }
  });

  it('an open order survives a reload', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      const canvas = await createOrderFor(page, ['3'], 'Create QR');
      const orderId = await page.locator('[data-order-id]').textContent();
      const uri = await canvas.getAttribute('data-uri');
      const before = await secondsLeft(page);

      await page.reload();
      const again = page.locator('canvas[data-uri]');
      await again.waitFor();
      expect(await page.locator('[data-order-id]').textContent()).toBe(orderId);
      expect(await again.getAttribute('data-uri')).toBe(uri);
      expect(await stateCode(page)).toBe('WAITING');

      // The countdown goes on from the order's expiry: it did not restart, and it is still running.
      const after = await secondsLeft(page);
      expect(after).toBeGreaterThan(0);
      expect(after).toBeLessThan(before + 10); // the ledger clock offset can move it by a few seconds
      await expect.poll(() => secondsLeft(page), { timeout: 15_000 }).toBeLessThan(after);
    } finally {
      await page.context().close();
    }
  });

  it('an order past its expiry shows SÜRESİ DOLDU after the first poll', async () => {
    // A seeded order whose expiry has passed: no TTL setting exists in the app, so the test writes
    // one into the device's storage the way the app stores orders.
    const root = await readRoot(HORIZON_URL);
    const now = Math.floor(Date.now() / 1000);
    const seeded = {
      id: randomOrderId(),
      merchant: MERCHANT,
      amount: 10_000_000n,
      mode: 'muxed',
      createdLedger: root.latestLedger - 20,
      createdAt: now - 960,
      expiresAt: now - 60,
      payments: [],
      state: 'WAITING',
      finalized: false,
    } satisfies Order;

    const page = await openApp({ locale: 'tr-TR' });
    try {
      await page.evaluate(
        ([key, value]) => localStorage.setItem(key, value),
        [`tezgah.orders.${MERCHANT}`, JSON.stringify([serializeOrder(seeded)])] as const,
      );
      await page.reload();
      expect(await page.locator('[data-order-id]').textContent()).toBe(seeded.id.toString());

      expect(await stateShown(page, 'SÜRESİ DOLDU')).toBe('EXPIRED');
      expect(await page.locator('[data-countdown]').count()).toBe(0);
      await expectNoRequest(page);
    } finally {
      await page.context().close();
    }
  });

  it('the receipt shows order, amount, state and hash and saves a PNG', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      const canvas = await createOrderFor(page, ['decimal', '1'], 'Create QR'); // 0.10 USDC
      const orderId = (await page.locator('[data-order-id]').textContent())!;
      const hash = await payRequest((await canvas.getAttribute('data-uri'))!);
      expect(await stateShown(page, 'CONFIRMED')).toBe('CONFIRMED');

      await page.getByRole('button', { name: 'Receipt', exact: true }).click();
      const receipt = page.locator('#screen-receipt');
      await receipt.getByRole('heading', { name: 'Tezgah · Payment receipt' }).waitFor();
      expect(await receipt.locator('[data-order-id]').textContent()).toBe(orderId);
      expect(await receipt.locator('[data-expected]').textContent()).toBe('0.10 USDC');
      expect(await receipt.locator('[data-received]').textContent()).toBe('0.10 USDC');
      expect(await receipt.locator('[data-status] .label').textContent()).toBe('CONFIRMED');
      expect(await receipt.locator('[data-status] [data-state-code]').count()).toBe(0); // English: not printed twice
      expect(await receipt.getByRole('link', { name: hash, exact: true }).getAttribute('href')).toBe(
        `https://stellar.expert/explorer/testnet/tx/${hash}`,
      );
      // Copy text carries the same receipt as text.
      const text = (await receipt.getByRole('button', { name: 'Copy text' }).getAttribute('data-copy'))!;
      for (const line of [`Order no: ${orderId}`, '0.10 USDC', 'CONFIRMED', hash]) expect(text.split('\n')).toContain(line);

      // Save downloads the receipt drawn as a 720 x 1080 PNG named after the order.
      const [download] = await Promise.all([page.waitForEvent('download'), receipt.getByRole('button', { name: 'Save' }).click()]);
      expect(download.suggestedFilename()).toBe(`tezgah-${orderId}.png`);
      const png = await readFile((await download.path())!);
      expect(png.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([720, 1080]); // IHDR width, height

      // Back is the header arrow.
      await page.getByRole('button', { name: 'Back' }).click();
      expect(await stateShown(page, 'CONFIRMED')).toBe('CONFIRMED');
    } finally {
      await page.context().close();
    }
  });

  it('the service worker controls the page and the shell reloads offline', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      // registerSW.js registers sw.js on load; once its precache is in, it skips waiting and claims
      // the open page.
      const sw = new URL('sw.js', page.url()).href;
      await expect
        .poll(() => page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null), { timeout: 60_000 })
        .toBe(sw);

      // Offline, the service worker serves the app shell from its precache and the register works.
      await page.context().setOffline(true);
      const response = await page.reload();
      expect(response?.fromServiceWorker()).toBe(true);
      await page.locator('[data-banner]').getByText('Offline. Payments will be checked when the connection returns.').waitFor();
      for (const key of ['1', '2']) await page.locator(`[data-key="${key}"]`).click();
      expect(await page.locator('[data-amount]').textContent()).toBe('12');
      expect(await page.getByRole('button', { name: 'Create QR' }).isEnabled()).toBe(true);
      expect(await page.evaluate(() => navigator.serviceWorker.controller?.scriptURL ?? null)).toBe(sw);
    } finally {
      await page.context().close();
    }
  });

  it('layout fits a phone and a tablet', async () => {
    await mkdir(SHOTS, { recursive: true });
    const viewports = [
      ['phone', { width: 390, height: 844 }],
      ['tablet', { width: 1024, height: 768 }],
    ] as const;
    for (const [device, viewport] of viewports) {
      // Turkish: its labels are the longer ones.
      const page = await openApp({ locale: 'tr-TR', viewport });
      try {
        // No horizontal scrolling on any screen that needs no payment, the order screen with its QR
        // and full M… address included.
        const fits = async (screen: string) => {
          const { scrollWidth, innerWidth } = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }));
          expect(scrollWidth, `${device} ${screen}`).toBeLessThanOrEqual(innerWidth);
          await page.screenshot({ path: join(SHOTS, `${device}-${screen}.png`), fullPage: true });
        };
        for (const key of ['1', '2', 'decimal', '5', '0']) await page.locator(`[data-key="${key}"]`).click();
        await fits('register');
        await createOrderFor(page, [], 'QR oluştur');
        await fits('order');
        await fromMenu(page, 'Siparişler');
        await page.locator('[data-orders] li').first().waitFor();
        await fits('orders');
        await fromMenu(page, 'Ayarlar');
        await page.locator('input[name="merchant"]').waitFor();
        await fits('settings');
      } finally {
        await page.context().close();
      }
    }
  });

  it('the demo build opens on the register with the default merchant', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      // A fresh device has saved no settings, so the merchant is the one built into the app, and the
      // app opens on the register, not on Settings.
      expect(await page.evaluate(() => localStorage.getItem('tezgah.settings'))).toBeNull();
      await page.locator('#screen-register').getByText('Enter the amount (USDC)').waitFor();
      expect(await page.locator('#screen-settings').isHidden()).toBe(true);

      // It shows a payment QR without any setup, to that merchant.
      const canvas = await createOrderFor(page, ['1'], 'Create QR');
      const orderId = BigInt((await page.locator('[data-order-id]').textContent())!);
      const destination = parsePay((await canvas.getAttribute('data-uri'))!).destination;
      await fromMenu(page, 'Settings');
      const merchant = await page.locator('input[name="merchant"]').inputValue();
      expect(isValidMerchant(merchant)).toBe(true);
      expect(destination).toBe(muxedAddress(merchant, orderId));
    } finally {
      await page.context().close();
    }
  });
});
