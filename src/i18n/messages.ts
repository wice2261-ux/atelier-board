import en from './locales/en.json';
import zh from './locales/zh.json';
import ko from './locales/ko.json';
import type { BuiltinBoardLocale } from './schema';

export type UiMessageKey = keyof typeof en.ui;
export const messages = Object.fromEntries(
  (Object.keys(en.ui) as UiMessageKey[]).map(key => [key, { zh: zh.ui[key], en: en.ui[key], ko: ko.ui[key] }]),
) as Record<UiMessageKey, Record<BuiltinBoardLocale, string>>;
