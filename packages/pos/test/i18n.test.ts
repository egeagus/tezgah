import { ORDER_STATES } from '@tezgah/core';
import { describe, expect, it } from 'vitest';
import { en, getLang, setLang, t, tr } from '../src/i18n.js';

describe('i18n', () => {
  it('every key has non-empty Turkish and English text', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(tr).sort());
    for (const [key, text] of Object.entries(tr)) expect(text.trim(), `tr ${key}`).not.toBe('');
    for (const [key, text] of Object.entries(en)) expect(text.trim(), `en ${key}`).not.toBe('');
  });

  it('all six state labels exist in both languages', () => {
    expect(ORDER_STATES).toHaveLength(6);
    for (const state of ORDER_STATES) {
      expect(tr[`state.${state}`], state).toBeTruthy();
      expect(en[`state.${state}`], state).toBeTruthy();
    }
    setLang('en');
    expect(t('state.WRONG_ASSET')).toBe('WRONG ASSET');
    setLang('tr');
    expect(getLang()).toBe('tr');
    expect(t('state.WRONG_ASSET')).toBe('YANLIŞ VARLIK');
  });

  it('Turkish capitals use dotted İ and no lowercase-only letters', () => {
    expect(tr['state.WAITING']).toBe('BEKLENİYOR');
    expect(tr['state.UNDERPAID']).toBe('EKSİK ÖDEME');
    expect(tr['state.EXPIRED']).toBe('SÜRESİ DOLDU');
    for (const state of ORDER_STATES) {
      const label = tr[`state.${state}`];
      // Already in final Turkish upper case: no ı, i or other lowercase letter, and no dotless I
      // where Turkish upper-casing would put İ.
      expect(label, state).toBe(label.toLocaleUpperCase('tr-TR'));
      expect(label, state).not.toMatch(/\p{Ll}/u);
    }
  });
});
