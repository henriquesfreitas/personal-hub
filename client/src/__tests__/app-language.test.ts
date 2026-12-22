import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  APP_LANGUAGE_STORAGE_KEY,
  getInitialAppLanguage,
  saveAppLanguage,
} from '@/i18n/language';
import { getInitialBillsLanguage, saveBillsLanguage } from '@/i18n/bills';
import { getInitialConcursosLanguage, saveConcursosLanguage } from '@/i18n/concursos';
import { getInitialPromotionsLanguage } from '@/i18n/promotions';

describe('shared app language preference', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it('defaults to English even when browser language is pt-BR', () => {
    const langSpy = vi.spyOn(window.navigator, 'language', 'get').mockReturnValue('pt-BR');
    const langsSpy = vi.spyOn(window.navigator, 'languages', 'get').mockReturnValue(['pt-BR', 'pt']);
    try {
      expect(getInitialConcursosLanguage()).toBe('en');
      expect(getInitialBillsLanguage()).toBe('en');
      expect(getInitialPromotionsLanguage()).toBe('en');
      expect(getInitialAppLanguage('finance-manager:budgets-language')).toBe('en');
    } finally {
      langSpy.mockRestore();
      langsSpy.mockRestore();
    }
  });

  it('writes only the single canonical storage key and shares it across modules', () => {
    saveBillsLanguage('pt');
    expect(window.localStorage.getItem(APP_LANGUAGE_STORAGE_KEY)).toBe('pt');
    expect(window.localStorage.length).toBe(1);
    expect(getInitialConcursosLanguage()).toBe('pt');
    expect(getInitialPromotionsLanguage()).toBe('pt');
    expect(getInitialAppLanguage('finance-manager:budgets-language')).toBe('pt');
    expect(getInitialAppLanguage('finance-manager:news-language')).toBe('pt');

    saveConcursosLanguage('en');
    expect(window.localStorage.getItem(APP_LANGUAGE_STORAGE_KEY)).toBe('en');
    expect(window.localStorage.length).toBe(1);
    expect(getInitialBillsLanguage()).toBe('en');
    expect(getInitialPromotionsLanguage()).toBe('en');
    expect(getInitialAppLanguage('finance-manager:budgets-language')).toBe('en');
    expect(getInitialAppLanguage('finance-manager:news-language')).toBe('en');
  });

  it('inherits a legacy key when the canonical key is missing, and prefers canonical once set', () => {
    window.localStorage.setItem('finance-manager:bills-language', 'pt');
    expect(getInitialConcursosLanguage()).toBe('pt');

    saveAppLanguage('en');
    expect(getInitialAppLanguage('finance-manager:bills-language')).toBe('en');
    expect(getInitialConcursosLanguage()).toBe('en');
  });
});
