import { MAX_LOCALE_PACK_BYTES, MAX_CUSTOM_LOCALE_PACKS, type BoardLocale } from './schema';
import {
  getLocalePack, listLocalePacks, registerLocalePack, resolveRegisteredLocale,
  translateUi, unregisterLocalePack, type UiMessageKey,
} from './registry';

export * from './registry';
export * from './schema';
export { messages } from './messages';
export const LOCALE_STORAGE_KEY = 'atelier-board.locale';
export const CUSTOM_LOCALES_STORAGE_KEY = 'atelier-board.custom-locales';

export function loadStoredCustomLocalePacks() {
  if (typeof window === 'undefined') return;
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(CUSTOM_LOCALES_STORAGE_KEY) ?? '[]');
    if (!Array.isArray(saved)) return;
    for (const raw of saved.slice(0, MAX_CUSTOM_LOCALE_PACKS)) {
      try {
        if (!getLocalePack(raw?.locale) && new TextEncoder().encode(JSON.stringify(raw)).length <= MAX_LOCALE_PACK_BYTES) {
          registerLocalePack(raw);
        }
      } catch {
        // 单个损坏的语言包不影响其他语言。
      }
    }
  } catch {
    // 嵌入环境可能禁用存储。
  }
}

let lastCustomPacksPersisted = true;

function saveCustomPacks(): boolean {
  if (typeof window === 'undefined') {
    lastCustomPacksPersisted = true;
    return true;
  }
  const custom = listLocalePacks().filter(meta => !meta.builtin).map(meta => getLocalePack(meta.locale));
  try {
    window.localStorage.setItem(CUSTOM_LOCALES_STORAGE_KEY, JSON.stringify(custom));
    lastCustomPacksPersisted = true;
    return true;
  } catch {
    // 配额不足或存储不可用时仍可在当前会话使用，但通知调用方未能持久化。
    lastCustomPacksPersisted = false;
    return false;
  }
}

export function didLastCustomPackSavePersist(): boolean {
  return lastCustomPacksPersisted;
}

export function importCustomLocalePackJson(jsonText: string) {
  if (new TextEncoder().encode(jsonText).length > MAX_LOCALE_PACK_BYTES) throw new Error('Locale pack exceeds 512 KiB');
  const result = registerLocalePack(JSON.parse(jsonText));
  const persisted = saveCustomPacks();
  return { ...result, persisted };
}

export function removeCustomLocalePack(locale: string) {
  const removed = unregisterLocalePack(locale);
  if (removed) saveCustomPacks();
  return removed;
}

export function detectInitialLocale(): BoardLocale {
  if (typeof window === 'undefined') return 'zh';
  loadStoredCustomLocalePacks();
  const requested = resolveRegisteredLocale(new URLSearchParams(window.location.search).get('lang'));
  if (requested) return requested;
  try {
    const stored = resolveRegisteredLocale(window.localStorage.getItem(LOCALE_STORAGE_KEY));
    if (stored) return stored;
  } catch {
    // 存储不可用时使用浏览器语言。
  }
  return resolveRegisteredLocale(window.navigator.language) ?? 'en';
}

export function persistLocale(locale: BoardLocale) {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
  } catch {
    // 即使禁用存储也更新页面语言。
  }
  window.document.documentElement.lang = getLocalePack(locale)?.htmlLang ?? locale;
}

export function translator(locale: BoardLocale) {
  return (key: UiMessageKey, ...values: (string | number)[]) => translateUi(locale, key, ...values);
}
