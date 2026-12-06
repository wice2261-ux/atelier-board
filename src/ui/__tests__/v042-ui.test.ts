import { Children, createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import App, { historyReducer } from '../../App';
import { buildLayoutSnapshotPreview, createInitialDocument, extractLayoutSnapshot, type AtelierBoardDocument, type BoardVector, type CritiqueItem, type DraftElement } from '../../core/schema';
import { Inspector, StalePromptBanner } from '../Inspector';
import { clearStalePrompt, findPromptRevertLayout, revertPromptLayout } from '../prompt-baseline';
import { countGlobalAdvancedSettings, countItemAdvancedSettings, countLayerAdvancedSettings, countVectorAdvancedSettings, loadUiMode, saveUiMode, UI_MODE_STORAGE_KEY } from '../ui-mode';

vi.mock('../../i18n/react', async importOriginal => {
  const { translator } = await import('../../i18n');
  return { ...await importOriginal<typeof import('../../i18n/react')>(), useLocale: () => ({
    locale: 'en', setLocale() {}, t: translator('en'),
  }) };
});

afterEach(() => vi.unstubAllGlobals());

const layer: DraftElement = {
  id: 'subject', kind: 'subject', label: 'Subject', caption: '', bbox: [10, 20, 80, 90], zIndex: 1, locked: false,
};
const item: CritiqueItem = {
  id: 'move', op: 'move', label: 'Move', comment: '', actualBbox: layer.bbox, targetBbox: [30, 40, 100, 110], status: 'open',
};
const vector: BoardVector = { id: 'light', kind: 'light', from: [0, 0], to: [100, 100], label: '', comment: '' };
const inspectorProps = {
  update() {}, updateLayer() {}, updateItem() {}, updateVector() {}, updateSketch() {}, deleteSketch() {},
  pinRestoreTarget() {}, recropReference() {}, notify() {}, copyPrompt() {}, openHistory() {},
};

function stubStorage() {
  const stored = new Map<string, string>();
  vi.stubGlobal('window', {
    location: { search: '?lang=en' },
    localStorage: {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    },
  });
  return stored;
}

it('首次打开默认简洁，保存专业视图，存储不可用或值无效时回到默认', () => {
  const stored = stubStorage();
  expect(loadUiMode()).toBe('simple');
  saveUiMode('pro');
  expect(stored.get(UI_MODE_STORAGE_KEY)).toBe('pro');
  expect(loadUiMode()).toBe('pro');
  saveUiMode('simple');
  expect(loadUiMode()).toBe('simple');
  stored.set(UI_MODE_STORAGE_KEY, 'unknown');
  expect(loadUiMode()).toBe('simple');
  vi.stubGlobal('window', { get localStorage() { throw new Error('Storage blocked'); } });
  expect(loadUiMode()).toBe('simple');
  expect(() => saveUiMode('pro')).not.toThrow();
});

it('只统计已设置并适用的图层、差异条目和箭头高级参数', () => {
  expect(countLayerAdvancedSettings({ ...layer, rotation: 0, strength: 1 }, 'regional-area')).toBe(0);
  expect(countLayerAdvancedSettings({ ...layer, rotation: -15, facingYaw: 0, strength: 1.4 }, 'regional-area')).toBe(3);
  expect(countLayerAdvancedSettings({ ...layer, strength: 1.4 }, 'spatial-discussion')).toBe(0);
  expect(countItemAdvancedSettings({ ...item, actualRotation: 0 })).toBe(0);
  expect(countItemAdvancedSettings({ ...item, actualRotation: -15, targetRotation: 10, targetFacingYaw: 0 })).toBe(3);
  expect(countVectorAdvancedSettings({ ...vector, depthHint: 'neutral', lightTemp: 'auto', lightQuality: 'auto' })).toBe(0);
  const anchor = { elementId: layer.id, relX: 0.5, relY: 0.5 };
  expect(countVectorAdvancedSettings({
    ...vector, depthHint: 'toward-camera', fromAnchor: anchor, toAnchor: anchor, lightTemp: 'warm', lightQuality: 'soft', lightColor: '#FFFFFF',
  })).toBe(6);
});

it('全局徽标统计启用的相机和视平线、活跃色板、模型、语言与输出意图', () => {
  const doc = createInitialDocument();
  expect(countGlobalAdvancedSettings(doc)).toBe(0);
  expect(countGlobalAdvancedSettings({ ...doc, camera: { shotSize: 'auto', horizon: { enabled: false, y: 0.5 } }, palette: { swatches: [], key: 'auto' } })).toBe(0);
  expect(countGlobalAdvancedSettings({
    ...doc, camera: { shotSize: 'wide', horizon: { enabled: true, y: 0.4 } }, palette: { swatches: [], key: 'low-key' },
    promptProfile: { targetModel: 'custom', customModel: 'Example', promptLanguage: 'en' }, outputIntent: 'regional-area',
  })).toBe(6);
});

it('过期提示条位于展开的基准卡片顶部，三个按钮各自调用对应动作', () => {
  const doc = createInitialDocument();
  doc.critique.sourceContext = { source: 'manual', positivePrompt: '', basedOnOlderLayout: true };
  const props = {
    canRevertPromptLayout: true, onRegeneratePrompt: vi.fn(), onRevertPromptLayout: vi.fn(), onDismissStalePrompt: vi.fn(),
  };
  const markup = renderToStaticMarkup(createElement(Inspector, { ...inspectorProps, ...props, doc }));
  expect(markup).toMatch(/<details[^>]+open=""><summary>Prompt Baseline/);
  expect(markup).toMatch(/pt-3"><[^>]+class="stale-prompt-banner" role="status"/);
  expect(markup).toContain('Based on an older layout');
  expect(markup).toContain('You updated the canvas while this prompt was being written.');

  function buttons(canRevertPromptLayout: boolean) {
    const banner = StalePromptBanner({
      ...props, canRevertPromptLayout, currentLayout: buildLayoutSnapshotPreview(doc), overlayActive: false, onToggleOverlay() {},
    });
    const actions = Children.toArray(banner.props.children).at(-1) as ReactElement<{ children: ReactElement<{
      children: string; disabled?: boolean; onClick: () => void;
    }>[] }>;
    return actions.props.children;
  }
  expect(buttons(false).find(button => button.props.children === 'Revert move')?.props.disabled).toBe(true);
  const actions = [
    ['Regenerate', props.onRegeneratePrompt], ['Revert move', props.onRevertPromptLayout], ['Dismiss', props.onDismissStalePrompt],
  ] as const;
  for (const [label, callback] of actions) {
    const button = buttons(true).find(entry => entry.props.children === label);
    expect(button).toBeDefined();
    expect(button!.props.disabled).toBeFalsy();
    button!.props.onClick();
    expect(callback).toHaveBeenCalledOnce();
  }
  doc.critique.sourceContext.basedOnOlderLayout = undefined;
  expect(renderToStaticMarkup(createElement(Inspector, { ...inspectorProps, doc }))).not.toContain('stale-prompt-banner');
});

it('并发合并保留撤销与重做记录，退回提示词布局可以撤销，忽略只清标记', () => {
  const doc = createInitialDocument(undefined, 'en');
  doc.draftElements = [layer];
  const moved: AtelierBoardDocument = {
    ...doc, draftElements: [{ ...layer, bbox: [70, 80, 140, 150] }],
    promptProfile: { targetModel: 'auto', promptLanguage: 'zh' },
  };
  const merged: AtelierBoardDocument = {
    ...moved,
    critique: { ...doc.critique, round: 2, history: [], sourceContext: { source: 'atelier-ai', positivePrompt: 'Orchard', basedOnOlderLayout: true } },
  };
  const intermediate: AtelierBoardDocument = { ...doc, draftElements: [{ ...layer, bbox: [30, 40, 100, 110] }] };
  const history = historyReducer({ past: [doc, intermediate], present: moved, future: [moved] }, {
    type: 'remote', doc: merged, mergedPrompt: true, matchedLayout: extractLayoutSnapshot(doc),
  });
  expect(history.past).toEqual([doc, intermediate]);
  expect(history.future).toEqual([moved]);
  const snapshot = findPromptRevertLayout(history.present, history.past, history.promptMatchedLayout);
  expect(snapshot?.draftElements).toBe(doc.draftElements);
  expect(findPromptRevertLayout(merged, [doc, intermediate, moved])?.draftElements).toBe(intermediate.draftElements);
  expect(findPromptRevertLayout(merged, [moved])).toBeUndefined();
  const reverted = historyReducer(history, { type: 'edit', change: current => revertPromptLayout(current, snapshot!) });
  expect(reverted.present.draftElements[0].bbox).toEqual(layer.bbox);
  expect(reverted.present.critique.sourceContext).toMatchObject({ positivePrompt: 'Orchard', basedOnOlderLayout: undefined });
  expect(reverted.present.critique.history).toBe(merged.critique.history);
  expect(reverted.present.critique.round).toBe(2);
  expect(reverted.present.locale).toBe('en');
  expect(reverted.present.promptProfile).toBe(merged.promptProfile);
  expect(historyReducer(reverted, { type: 'undo' }).present).toBe(history.present);
  expect(clearStalePrompt(merged)).toEqual({ ...merged, critique: {
    ...merged.critique, sourceContext: { source: 'atelier-ai', positivePrompt: 'Orchard', basedOnOlderLayout: undefined },
  } });
});

it('收到新鲜提示词后保留当时的布局，即使随后连续移动', () => {
  const doc = createInitialDocument();
  doc.draftElements = [layer];
  const sourceContext = { source: 'atelier-ai' as const, positivePrompt: 'Orchard' };
  const fresh = { ...doc, critique: { ...doc.critique, sourceContext } };
  const synchronized = historyReducer({ present: doc, past: [], future: [] }, { type: 'remote', doc: fresh });
  const moved = historyReducer(synchronized, { type: 'edit', change: current => ({
    ...current, draftElements: [{ ...layer, bbox: [30, 40, 100, 110] }],
  }) });
  const movedAgain = historyReducer(moved, { type: 'edit', change: current => ({
    ...current, draftElements: [{ ...layer, bbox: [60, 80, 140, 150] }],
  }) });
  const stale = historyReducer(movedAgain, { type: 'remote', mergedPrompt: true, doc: {
    ...movedAgain.present, critique: { ...fresh.critique, sourceContext: { ...sourceContext, basedOnOlderLayout: true } },
  } });
  expect(findPromptRevertLayout(stale.present, stale.past, stale.promptMatchedLayout)?.draftElements).toBe(doc.draftElements);
});

it('简洁视图默认收起高级设置，专业视图直接呈现相同控件', () => {
  const doc = createInitialDocument();
  doc.camera = { horizon: { enabled: true, y: 0.4 } };
  doc.palette = { swatches: [{ hex: '#FFFFFF', role: 'dominant', weight: 75 }] };
  const props = { ...inspectorProps, doc, layer: { ...layer, rotation: 15, facingYaw: 0 } };
  const simple = renderToStaticMarkup(createElement(Inspector, { ...props, uiMode: 'simple' }));
  const advanced = simple.match(/<details class="more-controls">([\s\S]*?)<\/details>/)?.[1];
  expect(advanced).toContain('Rotation');
  expect(advanced).toContain('Subject Facing');
  expect(advanced).toContain('2 active');
  expect(simple).toMatch(/<details[^>]+more-controls-section[^>]*><summary>[\s\S]*Enable Horizon/);
  expect(simple).toMatch(/<details[^>]+swatch-weights[^>]*><summary>[\s\S]*Swatch weights[\s\S]*Weight \(%\)/);
  const pro = renderToStaticMarkup(createElement(Inspector, { ...props, uiMode: 'pro' }));
  expect(pro).not.toContain('more-controls');
  for (const label of ['Rotation', 'Subject Facing', 'Enable Horizon', 'Weight (%)']) expect(pro).toContain(label);
});

it('专业顶栏显示更多画布操作，简洁视图保留草图入口和提交', () => {
  stubStorage();
  const simple = renderToStaticMarkup(createElement(App));
  expect(simple).toContain('class="mode-tabs ui-mode-toggle"');
  expect(simple).not.toContain('class="dimensions"');
  expect(simple).toMatch(/<details class="panel-section more-tools"><summary>More tools/);
  expect(simple).toContain('class="primary-btn"');

  saveUiMode('pro');
  const pro = renderToStaticMarkup(createElement(App));
  expect(pro).toContain('class="dimensions"');
  expect(pro).toContain('class="guide-select"');
  expect(pro).not.toContain('more-tools');
});
