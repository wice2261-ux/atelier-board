import {
  clearCustomLocalePacks, exportLocalePackTemplate, getLocalePack, importCustomLocalePackJson,
  MAX_LOCALE_PACK_BYTES, registerLocalePack, removeCustomLocalePack, subscribeLocaleRegistry, translateCore,
} from '..';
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
    expect(getItem).not.toHaveBeenCalledWith(LOCALE_STORAGE_KEY);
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
      expect(Object.keys(pair).sort(), key).toEqual(['en', 'ko', 'zh']);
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
      ko: '현재 프롬프트가 최신 스냅샷과 같습니다', zh: '当前提示词已在最新快照中',
      en: 'Current prompt is already the latest snapshot',
    });
  });
});

describe('语言包注册与回退', () => {
  afterEach(clearCustomLocalePacks);
  const pack = { schemaVersion: '1', locale: 'ja', htmlLang: 'ja', nativeName: '日本語', englishName: 'Japanese', ui: { boardTitle: 'アトリエ' } };

  it('恢复存储时跳过损坏条目，优先使用完整标签并按指定语言回退', () => {
    browser('?lang=ja-JP', JSON.stringify([null, pack, { ...pack, locale: 'ja-jp', fallback: 'ko', ui: {} }]), 'en');
    expect(detectInitialLocale()).toBe('ja-jp');
    expect(translator('ja-jp')('boardTitle')).toBe(translator('ko')('boardTitle'));
    expect(translateCore('ja-jp', 'brief.draftHeading')).toBe(translateCore('ko', 'brief.draftHeading'));
    expect(detectInitialLocale()).toBe('ja-jp');
  });

  it('自定义包替换后已创建的翻译函数读取新内容', () => {
    const t = translator('ja');
    registerLocalePack(pack);
    expect(t('boardTitle')).toBe('アトリエ');
    registerLocalePack({ ...pack, ui: { boardTitle: 'ボード' } });
    expect(t('boardTitle')).toBe('ボード');
  });

  it('三个内置包的所有键、占位符和非空值一致', () => {
    const reference = exportLocalePackTemplate();
    for (const locale of ['zh', 'ko', 'en'] as const) {
      const candidate = exportLocalePackTemplate(locale);
      for (const section of ['ui', 'core'] as const) {
        const entries = candidate[section]!;
        expect(Object.keys(entries).sort()).toEqual(Object.keys(reference[section]!).sort());
        for (const [key, value] of Object.entries(entries)) {
          expect(value.trim(), key).toBeTruthy();
          const tokens = (text: string) => text.match(/\{\d+\}/g)?.sort() ?? [];
          expect(tokens(value), key).toEqual(tokens(reference[section]![key]));
        }
      }
    }
  });

  it.each(['?lang=ko', '?lang=ko-KR', ''])('韩语网址与浏览器检测 %s', search => {
    const { documentElement } = browser(search, search ? 'en' : null, 'ko-KR');
    expect(detectInitialLocale()).toBe('ko');
    persistLocale('ko');
    expect(documentElement.lang).toBe('ko');
  });

  it('导入部分翻译、逐项回退并在删除时通知订阅者', () => {
    browser('', null, 'ja-JP');
    const listener = vi.fn();
    const stop = subscribeLocaleRegistry(listener);
    const result = importCustomLocalePackJson(JSON.stringify({ ...pack, ui: { ...pack.ui, round: ' ', unknown: 'x' } }));
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(detectInitialLocale()).toBe('ja');
    expect(translator('ja')('boardTitle')).toBe('アトリエ');
    expect(translator('ja')('round', 2)).toBe(translator('en')('round', 2));
    expect(translateCore('ja', 'shotSize.auto')).toBe(translateCore('en', 'shotSize.auto'));
    expect(removeCustomLocalePack('ja')).toBe(true);
    expect(getLocalePack('ja')).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
  });

  it('拒绝不匹配的占位符（含重复次数）、非法 BCP-47 标签、原型污染、内置覆盖和超大输入，并在存储不可用时报告未持久化', () => {
    expect(() => registerLocalePack({ ...pack, ui: { round: '{1}' } })).toThrow(/round/);
    expect(() => registerLocalePack({ ...pack, ui: { round: '{0} / {0}' } })).toThrow(/round/);
    expect(() => registerLocalePack({ ...pack, locale: 'fr-12' })).toThrow(/Invalid locale/);
    expect(() => registerLocalePack({ ...pack, htmlLang: 'fr-12' })).toThrow(/Invalid htmlLang/);
    for (const key of ['constructor', 'prototype', '__proto__']) {
      expect(() => registerLocalePack({ ...pack, core: { [key]: 'x' } })).toThrow(/Unsafe/);
    }
    expect(() => registerLocalePack({ ...pack, locale: 'ko' })).toThrow(/built-in/);
    expect(() => importCustomLocalePackJson('字'.repeat(MAX_LOCALE_PACK_BYTES / 2))).toThrow(/512/);
    browser('', null, 'en-US', false);
    expect(importCustomLocalePackJson(JSON.stringify(pack)).persisted).toBe(false);
  });
});
