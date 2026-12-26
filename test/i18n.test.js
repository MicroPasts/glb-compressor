import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_LOCALES,
  TRANSLATIONS,
  getLocaleDir,
  resolveLocale,
  t,
} from '../src/i18n.js';

describe('i18n localization & ISO switcher support', () => {
  it('includes English, Spanish, French, German, Italian, Japanese, and Arabic', () => {
    const codes = SUPPORTED_LOCALES.map((l) => l.code);
    expect(codes).toEqual(['en', 'es', 'fr', 'de', 'it', 'ja', 'ar']);
  });

  it('maintains 100% translation key parity across all supported locales', () => {
    const enKeys = Object.keys(TRANSLATIONS.en).sort();
    for (const loc of SUPPORTED_LOCALES) {
      const keys = Object.keys(TRANSLATIONS[loc.code]).sort();
      expect(keys).toEqual(enKeys);
    }
  });

  it('resolves BCP-47 tags and falls back to English for unknown codes', () => {
    expect(resolveLocale('ja-JP')).toBe('ja');
    expect(resolveLocale('ar-EG')).toBe('ar');
    expect(resolveLocale('ES')).toBe('es');
    expect(resolveLocale('zz-ZZ')).toBe('en');
  });

  it('returns RTL for Arabic and LTR for other locales', () => {
    expect(getLocaleDir('ar')).toBe('rtl');
    expect(getLocaleDir('ar-SA')).toBe('rtl');
    expect(getLocaleDir('ja')).toBe('ltr');
    expect(getLocaleDir('en')).toBe('ltr');
  });

  it('interpolates variables in Japanese, Arabic, and English strings', () => {
    expect(t('ja', 'underMb', { n: 5 })).toBe('5 MB 以下');
    expect(t('ar', 'underMb', { n: 5 })).toBe('أقل من 5 م.ب');
    expect(t('en', 'batchQueueTitle', { done: 2, total: 4 })).toBe('Batch Queue (2/4)');
  });
});
