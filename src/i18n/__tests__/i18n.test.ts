import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import App from '../../App';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectInitialLocale, LOCALE_STORAGE_KEY, messages, persistLocale, translator } from '..';

function browser(search: string, stored: string | null, language: string, storageAvailable = true) {
  const getItem = vi.fn(() => stored);
  const setItem = vi.fn();
  const documentElement = { lang: '' };
  vi.stubGlobal('window', {
    location: { search },
    get localStorage() {
      if (!storageAvailable) throw new Error('Storage unavailable');
      return { getItem, setItem };
    },
    navigator: { language },
    document: { documentElement },
  });
  return { getItem, setItem, documentElement };
}

afterEach(() => vi.unstubAllGlobals());

describe('board locale', () => {
  it.each([['?lang=EN-us', 'en'], ['?lang=ZH-cn', 'zh']])('gives %s priority over storage and browser language', (search, locale) => {
    const { getItem } = browser(search, locale === 'en' ? 'zh' : 'en', 'fr-FR');
    expect(detectInitialLocale()).toBe(locale);
    expect(getItem).not.toHaveBeenCalled();
  });

  it('uses storage for a missing or unsupported URL locale', () => {
    const { getItem } = browser('?lang=fr', 'zh', 'en-US');
    expect(detectInitialLocale()).toBe('zh');
    expect(getItem).toHaveBeenCalledWith(LOCALE_STORAGE_KEY);
  });

  it('falls back to browser language when storage is unavailable or invalid', () => {
    browser('', 'invalid', 'zh-Hant');
    expect(detectInitialLocale()).toBe('zh');
    browser('', null, 'ja-JP', false);
    expect(detectInitialLocale()).toBe('en');
  });

  it('defaults to Chinese outside a browser', () => {
    vi.stubGlobal('window', undefined);
    expect(detectInitialLocale()).toBe('zh');
    expect(() => persistLocale('en')).not.toThrow();
  });

  it('stores the choice and updates the HTML language even without storage', () => {
    const { setItem, documentElement } = browser('', null, 'zh');
    persistLocale('en');
    expect(setItem).toHaveBeenCalledWith(LOCALE_STORAGE_KEY, 'en');
    expect(documentElement.lang).toBe('en');
    const blocked = browser('', null, 'en', false);
    persistLocale('zh');
    expect(blocked.documentElement.lang).toBe('zh-CN');
  });

  it('renders the board and its language switch in the requested language', () => {
    browser('?lang=en', 'zh', 'zh-CN');
    const english = renderToStaticMarkup(createElement(App));
    expect(english).toContain('Switch language (current: English)');
    expect(english).toContain('Load Poster Example');
    expect(english).toContain('Composition canvas');
    expect(english).toContain('Camera &amp; Horizon');
    expect(english).toContain('Sketch &amp; Flow');
    expect(english).not.toContain('加载示例海报');

    browser('?lang=zh', 'en', 'en-US');
    const chinese = renderToStaticMarkup(createElement(App));
    expect(chinese).toContain('切换语言（当前：中文）');
    expect(chinese).toContain('加载示例海报');
    expect(chinese).toContain('构图画布');
    expect(chinese).toContain('摄影与视平线');
    expect(chinese).toContain('草图与动线');
  });

  it('pairs every Chinese and English message and preserves interpolation fields', () => {
    for (const [key, pair] of Object.entries(messages)) {
      expect(Object.keys(pair).sort(), key).toEqual(['en', 'zh']);
      expect(pair.zh.trim(), key).not.toBe('');
      expect(pair.en.trim(), key).not.toBe('');
      const placeholders = (text: string) => text.match(/\{\d+\}/g)?.sort() ?? [];
      expect(placeholders(pair.en), key).toEqual(placeholders(pair.zh));
    }
    expect(translator('en')('cropReference', 'A', 'Ridge')).toBe('Crop Ref A · Ridge');
    expect(translator('zh')('round', 3)).toBe('第 3 轮');
  });

  it('translates the duplicate snapshot toast in both languages', () => {
    expect(messages).toHaveProperty('promptSnapshotDuplicate', {
      zh: '当前提示词已在最新快照中',
      en: 'Current prompt is already the latest snapshot',
    });
  });
});
