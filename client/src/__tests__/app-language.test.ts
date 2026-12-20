import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getInitialAppLanguage, saveAppLanguage } from '@/i18n/language';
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

  it('syncs language changes across Bills Control, Budgets, Concursos, Promotions, and News', () => {
    saveBillsLanguage('pt');
    expect(getInitialConcursosLanguage()).toBe('pt');
    expect(getInitialPromotionsLanguage()).toBe('pt');
    expect(getInitialAppLanguage('finance-manager:budgets-language')).toBe('pt');
    expect(getInitialAppLanguage('finance-manager:news-language')).toBe('pt');

    saveConcursosLanguage('en');
    expect(getInitialBillsLanguage()).toBe('en');
    expect(getInitialPromotionsLanguage()).toBe('en');
    expect(getInitialAppLanguage('finance-manager:budgets-language')).toBe('en');
    expect(getInitialAppLanguage('finance-manager:news-language')).toBe('en');
  });

  it('inherits a previously saved legacy language key from another page', () => {
    window.localStorage.setItem('finance-manager:bills-language', 'en');
    expect(getInitialConcursosLanguage()).toBe('en');

    window.localStorage.clear();
    saveAppLanguage('pt');
    expect(getInitialConcursosLanguage()).toBe('pt');
  });
});
