export const BUILTIN_LOCALES = ['zh', 'en', 'ko'] as const;
export type BuiltinBoardLocale = typeof BUILTIN_LOCALES[number];
export type BoardLocale = BuiltinBoardLocale | (string & {});
export const MAX_LOCALE_PACK_BYTES = 512 * 1024;
export const MAX_CUSTOM_LOCALE_PACKS = 20;

export interface AtelierLocalePack {
  schemaVersion: '1';
  locale: string;
  htmlLang: string;
  nativeName: string;
  englishName: string;
  fallback?: string;
  ui: Record<string, string>;
  core?: Record<string, string>;
}

export interface LocalePackMeta extends Pick<AtelierLocalePack, 'locale' | 'htmlLang' | 'nativeName' | 'englishName'> {
  builtin: boolean;
  fallback: string;
}

export function normalizeLocaleTag(value?: unknown): string | undefined {
  const tag = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/.test(tag)) return undefined;
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.getCanonicalLocales === 'function') {
      Intl.getCanonicalLocales(tag);
    }
  } catch {
    return undefined;
  }
  return tag;
}

function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === null || proto === Object.prototype;
}

function tokens(value: string) {
  return (value.match(/\{\d+\}/g) ?? []).sort().join(',');
}

export function validateLocalePack(raw: unknown, referenceUi: Record<string, string>, referenceCore: Record<string, string>):
  { valid: true; pack: AtelierLocalePack; warnings: string[] } | { valid: false; error: string } {
  const warnings: string[] = [];
  try {
    if (!plain(raw) || raw.schemaVersion !== '1') throw new Error('Invalid locale pack schemaVersion');
    const locale = normalizeLocaleTag(raw.locale);
    if (!locale) throw new Error('Invalid locale');
    const fallback = raw.fallback === undefined ? 'en' : normalizeLocaleTag(raw.fallback);
    if (!fallback || fallback === locale) throw new Error('Invalid fallback');
    function name(key: string, value: unknown) {
      if (typeof value !== 'string' || !value.trim() || value.length > 64) throw new Error('Invalid ' + key);
      return value.trim();
    }
    function section(id: string, input: unknown, reference: Record<string, string>) {
      if (!plain(input)) throw new Error('Invalid ' + id);
      const result: Record<string, string> = Object.create(null);
      for (const [key, value] of Object.entries(input)) {
        const path = id + '.' + key;
        if (['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Unsafe key ' + path);
        if (typeof value !== 'string' || value.length > 4000) throw new Error('Invalid translation ' + path);
        if (!Object.hasOwn(reference, key)) {
          warnings.push('Unknown key ' + path);
          continue;
        }
        if (!value.trim()) continue;
        if (tokens(value) !== tokens(reference[key])) throw new Error('Placeholder mismatch ' + path);
        result[key] = value;
      }
      for (const key of Object.keys(reference)) {
        if (!Object.hasOwn(result, key)) warnings.push('Missing or blank ' + id + '.' + key);
      }
      return result;
    }
    const htmlLang = name('htmlLang', raw.htmlLang);
    if (!normalizeLocaleTag(htmlLang)) throw new Error('Invalid htmlLang');
    const pack: AtelierLocalePack = {
      schemaVersion: '1', locale, fallback,
      htmlLang,
      nativeName: name('nativeName', raw.nativeName),
      englishName: name('englishName', raw.englishName),
      ui: section('ui', raw.ui, referenceUi),
      core: section('core', raw.core === undefined ? {} : raw.core, referenceCore),
    };
    return { valid: true, pack, warnings };
  } catch (error) {
    return { valid: false, error: String(error) };
  }
}
