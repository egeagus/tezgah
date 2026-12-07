import { defineConfig } from 'vitest/config';

// Testnet tests. `root` keeps `include` inside tests/: resolved from the workspace root it would
// also sweep up the unit tests and run them with testnet timeouts.
export default defineConfig({
  root: import.meta.dirname,
  test: {
    include: ['**/*.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    silent: false,
  },
});
