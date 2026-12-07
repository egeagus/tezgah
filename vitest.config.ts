import { defineConfig } from 'vitest/config';

// Unit tests only. Testnet tests under tests/ have their own config (tests/vitest.config.ts).
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts'],
  },
});
