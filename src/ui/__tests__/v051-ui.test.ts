import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from '../../App';
import { createInitialDocument } from '../../core/schema';
import { clearCustomLocalePacks, registerLocalePack } from '../../i18n';
import { LocaleProvider } from '../../i18n/react';
import { Inspector } from '../Inspector';
import { LocalePackModal } from '../LocalePackModal';
import { countGlobalAdvancedSettings } from '../ui-mode';

function stubBrowser(search: string, language = 'en-US') {
  vi.stubGlobal('window', {
    location: { search, protocol: 'file:', href: 'file:///index.html', origin: 'null' },
    parent: undefined,
    localStorage: { getItem: () => null, setItem: () => {} },
    navigator: { language },
    document: { documentElement: { lang: '' }, title: '' },
    addEventListener: () => {},
    removeEventListener: () => {},
  });
}

afterEach(() => {
  clearCustomLocalePacks();
  vi.unstubAllGlobals();
});

describe('v0.5.1 多语种切换、韩文界面与自定义提示词语言 UI', () => {
  it('顶栏渲染包含中文、English、한국어 及语言包管理的下拉框，并以韩文渲染整板', () => {
    stubBrowser('?lang=ko', 'ko-KR');
    const markup = renderToStaticMarkup(createElement(App));
    expect(markup).toContain('class="lang-select"');
    expect(markup).toContain('>中文</option>');
    expect(markup).toContain('>English</option>');
    expect(markup).toContain('>한국어</option>');
    expect(markup).toContain('+ 언어 팩 관리…</option>');
    expect(markup).toContain('포스터 예제 열기');
    expect(markup).toContain('구도 캔버스');
    expect(markup).toContain('카메라 및 수평선');
  });

  it('语言包管理弹窗展示内置与自定义语言包，仅对自定义包显示移除按钮', () => {
    stubBrowser('?lang=en');
    registerLocalePack({
      schemaVersion: '1',
      locale: 'ja',
      htmlLang: 'ja',
      nativeName: '日本語',
      englishName: 'Japanese',
      ui: { boardTitle: 'Atelier Board JA' },
    });
    const markup = renderToStaticMarkup(createElement(LocaleProvider, null,
      createElement(LocalePackModal, { onClose() {}, onDownloadTemplate() {}, notify() {} })));
    expect(markup).toContain('Language Packs');
    expect(markup).toContain('한국어');
    expect(markup).toContain('日本語');
    expect(markup).toContain('Built-in');
    expect(markup).toContain('Custom');
    expect(markup.match(/>Remove</g)).toHaveLength(1);
    expect(markup).toContain('Import Locale Pack (.json)');
    expect(markup).toContain('Export English Template (.json)');
  });

  it('提示词语言默认英文，选中自定义时显示输入框，并正确统计高级设置数量', () => {
    stubBrowser('?lang=en');
    const doc = createInitialDocument(undefined, 'en');
    expect(countGlobalAdvancedSettings(doc)).toBe(0);
    expect(countGlobalAdvancedSettings({ ...doc, promptProfile: { targetModel: 'auto', promptLanguage: 'en' } })).toBe(0);
    expect(countGlobalAdvancedSettings({ ...doc, promptProfile: { targetModel: 'auto', promptLanguage: 'custom', customPromptLanguage: 'Korean' } })).toBe(1);

    const noop = () => {};
    const baseInspector = {
      uiMode: 'pro' as const,
      documentVersion: 0,
      update: noop,
      updateLayer: noop,
      updateItem: noop,
      updateVector: noop,
      updateSketch: noop,
      deleteSketch: noop,
      pinRestoreTarget: noop,
      notify: noop,
      copyPrompt: noop,
      openHistory: noop,
      recropReference: noop,
      canRevertPromptLayout: false,
      regeneratingPrompt: false,
      onRegeneratePrompt: noop,
      onRevertPromptLayout: noop,
      onDismissStalePrompt: noop,
      overlayActive: false,
      onToggleOverlay: noop,
      onAcceptSuggestion: noop,
      onDismissSuggestion: noop,
    };

    const defaultMarkup = renderToStaticMarkup(createElement(LocaleProvider, null,
      createElement(Inspector, { ...baseInspector, doc })));
    expect(defaultMarkup).toContain('<option value="en" selected="">English</option>');
    expect(defaultMarkup).not.toContain('Custom Prompt Language');

    const customDoc = {
      ...doc,
      promptProfile: { targetModel: 'auto' as const, promptLanguage: 'custom' as const, customPromptLanguage: '한국어' },
    };
    const customMarkup = renderToStaticMarkup(createElement(LocaleProvider, null,
      createElement(Inspector, { ...baseInspector, doc: customDoc })));
    expect(customMarkup).toContain('Custom Prompt Language');
    expect(customMarkup).toContain('value="한국어"');
  });
});
