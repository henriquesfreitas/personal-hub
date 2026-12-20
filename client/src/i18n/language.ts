export type AppLanguage = 'en' | 'pt';

export const APP_LANGUAGE_STORAGE_KEY = 'finance-manager:language';

const LEGACY_LANGUAGE_STORAGE_KEYS = [
  'finance-manager:bills-language',
  'finance-manager:budgets-language',
  'finance-manager:concursos-language',
  'finance-manager:promotions-language',
  'finance-manager:news-language',
  'finance-manager:streaming-language',
] as const;

function parseLanguage(value: string | null): AppLanguage | null {
  return value === 'en' || value === 'pt' ? value : null;
}

/**
 * Resolves the initial UI language consistently across all bilingual pages.
 * Defaults to English ('en') to match the main Investments & Login screens
 * rather than unexpectedly switching to Portuguese based on browser locale.
 */
export function getInitialAppLanguage(legacyPageKey?: string): AppLanguage {
  if (typeof window === 'undefined') return 'en';

  try {
    if (legacyPageKey) {
      const pageSaved = parseLanguage(window.localStorage.getItem(legacyPageKey));
      if (pageSaved) return pageSaved;
    }

    const shared = parseLanguage(window.localStorage.getItem(APP_LANGUAGE_STORAGE_KEY));
    if (shared) return shared;

    for (const key of LEGACY_LANGUAGE_STORAGE_KEYS) {
      const legacy = parseLanguage(window.localStorage.getItem(key));
      if (legacy) return legacy;
    }
  } catch {
    // Keep the default language in memory when storage is unavailable.
  }

  return 'en';
}

/**
 * Persists the chosen UI language globally across all bilingual pages.
 */
export function saveAppLanguage(language: AppLanguage): void {
  if (typeof window === 'undefined') return;

  try {
    window.localStorage.setItem(APP_LANGUAGE_STORAGE_KEY, language);
    for (const key of LEGACY_LANGUAGE_STORAGE_KEYS) {
      window.localStorage.setItem(key, language);
    }
  } catch {
    // Keep the in-memory selection even when storage is unavailable.
  }
}
