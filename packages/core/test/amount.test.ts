import { describe, expect, it } from 'vitest';
import { formatAmount, parseAmount } from '../src/amount.js';
import { TezgahError } from '../src/errors.js';

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof TezgahError) return error.code;
    throw error;
  }
  return undefined;
}

describe('amount', () => {
  it('parses up to 7 decimals and rejects 8', () => {
    expect(parseAmount('1.2345678')).toBe(12345678n);
    expect(parseAmount('12.5')).toBe(125000000n);
    expect(parseAmount('3')).toBe(30000000n);
    expect(parseAmount('0')).toBe(0n);
    expect(errorCode(() => parseAmount('1.23456789'))).toBe('INVALID_AMOUNT');
  });

  it('rejects signs, exponents, commas and spaces', () => {
    for (const text of ['-1', '+1', '1e3', '1,5', ' 1', '1 ', '', 'abc', '1.', '.5']) {
      expect(errorCode(() => parseAmount(text)), JSON.stringify(text)).toBe('INVALID_AMOUNT');
    }
  });

  it('round-trips int64 max and rejects above it', () => {
    expect(parseAmount('922337203685.4775807')).toBe(9223372036854775807n);
    expect(formatAmount(9223372036854775807n)).toBe('922337203685.4775807');
    expect(errorCode(() => parseAmount('922337203685.4775808'))).toBe('INVALID_AMOUNT');
  });

  it('formats canonically', () => {
    expect(formatAmount(125000000n)).toBe('12.5');
    expect(formatAmount(10000000n)).toBe('1');
    expect(formatAmount(1n)).toBe('0.0000001');
    expect(formatAmount(0n)).toBe('0');
  });

  it('adds 0.1 and 0.2 exactly', () => {
    expect(parseAmount('0.1') + parseAmount('0.2')).toBe(parseAmount('0.3'));
  });
});
