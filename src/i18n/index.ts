import type { BoardLocale } from '../core/schema';
import { messages } from './messages';

export { messages };
export const LOCALE_STORAGE_KEY = 'atelier-board.locale';

function normalizeLocale(value?: string | null): BoardLocale | undefined {
  const language = value?.toLowerCase().split('-')[0];
  return language === 'en' || language === 'zh' ? language : undefined;
}

export function detectInitialLocale(): BoardLocale {
  if (typeof window === 'undefined') return 'zh';
  const requested = normalizeLocale(new URLSearchParams(window.location.search).get('lang'));
  if (requested) return requested;
  try {
    const stored = normalizeLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // Storage may be unavailable in an embedded board.
  }
  return window.navigator.language?.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export function persistLocale(locale: BoardLocale) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // The board can still switch languages with storage disabled.
  }
  window.document.documentElement.lang = locale === 'en' ? 'en' : 'zh-CN';
}

export function translator(locale: BoardLocale) {
  return <Key extends keyof typeof messages>(key: Key, ...values: (string | number)[]): string =>
    messages[key][locale].replace(/\{(\d+)\}/g, (placeholder, index) => String(values[Number(index)] ?? placeholder));
}
