import { Children, createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { historyReducer } from '../../App';
import { Stage } from '../../canvas/Stage';
import { renderAnnotatedSnapshot } from '../../canvas/snapshot';
import {
  buildLayoutSnapshotPreview, createInitialDocument, extractLayoutSnapshot, type AtelierBoardDocument,
  type CritiqueItem, type LayoutSnapshotPreview,
} from '../../core/schema';
import { Inspector, StalePromptBanner } from '../Inspector';
import { LayoutComparisonCard, type LayoutComparisonCardProps } from '../LayoutComparisonCard';
import { clearStaleSuggestions, findLayoutRevert, revertSuggestionsLayout } from '../prompt-baseline';
import { changeReviewRound, Sidebar } from '../Sidebar';
import { reviewSuggestions } from '../suggestion-review';

vi.mock('../../i18n/react', async importOriginal => {
  const { translator } = await import('../../i18n');
  return { ...await importOriginal<typeof import('../../i18n/react')>(), useLocale: () => ({
    locale: 'en', setLocale() {}, t: translator('en'),
  }) };
});

afterEach(() => vi.unstubAllGlobals());

const noop = () => {};
const subject: CritiqueItem = {
  id: 'subject', op: 'fix', label: 'Subject', actualBbox: [20, 30, 60, 70], actualRotation: 15, comment: '', status: 'open',
};

function board(): AtelierBoardDocument {
  const doc = createInitialDocument(undefined, 'en');
  doc.mode = 'critique';
  doc.canvas = { width: 320, height: 160, gridMultiple: 16 };
  doc.critique.items = [subject];
  doc.camera = { horizon: { enabled: true, y: 0.25 } };
  doc.vectors = [{ id: 'light', kind: 'light', from: [10, 20], to: [90, 100], label: '', comment: '' }];
  return doc;
}

function movedBoard(doc: AtelierBoardDocument): AtelierBoardDocument {
  return { ...doc, critique: {
    ...doc.critique, items: [{ ...subject, actualBbox: [200, 30, 240, 70] }],
  } };
}

function comparison(older: LayoutSnapshotPreview, current: LayoutSnapshotPreview): LayoutComparisonCardProps {
  return { older, current, overlayActive: false, onToggleOverlay: vi.fn() };
}

const stageProps = {
  tool: 'select' as const, selected: null, snap: false, showGrid: false, ghostOpacity: 0,
  onSelect: noop, onCreate: noop, onEdit: noop, onCreateVector: noop, onEditVector: noop, onImage: noop,
};

it('对比卡保留不同画幅的宽高比，在同尺寸右图画出位移并高亮新增和移除框', () => {
  const doc = board();
  const older = buildLayoutSnapshotPreview(doc, 0);
  const current = buildLayoutSnapshotPreview(movedBoard(doc), 7);
  older.boxes.push({ ...older.boxes[0], id: 'deleted' });
  current.boxes.push({ ...current.boxes[0], id: 'added' });
  const props = comparison(older, current);
  const markup = renderToStaticMarkup(createElement(LayoutComparisonCard, props));
  expect(markup).toContain('AI based on · v0');
  expect(markup).toContain('Current · v7');
  expect(markup.match(/viewBox="0 0 320 160"/g)).toHaveLength(2);
  expect(markup).toContain('rotate(15 40 50)');
  expect(markup).toContain('y1="40"');
  expect(markup).toContain('x1="10" y1="20" x2="90" y2="100"');
  expect(markup.match(/stroke="#f59e0b"/g)).toHaveLength(3);
  expect(markup.match(/stroke="#38bdf8"/g)).toHaveLength(2);
  expect(markup).toContain('class="layout-compare-movement" x1="40" y1="50" x2="220" y2="50"');
  expect(markup).toContain('Moved &quot;Subject&quot; +180px right');
  expect(markup).toContain('Added 1 box');
  expect(markup).toContain('Removed 1 box');

  const resized = renderToStaticMarkup(createElement(LayoutComparisonCard, {
    ...props, current: { ...current, canvas: { width: 160, height: 320 }, layoutRevision: undefined },
  }));
  expect(resized).toContain('viewBox="0 0 160 320"');
  expect(resized).toContain('>Current</figcaption>');
  expect(resized).not.toContain('layout-compare-movement');
  expect(resized).toContain('320×160 → 160×320');
});

it.each(['draft', 'critique'] as const)('主画布在 %s 模式等比映射旧框和视平线，且叠层不接收指针事件', mode => {
  const doc = movedBoard(board());
  doc.mode = mode;
  doc.draftElements = [{
    id: subject.id, kind: 'subject', label: subject.label, bbox: doc.critique.items[0].actualBbox,
    caption: '', locked: false, zIndex: 1,
  }];
  doc.canvas = { ...doc.canvas, width: 640, height: 480 };
  const older = buildLayoutSnapshotPreview(board(), 3);
  const plain = renderToStaticMarkup(createElement(Stage, { ...stageProps, doc }));
  expect(plain).not.toContain('old-layout-overlay');
  const markup = renderToStaticMarkup(createElement(Stage, { ...stageProps, doc, oldLayoutOverlay: older }));
  const overlay = markup.slice(markup.indexOf('<g class="old-layout-overlay"'));
  expect(overlay).toMatch(/^<g class="old-layout-overlay" pointer-events="none" aria-hidden="true" clip-path=/);
  expect(overlay).toContain('x1="0" x2="640" y1="160" y2="160"');
  expect(overlay).toContain('x="40" y="140" width="80" height="80" transform="rotate(15 80 180)"');
  expect(overlay).toContain('class="old-layout-movement"><line x1="80" y1="180" x2="220" y2="50"');
  expect(overlay).toContain('>OLD</text>');
  expect(overlay).toContain('>Subject</text>');
});

it('开关主画布旧层前后的标注 PNG 绘制数据一致', async () => {
  const doc = movedBoard(board());
  const operations: unknown[][] = [];
  const ctx = new Proxy({}, {
    get: (_target, method) => (...args: unknown[]) => {
      operations.push([method, ...args]);
      if (method === 'measureText') return { width: String(args[0]).length * 12 };
    },
    set: (_target, property, value) => {
      operations.push([property, value]);
      return true;
    },
  });
  vi.stubGlobal('document', { createElement: () => ({
    getContext: () => ctx,
    toBlob: (callback: BlobCallback) => callback(new Blob([JSON.stringify(operations)], { type: 'image/png' })),
    toDataURL: () => 'data:image/png;base64,AA==',
  }) });
  const options = { showGrid: false };
  const before = (await renderAnnotatedSnapshot(doc, options)).blob;
  operations.length = 0;
  const markup = renderToStaticMarkup(createElement(Stage, {
    ...stageProps, doc, oldLayoutOverlay: buildLayoutSnapshotPreview(board()),
  }));
  expect(markup).toContain('old-layout-movement');
  const after = (await renderAnnotatedSnapshot(doc, options)).blob;
  expect(operations.length).toBeGreaterThan(0);
  expect(await after.text()).toBe(await before.text());
  expect(await after.text()).not.toContain('#f59e0b');
});

it('侧栏为持久化的旧建议显示紧凑对比，忽略后仍可逐条采纳与移除', () => {
  const olderDoc = board();
  const doc = movedBoard(olderDoc);
  const older = buildLayoutSnapshotPreview(olderDoc, 3);
  const { status: _status, ...suggestion } = subject;
  doc.critique.suggestions = [{ ...suggestion, id: 'ai-fix', label: 'Add light' }];
  doc.critique.suggestionsMeta = { basedOnOlderLayout: true, basedOnLayout: older, basedOnLayoutRevision: 3 };
  function sidebar(doc: AtelierBoardDocument) {
    const snapshot = doc.critique.suggestionsMeta?.basedOnLayout;
    return renderToStaticMarkup(createElement(Sidebar, {
      doc, tool: 'select', selected: null, ghost: true, opacity: 0.4, underlay: false, underlayOpacity: 0,
      setTool: noop, select: noop, setGhost: noop, setOpacity: noop, setUnderlay: noop, setUnderlayOpacity: noop,
      image: noop, update: noop, onAcceptSuggestion: noop, onDismissSuggestion: noop, onAcceptAllSuggestions: noop,
      onClearSuggestions: noop, loadingReferences: false, addReferences: noop, openReference: noop, removeReference: noop,
      staleSuggestionsActions: {
        regenerating: false, onRegenerate: noop, onDismiss: noop,
        comparison: snapshot && comparison(snapshot, buildLayoutSnapshotPreview(doc, 4)),
      },
    }));
  }
  const markup = sidebar(doc);
  expect(markup).toContain('class="stale-prompt-banner stale-suggestions-banner"');
  expect(markup).toContain('Suggestions from an older layout');
  expect(markup).toContain('You updated the canvas while these suggestions were being drafted.');
  expect(markup).toContain('class="layout-compare-card" data-compact="true"');
  expect(markup).toContain('disabled="">Revert move');
  expect(markup.indexOf('stale-suggestions-banner')).toBeLessThan(markup.indexOf('class="suggestion-row"'));

  const dismissed = clearStaleSuggestions(doc);
  expect(dismissed.critique.suggestions).toBe(doc.critique.suggestions);
  expect(dismissed.critique.suggestionsMeta).toBeUndefined();
  const after = sidebar(dismissed);
  expect(after).not.toContain('stale-suggestions-banner');
  expect(after).toContain('Add light');
  expect(after).toContain('Dismiss Suggestion');
  expect(reviewSuggestions(dismissed.critique, { type: 'accept', id: 'ai-fix' }).critique.items).toHaveLength(2);
  expect(reviewSuggestions(dismissed.critique, { type: 'dismiss', id: 'ai-fix' }).critique.suggestions).toBeUndefined();

  const empty = reviewSuggestions(doc.critique, { type: 'clear' }).critique;
  expect(empty.suggestionsMeta).toBeUndefined();
  expect(sidebar({ ...doc, critique: empty })).not.toContain('stale-suggestions-banner');
  const advanced = changeReviewRound(doc, 1);
  expect(advanced.critique.suggestions).toBeUndefined();
  expect(advanced.critique.suggestionsMeta).toBeUndefined();
});

it('建议退回命中可用的完整旧布局，保留提示词、待审建议和撤销能力', () => {
  const olderDoc = board();
  const doc = movedBoard(olderDoc);
  const older = buildLayoutSnapshotPreview(olderDoc, 2);
  doc.critique.suggestionsMeta = { basedOnOlderLayout: true, basedOnLayout: older };
  doc.critique.sourceContext = { source: 'manual', positivePrompt: 'New prompt', basedOnOlderLayout: true };
  doc.critique.suggestions = [{ ...subject, id: 'suggestion' }];
  const different = { ...olderDoc, canvas: { ...olderDoc.canvas, width: 640 } };
  expect(findLayoutRevert(doc, [], older)).toBeUndefined();
  const revert = findLayoutRevert(doc, [olderDoc, different], older);
  expect(revert).toEqual(extractLayoutSnapshot(olderDoc));
  const reverted = historyReducer({ past: [], future: [], present: doc }, {
    type: 'edit', change: current => revertSuggestionsLayout(current, revert!),
  });
  expect(reverted.present.critique.items).toEqual(olderDoc.critique.items);
  expect(reverted.present.critique.suggestionsMeta).toBeUndefined();
  expect(reverted.present.critique.sourceContext).toBe(doc.critique.sourceContext);
  expect(reverted.present.critique.suggestions).toBe(doc.critique.suggestions);
  expect(historyReducer(reverted, { type: 'undo' }).present).toBe(doc);
});

it('Inspector 从持久化基准渲染内嵌对比卡，叠显按钮切换状态与文案', () => {
  const base = board();
  const doc = movedBoard(base);
  const props = comparison(buildLayoutSnapshotPreview(base, 5), buildLayoutSnapshotPreview(doc, 6));
  doc.critique.sourceContext = { source: 'atelier-ai', positivePrompt: 'Subject', basedOnOlderLayout: true, basedOnLayout: props.older };
  const inspector = renderToStaticMarkup(createElement(Inspector, {
    doc, currentLayout: props.current, onToggleOverlay: props.onToggleOverlay,
    update: noop, updateLayer: noop, updateItem: noop, updateVector: noop, updateSketch: noop, deleteSketch: noop,
    pinRestoreTarget: noop, recropReference: noop, notify: noop, copyPrompt: noop, openHistory: noop,
  }));
  expect(inspector).toMatch(/Based on an older layout[\s\S]*layout-compare-card[\s\S]*stale-prompt-actions/);
  expect(inspector).toContain('AI based on · v5');
  expect(inspector).toContain('Current · v6');

  const banner = StalePromptBanner({
    olderLayout: props.older, currentLayout: props.current, overlayActive: false, onToggleOverlay: props.onToggleOverlay,
  });
  const card = Children.toArray(banner.props.children).find(child =>
    (child as ReactElement).type === LayoutComparisonCard) as ReactElement<LayoutComparisonCardProps>;
  const output = LayoutComparisonCard(card.props);
  const button = Children.toArray(output.props.children).at(-1) as ReactElement<{ onClick: () => void }>;
  button.props.onClick();
  expect(props.onToggleOverlay).toHaveBeenCalledOnce();
  const overlayMarkup = renderToStaticMarkup(createElement(LayoutComparisonCard, { ...card.props, overlayActive: true }));
  expect(overlayMarkup).toContain('aria-pressed="true">Hide old overlay');
  expect(inspector).toContain('aria-pressed="false">Overlay old layout');
});
