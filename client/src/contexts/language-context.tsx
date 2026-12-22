import React, { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  APP_LANGUAGE_STORAGE_KEY,
  getInitialAppLanguage,
  saveAppLanguage,
  type AppLanguage,
} from '@/i18n/language';

export interface LanguageContextValue {
  language: AppLanguage;
  setLanguage: (language: AppLanguage) => void;
}

const LanguageContext = createContext<LanguageContextValue | null>(null);

function isAppLanguage(value: string | null): value is AppLanguage {
  return value === 'en' || value === 'pt';
}

export function LanguageProvider({
  children,
  initialLanguage,
}: {
  children: ReactNode;
  initialLanguage?: AppLanguage;
}): React.JSX.Element {
  const [language, setLanguageState] = useState<AppLanguage>(
    () => initialLanguage ?? getInitialAppLanguage(),
  );

  const setLanguage = useCallback((next: AppLanguage): void => {
    setLanguageState(next);
    saveAppLanguage(next);
  }, []);

  useEffect(() => {
    function handleStorage(event: StorageEvent): void {
      if (event.key !== APP_LANGUAGE_STORAGE_KEY) return;
      if (isAppLanguage(event.newValue)) {
        setLanguageState(event.newValue);
      } else if (event.newValue === null) {
        setLanguageState('en');
      }
    }

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  return (
    <LanguageContext.Provider value={{ language, setLanguage }}>
      {children}
    </LanguageContext.Provider>
  );
}

/**
 * Returns the shared EN/PT UI language state.
 * Falls back cleanly to `getInitialAppLanguage()` / `saveAppLanguage()` when a
 * component is rendered in isolation without a `LanguageProvider` (e.g. unit tests).
 */
export function useLanguage(): LanguageContextValue {
  const context = useContext(LanguageContext);
  if (context) return context;
  return {
    language: getInitialAppLanguage(),
    setLanguage: saveAppLanguage,
  };
}
