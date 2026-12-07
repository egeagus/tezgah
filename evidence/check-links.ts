// Checks EVIDENCE.md: every row has a Status, and every link opens (plan 7.1, F-06, D-49).
//
//   node evidence/check-links.ts EVIDENCE.md [--all]
//
// Status: every Markdown table row under the "Deliverable 1", "Deliverable 2" and "Deliverable 3"
// headings (header and separator rows excluded) must have a Status cell that reads "Done" or
// "Not done: <reason>". A table there without a Status column fails on each of its rows.
//
// Links: every https:// URL in the file must answer 200.
//   - stellar.expert links are checked through the explorer's API
//     (api.stellar.expert/explorer/testnet/<tx|contract|account>/<id>), because the explorer page
//     itself answers 200 for any hash. A stellar.expert link that is not a testnet transaction,
//     contract or account link fails.
//   - Horizon URLs are fetched as they are.
//   - Every other URL (npm, the demo, GitHub, docs) is fetched only with --all: npm pages do not exist
//     before publishing, and GitHub answers 404 while the repository is private.
//
// Prints every finding with its line number and exits 1 if there is any, 0 otherwise (2 on usage).

import { readFileSync } from 'node:fs';

const EXPLORER_LINK = /^https:\/\/stellar\.expert\/explorer\/testnet\/(tx|contract|account)\/([0-9A-Za-z]+)$/;
const EXPLORER_API = 'https://api.stellar.expert/explorer/testnet';
const STATUS_OK = /^(Done|Not done: \S.*)$/;

function usage(): never {
  console.error('usage: node evidence/check-links.ts EVIDENCE.md [--all]');
  process.exit(2);
}

const args = process.argv.slice(2);
const all = args.includes('--all');
const files = args.filter((a) => a !== '--all');
if (files.length !== 1 || files[0]!.startsWith('-')) usage();
const file = files[0]!;
const lines = readFileSync(file, 'utf8').split('\n');

const findings: string[] = [];
const finding = (line: number, text: string): void => {
  findings.push(`${file}:${line}: ${text}`);
};

// --- Status cells -------------------------------------------------------------------------------

// Splits a table row into trimmed cells; an escaped \| stays inside its cell.
function cells(row: string): string[] {
  const body = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return body.split(/(?<!\\)\|/).map((c) => c.trim());
}

const isSeparator = (row: string): boolean => cells(row).every((c) => /^:?-{3,}:?$/.test(c));

let inDeliverable = false;
let inFence = false;
let rowsChecked = 0;
for (let i = 0; i < lines.length; i++) {
  const line = lines[i]!;
  if (/^\s*```/.test(line)) {
    inFence = !inFence;
    continue;
  }
  if (inFence) continue;
  const heading = /^(#{1,6})\s+(.*)$/.exec(line);
  if (heading) {
    if (heading[1]!.length <= 2) inDeliverable = /^Deliverable [123]\b/.test(heading[2]!);
    continue;
  }
  if (!inDeliverable || !line.trimStart().startsWith('|')) continue;

  // A table: this line and the lines after it that start with "|".
  let end = i;
  while (end + 1 < lines.length && lines[end + 1]!.trimStart().startsWith('|')) end++;
  const hasHeader = end > i && isSeparator(lines[i + 1]!);
  const status = hasHeader ? cells(line).findIndex((c) => c.toLowerCase() === 'status') : -1;
  for (let r = hasHeader ? i + 2 : i; r <= end; r++) {
    rowsChecked++;
    if (status < 0) {
      finding(r + 1, `table row without a Status column${hasHeader ? '' : ' (the table has no header row)'}`);
      continue;
    }
    const cell = cells(lines[r]!)[status];
    if (cell === undefined || cell === '') finding(r + 1, 'row has no Status cell');
    else if (!STATUS_OK.test(cell)) finding(r + 1, `Status is "${cell}", not "Done" or "Not done: <reason>"`);
  }
  i = end;
}

// --- Links --------------------------------------------------------------------------------------

const urls = new Map<string, number[]>();
for (let i = 0; i < lines.length; i++) {
  for (const m of lines[i]!.matchAll(/https:\/\/[^\s<>()[\]|`"']+/g)) {
    const url = m[0].replace(/[.,;:!?*_]+$/, '');
    urls.set(url, [...(urls.get(url) ?? []), i + 1]);
  }
}

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

// The final HTTP status after redirects, or the network error. Retries network errors, and 429 after
// the Retry-After the server asks for: stellar.expert's API allows a limited number of requests a
// minute and answers 429 with a wait of up to a minute.
async function statusOf(url: string): Promise<string> {
  let last = '';
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      await res.body?.cancel();
      if (res.status !== 429) return String(res.status);
      last = '429';
      const wait = Math.min(Number(res.headers.get('retry-after')) || 10 * attempt, 120);
      console.log(`check-links: ${new URL(url).hostname} answered 429; waiting ${wait} s as asked`);
      await sleep(1000 * wait);
    } catch (err) {
      last = `network error (${(err as Error).message})`;
      await sleep(2000 * attempt);
    }
  }
  return last;
}

let checked = 0;
let skipped = 0;
for (const [url, at] of urls) {
  const where = (text: string): void => finding(at[0]!, `${text}${at.length > 1 ? ` (also on line ${at.slice(1).join(', ')})` : ''}`);
  const host = new URL(url).hostname;
  let target = url;
  if (host === 'stellar.expert') {
    const m = EXPLORER_LINK.exec(url);
    if (!m) {
      where(`${url} is not a stellar.expert testnet transaction, contract or account link`);
      continue;
    }
    target = `${EXPLORER_API}/${m[1]}/${m[2]}`;
  } else if (!host.includes('horizon') && !all) {
    skipped++;
    continue;
  }
  checked++;
  const status = await statusOf(target);
  if (status !== '200') where(`${url} answered ${status}${target === url ? '' : ` (checked ${target})`}`);
}

for (const f of findings) console.log(`check-links: ${f}`);
console.log(
  `check-links: ${rowsChecked} table row(s) under the Deliverable headings, ${checked} link(s) checked, ` +
    `${skipped} skipped${all ? '' : ' (npm, demo, GitHub and docs links: use --all)'}, ${findings.length} finding(s)`,
);
process.exit(findings.length ? 1 : 0);
