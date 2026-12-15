import { translateCore, type CoreMessageKey } from '../i18n/registry';
import type { BoardLocale } from '../i18n/schema';

// 保留预设的 name[locale] 访问方式，并在读取时解析后注册或替换的语言包。
export function localizedCopy(key: CoreMessageKey): Record<BoardLocale, string> {
  const builtin = { zh: translateCore('zh', key), en: translateCore('en', key), ko: translateCore('ko', key) };
  return new Proxy(builtin, {
    get(target, prop) {
      return typeof prop === 'string' && !(prop in target) && prop !== 'toJSON'
        ? translateCore(prop, key) : Reflect.get(target, prop);
    },
  });
}
