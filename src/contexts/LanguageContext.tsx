import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  LanguageCode,
  LanguageOption,
  SUPPORTED_LANGUAGES,
  translateText,
} from '../i18n/translations';

export type { LanguageCode, LanguageOption };
export { SUPPORTED_LANGUAGES };

const STORAGE_CODE_KEY = '@aepttas_language_code';
const STORAGE_NAME_KEY = '@aepttas_selected_language';

interface LanguageContextType {
  languageCode: LanguageCode;
  languageName: string;
  setLanguage: (codeOrName: LanguageCode | string) => Promise<void>;
  t: (key: string, params?: Record<string, string | number>) => string;
}

const DEFAULT_LANGUAGE = SUPPORTED_LANGUAGES[0];

const LanguageContext = createContext<LanguageContextType>({
  languageCode: DEFAULT_LANGUAGE.code,
  languageName: DEFAULT_LANGUAGE.name,
  setLanguage: async () => {},
  t: (key: string, params?: Record<string, string | number>) =>
    translateText('en', key, params),
});

function resolveLanguageOption(codeOrName: string): LanguageOption {
  const normalized = codeOrName.trim();
  const byCode = SUPPORTED_LANGUAGES.find(
    lang => lang.code.toLowerCase() === normalized.toLowerCase(),
  );
  if (byCode) return byCode;

  const byName = SUPPORTED_LANGUAGES.find(
    lang => lang.name.toLowerCase() === normalized.toLowerCase(),
  );
  if (byName) return byName;

  return DEFAULT_LANGUAGE;
}

export const LanguageProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [languageCode, setLanguageCode] = useState<LanguageCode>('en');

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const [savedCode, savedName] = await Promise.all([
          AsyncStorage.getItem(STORAGE_CODE_KEY),
          AsyncStorage.getItem(STORAGE_NAME_KEY),
        ]);
        if (!mounted) return;
        const candidate = savedCode || savedName;
        if (candidate) {
          const resolved = resolveLanguageOption(candidate);
          setLanguageCode(resolved.code);
        }
      } catch (e) {
        console.warn('Failed to load language preference', e);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const setLanguage = useCallback(async (codeOrName: LanguageCode | string) => {
    const resolved = resolveLanguageOption(codeOrName);
    setLanguageCode(resolved.code);
    try {
      await Promise.all([
        AsyncStorage.setItem(STORAGE_CODE_KEY, resolved.code),
        AsyncStorage.setItem(STORAGE_NAME_KEY, resolved.name),
      ]);
    } catch (e) {
      console.warn('Failed to persist language preference', e);
    }
  }, []);

  const t = useCallback(
    (key: string, params?: Record<string, string | number>) =>
      translateText(languageCode, key, params),
    [languageCode],
  );

  const languageName =
    SUPPORTED_LANGUAGES.find(lang => lang.code === languageCode)?.name ||
    DEFAULT_LANGUAGE.name;

  return (
    <LanguageContext.Provider
      value={{
        languageCode,
        languageName,
        setLanguage,
        t,
      }}
    >
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => useContext(LanguageContext);
