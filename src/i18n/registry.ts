import en from './locales/en.json';
import zh from './locales/zh.json';
import ko from './locales/ko.json';
import {
  BUILTIN_LOCALES, MAX_CUSTOM_LOCALE_PACKS, normalizeLocaleTag, validateLocalePack,
  type AtelierLocalePack, type BoardLocale, type BuiltinBoardLocale, type LocalePackMeta,
} from './schema';

export type UiMessageKey = keyof typeof en.ui;
export type CoreMessageKey = keyof typeof en.core;

const builtins = { zh, en, ko };
const packs = new Map<string, AtelierLocalePack>();
for (const tag of BUILTIN_LOCALES) {
  packs.set(tag, { ...builtins[tag], schemaVersion: '1' });
}

const listeners = new Set<() => void>();
export function subscribeLocaleRegistry(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function notify() {
  for (const listener of listeners) listener();
}

export function listLocalePacks(): LocalePackMeta[] {
  return [...packs.values()].map(({ locale, htmlLang, nativeName, englishName, fallback }) => ({
    locale, htmlLang, nativeName, englishName, builtin: Object.hasOwn(builtins, locale), fallback: fallback ?? 'en',
  }));
}

export function getLocalePack(locale: string) {
  return packs.get(normalizeLocaleTag(locale) ?? '');
}

export function hasLocalePack(locale: string) {
  return Boolean(getLocalePack(locale));
}

export function resolveRegisteredLocale(value?: unknown): BoardLocale | undefined {
  const tag = normalizeLocaleTag(value);
  if (!tag) return;
  return packs.get(tag)?.locale ?? packs.get(tag.split('-')[0])?.locale;
}

export function registerLocalePack(raw: unknown) {
  const result = validateLocalePack(raw, en.ui, en.core);
  if (!result.valid) throw new Error(result.error);
  const { pack, warnings } = result;
  if (Object.hasOwn(builtins, pack.locale)) throw new Error('Cannot replace built-in locale ' + pack.locale);
  if (!packs.has(pack.locale) && packs.size >= MAX_CUSTOM_LOCALE_PACKS + BUILTIN_LOCALES.length) {
    throw new Error('Custom locale limit exceeded');
  }
  packs.set(pack.locale, pack);
  notify();
  return { pack, warnings };
}

export function unregisterLocalePack(locale: string): boolean {
  const tag = normalizeLocaleTag(locale);
  if (!tag || Object.hasOwn(builtins, tag) || !packs.delete(tag)) return false;
  notify();
  return true;
}

export function clearCustomLocalePacks() {
  if (packs.size === BUILTIN_LOCALES.length) return;
  for (const tag of packs.keys()) if (!Object.hasOwn(builtins, tag)) packs.delete(tag);
  notify();
}

export function formatTemplate(template: string, values: (string | number)[]) {
  return template.replace(/\{(\d+)\}/g, (placeholder, index) => String(values[Number(index)] ?? placeholder));
}

function translate(locale: BoardLocale, section: 'ui' | 'core', key: string, values: (string | number)[]) {
  const pack = packs.get(resolveRegisteredLocale(locale) ?? 'en')!;
  const fallback = packs.get(resolveRegisteredLocale(pack.fallback) ?? 'en')!;
  const template = pack[section]?.[key] ?? fallback[section]?.[key] ?? packs.get('en')![section]?.[key] ?? key;
  return formatTemplate(template, values);
}

export function translateUi(locale: BoardLocale, key: UiMessageKey, ...values: (string | number)[]) {
  return translate(locale, 'ui', key, values);
}

export function translateCore(locale: BoardLocale, key: CoreMessageKey, ...values: (string | number)[]) {
  return translate(locale, 'core', key, values);
}

export function exportLocalePackTemplate(baseLocale: BuiltinBoardLocale = 'en'): AtelierLocalePack {
  const pack = packs.get(baseLocale)!;
  return { ...pack, ui: { ...pack.ui }, core: { ...pack.core } };
}
