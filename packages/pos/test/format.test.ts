import { describe, expect, it } from 'vitest';
import { formatMoney, formatTyped, keypad, keypadStroops } from '../src/format.js';
import type { KeypadKey } from '../src/format.js';

function press(keys: readonly KeypadKey[], start = ''): string {
  return keys.reduce(keypad, start);
}

describe('format', () => {
  it('money uses a comma in Turkish and a dot in English', () => {
    expect(formatMoney(12_345_000_000n, 'tr')).toBe('1.234,50');
    expect(formatMoney(12_345_000_000n, 'en')).toBe('1,234.50');
    expect(formatMoney(125_000_000n, 'tr')).toBe('12,50');
    expect(formatMoney(125_000_000n, 'en')).toBe('12.50');
    expect(formatMoney(0n, 'tr')).toBe('0,00');
    expect(formatMoney(1_234_567n, 'en')).toBe('0.1234567'); // a path payment can deliver 7 decimals
    expect(formatMoney(1_000_000_000_000_000n, 'tr')).toBe('100.000.000,00');
    expect(formatTyped('1234.5', 'tr')).toBe('1.234,5');
    expect(formatTyped('12.', 'en')).toBe('12.');
    expect(formatTyped('', 'tr')).toBe('0');
  });

  it('the keypad builds a canonical dot-decimal amount with at most 2 decimals', () => {
    // The Turkish "," key and the English "." key are the same 'decimal' key: both add a dot.
    expect(press(['1', '2', 'decimal', '5'])).toBe('12.5');
    expect(keypadStroops('12.5')).toBe(125_000_000n);
    expect(press(['1', '2', 'decimal', '5', '0'])).toBe('12.50');
    // A decimal key first starts at "0.".
    expect(press(['decimal', '5'])).toBe('0.5');
    // No leading zeros: a second "0" is rejected, a digit replaces the lone "0".
    expect(press(['0', '0'])).toBe('0');
    expect(press(['0', '7'])).toBe('7');
    expect(keypadStroops(press(['0']))).toBe(0n);
    // A second separator is rejected.
    expect(press(['1', 'decimal', '2', 'decimal'])).toBe('1.2');
    expect(press(['1', 'decimal', 'decimal'])).toBe('1.');
    // A 3rd decimal is rejected.
    expect(press(['1', 'decimal', '2', '3', '4'])).toBe('1.23');
    // A 10th whole digit is rejected; 9 are kept.
    expect(press(['1', '2', '3', '4', '5', '6', '7', '8', '9', '1'])).toBe('123456789');
    // Back and clear.
    expect(press(['1', '2', 'decimal', 'back', 'back'])).toBe('1');
    expect(press(['1', '2', 'clear'])).toBe('');
    // Every result parses as a core amount; "" and a trailing dot count as entered so far.
    expect(keypadStroops('')).toBe(0n);
    expect(keypadStroops('12.')).toBe(120_000_000n);
  });
});
