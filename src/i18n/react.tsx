import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  detectInitialLocale, persistLocale, translator, listLocalePacks, subscribeLocaleRegistry,
  importCustomLocalePackJson, removeCustomLocalePack, type BoardLocale,
} from './index';

const actions = { importLocalePack: importCustomLocalePackJson, removeLocalePack: removeCustomLocalePack };
const LocaleContext = createContext({
  locale: 'zh' as BoardLocale,
  setLocale: (_locale: BoardLocale) => {},
  t: translator('zh'),
  availableLocales: listLocalePacks(),
  ...actions,
});

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocale] = useState(detectInitialLocale);
  const [availableLocales, setAvailableLocales] = useState(listLocalePacks);
  useEffect(() => {
    function refresh() {
      const locales = listLocalePacks();
      setAvailableLocales(locales);
      setLocale(active => locales.some(pack => pack.locale === active) ? active : 'en');
    }
    const unsubscribe = subscribeLocaleRegistry(refresh);
    refresh();
    return unsubscribe;
  }, []);
  useEffect(() => {
    persistLocale(locale);
    document.title = translator(locale)('boardTitle');
  }, [locale, availableLocales]);
  const context = useMemo(() => ({
    locale, setLocale, t: translator(locale), availableLocales, ...actions,
  }), [locale, availableLocales]);
  return <LocaleContext.Provider value={context}>{children}</LocaleContext.Provider>;
}

export function useLocale() {
  return useContext(LocaleContext);
}
