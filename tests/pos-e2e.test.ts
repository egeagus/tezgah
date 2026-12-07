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
// lives under packages/.

import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { extname, join, normalize } from 'node:path';
import { parseSep7Uri, Sep7Pay } from '@stellar/typescript-wallet-sdk';
import { muxedAddress, NETWORK_PASSPHRASE, USDC_ISSUER } from '@tezgah/core';
import jsQR from 'jsqr';
import { chromium } from 'playwright-core';
import type { Browser, BrowserContextOptions, Locator, Page } from 'playwright-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const DIST = join(ROOT, 'packages/pos/dist');
const accounts = JSON.parse(await readFile(join(ROOT, 'evidence/accounts.json'), 'utf8')) as {
  evidence: { merchant: string };
  ci: { merchant: string };
};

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

describe('pos-e2e', () => {
  it('the interface switches between Turkish and English', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      // The build has a default merchant, so the app opens on the register, in the device language.
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('en');
      await page.getByText('Enter the amount (USDC)').waitFor();
      await page.getByRole('button', { name: 'Create QR' }).waitFor();

      await page.locator('[data-action="lang"][data-lang="tr"]').first().click();
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('tr');
      await page.getByText('Tutarı girin (USDC)').waitFor();
      await page.getByRole('button', { name: 'QR oluştur' }).waitFor();
      await page.getByRole('button', { name: 'Ayarlar' }).waitFor();
      expect(await page.getByText('Enter the amount (USDC)').count()).toBe(0);
      // The decimal key follows the language: "," in Turkish.
      expect(await page.locator('[data-key="decimal"]').textContent()).toBe(',');

      // The choice is kept across a reload.
      await page.reload();
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('tr');
      await page.getByText('Tutarı girin (USDC)').waitFor();

      await page.locator('[data-action="lang"][data-lang="en"]').first().click();
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe('en');
      await page.getByRole('button', { name: 'Settings' }).waitFor();
      expect(await page.locator('[data-key="decimal"]').textContent()).toBe('.');
    } finally {
      await page.context().close();
    }
  });

  it('settings reject an invalid merchant with a translated error and save a valid one', async () => {
    const page = await openApp({ locale: 'tr-TR' });
    try {
      await page.getByRole('button', { name: 'Ayarlar' }).click();
      const merchant = page.locator('input[name="merchant"]');
      // The build's default merchant is filled in.
      expect(await merchant.inputValue()).toBe(accounts.ci.merchant);

      await merchant.fill('GABC');
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await page.getByRole('alert').getByText('Geçerli bir G… adresi girin').waitFor();

      await merchant.fill(accounts.evidence.merchant);
      await page.getByRole('button', { name: 'Kaydet' }).click();
      await page.getByText('Tutarı girin (USDC)').waitFor(); // saved: back on the register

      await page.reload();
      await page.getByRole('button', { name: 'Ayarlar' }).click();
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
      expect(request.destination).toBe(muxedAddress(accounts.ci.merchant, orderId));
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

      // "Open in wallet" and "Copy payment request" carry the same request as the QR.
      expect(await page.locator('[data-request-link]').getAttribute('href')).toBe(uri);
      expect(await page.locator('[data-request-copy]').getAttribute('data-copy')).toBe(uri);
    } finally {
      await page.context().close();
    }
  });

  it('use memo instead switches the device and persists across reload', async () => {
    const page = await openApp({ locale: 'en-US' });
    try {
      const canvas = await createOrderFor(page, ['2'], 'Create QR');
      const orderId = (await page.locator('[data-order-id]').textContent())!;
      expect(parsePay((await canvas.getAttribute('data-uri'))!).destination).toBe(muxedAddress(accounts.ci.merchant, BigInt(orderId)));

      // The same order is redrawn as the plain address plus a memo carrying the order id.
      await page.getByRole('button', { name: 'Wallet rejects the address? Use memo instead' }).click();
      const memoCanvas = page.locator('canvas[data-uri*="memo_type=MEMO_TEXT"]');
      await memoCanvas.waitFor();
      const uri = (await memoCanvas.getAttribute('data-uri'))!;
      const request = parsePay(uri);
      expect(request.destination).toBe(accounts.ci.merchant);
      expect(request.memo).toBe(orderId);
      expect(request.memoType as string).toBe('MEMO_TEXT');
      expect(request.amount).toBe('2');
      expect(await page.locator('[data-order-id]').textContent()).toBe(orderId);
      expect(await page.locator('[data-request-link]').getAttribute('href')).toBe(uri);
      expect(await page.locator('[data-request-copy]').getAttribute('data-copy')).toBe(uri);
      expect(await page.getByRole('button', { name: 'Wallet rejects the address? Use memo instead' }).count()).toBe(0);

      // The device stays in memo mode: after a reload the setting is on and a new order is a memo order.
      await page.reload();
      await page.getByRole('button', { name: 'Settings' }).click();
      expect(await page.locator('input[name="memoMode"]').isChecked()).toBe(true);
      await page.getByRole('button', { name: 'Register' }).click();
      const next = parsePay((await (await createOrderFor(page, ['3'], 'Create QR')).getAttribute('data-uri'))!);
      expect(next.destination).toBe(accounts.ci.merchant);
      expect(next.memoType as string).toBe('MEMO_TEXT');
      expect(next.memo).toBe((await page.locator('[data-order-id]').textContent())!);
    } finally {
      await page.context().close();
    }
  });
});
