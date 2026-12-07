import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// Checks the BUILT package, so it needs `pnpm --filter @tezgah/core run build` first.
const REPO = resolve(import.meta.dirname, '../../..');
const SRC = join(REPO, 'packages/core/src');
const DIST = join(REPO, 'packages/core/dist');

// What a browser does not have: CommonJS require, the process global, Buffer and node: modules.
const NODE_ONLY = /require\(|process\.|Buffer\.|from ['"]node:/;

function distFiles(): string[] {
  if (!existsSync(DIST)) {
    throw new Error(`${DIST} does not exist: run pnpm --filter @tezgah/core run build first`);
  }
  return readdirSync(DIST).sort();
}

describe('browser surface', () => {
  it('dist has no node-only identifiers', () => {
    const files = distFiles();
    for (const source of readdirSync(SRC).filter((f) => f.endsWith('.ts'))) {
      const base = source.slice(0, -'.ts'.length);
      expect(files, source).toContain(`${base}.js`);
      expect(files, source).toContain(`${base}.d.ts`);
    }
    const hits = files
      .filter((f) => f.endsWith('.js'))
      .flatMap((f) =>
        readFileSync(join(DIST, f), 'utf8')
          .split('\n')
          .flatMap((line, i) => (NODE_ONLY.test(line) ? [`${f}:${i + 1}: ${line.trim()}`] : [])),
      );
    expect(hits).toEqual([]);
  });

  // The token list lives only in the guard script. Copying it here would make the guard fail on
  // this file, since the guard scans every test/ directory under packages/ too.
  it('dist passes the source guard', () => {
    distFiles();
    const output = execFileSync('bash', ['scripts/no-server-side-signing.sh', 'packages/core/dist'], {
      cwd: REPO,
      env: { ...process.env, TEZGAH_BUILD_STARTED: '1' },
      encoding: 'utf8',
    });
    expect(output).toContain('no-server-side-signing: PASS');
  });
});
