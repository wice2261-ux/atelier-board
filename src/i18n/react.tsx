import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { BoardLocale } from '../core/schema';
import { detectInitialLocale, persistLocale, translator } from './index';

const LocaleContext = createContext({
  locale: 'zh' as BoardLocale,
  setLocale: (_locale: BoardLocale) => {},
  t: translator('zh'),
});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(detectInitialLocale);
  useEffect(() => {
    persistLocale(locale);
    document.title = translator(locale)("boardTitle");
  }, [locale]);
  const context = useMemo(() => ({ locale, setLocale, t: translator(locale) }), [locale]);
  return <LocaleContext.Provider value={context}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  return useContext(LocaleContext);
}
