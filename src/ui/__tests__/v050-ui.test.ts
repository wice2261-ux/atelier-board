import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { createInitialDocument, type AtelierBoardDocument } from '../../core/schema';
import { ControlMapExportPanel, DEFAULT_CONTROL_MAP_SETTINGS, type ControlMapExportPanelProps } from '../ControlMapExportPanel';

vi.mock('../../i18n/react', async importOriginal => {
  const { translator } = await import('../../i18n');
  return {
    ...await importOriginal<typeof import('../../i18n/react')>(),
    useLocale: () => ({ locale: 'en', setLocale() {}, t: translator('en') }),
  };
});

const noop = () => {};

function baseProps(doc: AtelierBoardDocument, overrides: Partial<ControlMapExportPanelProps> = {}): ControlMapExportPanelProps {
  return {
    doc,
    settings: DEFAULT_CONTROL_MAP_SETTINGS,
    offline: false,
    syncingMaps: false,
    stale: false,
    onChange: noop,
    onExportSketch: noop,
    onCopySketch: noop,
    onExportMask: noop,
    onCopyMask: noop,
    onSyncControlMaps: noop,
    ...overrides,
  };
}

describe('v0.5.0 控制图导出面板', () => {
  it('空画布时禁用导出与落盘按钮，且不显示计数徽标', () => {
    const doc = createInitialDocument(undefined, 'en');
    const markup = renderToStaticMarkup(createElement(ControlMapExportPanel, baseProps(doc)));
    expect(markup).toContain('Control Maps (ControlNet / Inpaint)');
    expect(markup).not.toContain('count-badge');
    expect(markup).toContain('No sketch strokes available to export');
    expect(markup).toContain('No mask regions available to export');
    expect(markup).toContain('Sync Control Maps to Disk');
    expect(markup.match(/disabled=""/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it('有草图与评审框时按选项统计可用数量，并在过期时提示重新同步', () => {
    const doc = createInitialDocument(undefined, 'en');
    doc.mode = 'critique';
    doc.sketches = [
      { id: 's1', kind: 'flow', label: '', comment: '', points: [[10, 10], [80, 90]] },
      { id: 's2', kind: 'contour', label: '', comment: '', points: [[20, 20], [100, 20], [100, 100], [20, 100], [22, 22]] },
    ];
    doc.critique.items = [
      { id: 'c1', op: 'move', status: 'open', label: 'Hero', comment: '', actualBbox: [10, 10, 60, 60], targetBbox: [80, 10, 130, 60] },
      { id: 'c2', op: 'lock', status: 'open', label: 'Keep', comment: '', actualBbox: [150, 10, 200, 60] },
    ];
    const markup = renderToStaticMarkup(createElement(ControlMapExportPanel, baseProps(doc, {
      selectedBoxId: 'c1',
      stale: true,
      settings: { ...DEFAULT_CONTROL_MAP_SETTINGS, contoursOnly: true, includeClosedContours: true },
    })));
    expect(markup).toContain('<span class="count-badge">2</span>');
    expect(markup).toContain('1 stroke(s) ready');
    // move 产生原位 + 目标 2 个矩形，加上 1 个闭环轮廓 = 3 个遮罩区域，lock 被排除。
    expect(markup).toContain('3 mask region(s) ready');
    expect(markup).toContain('Previously saved control maps are out of date');
    expect(markup).not.toContain('value="selected" disabled=""');
  });

  it('离线模式隐藏服务端落盘按钮，且无选中框时禁用仅当前选中选项', () => {
    const doc = createInitialDocument(undefined, 'en');
    doc.draftElements = [{ id: 'd1', kind: 'subject', label: 'Hero', caption: '', bbox: [0, 0, 100, 100], zIndex: 1, locked: false }];
    const markup = renderToStaticMarkup(createElement(ControlMapExportPanel, baseProps(doc, {
      offline: true,
      settings: { ...DEFAULT_CONTROL_MAP_SETTINGS, maskScope: 'selected' },
    })));
    expect(markup).not.toContain('Sync Control Maps to Disk');
    expect(markup).toContain('<option value="selected" disabled="">Selected box only</option>');
    expect(markup).toContain('1 mask region(s) ready');
  });

  it('Draft 全部可见图层均锁定时展示回退提示，且空画布有已落盘控制图时允许清除', () => {
    const lockedDoc = createInitialDocument(undefined, 'en');
    lockedDoc.draftElements = [{ id: 'd1', kind: 'subject', label: 'BG', caption: '', bbox: [0, 0, 100, 100], zIndex: 1, locked: true }];
    const lockedMarkup = renderToStaticMarkup(createElement(ControlMapExportPanel, baseProps(lockedDoc)));
    expect(lockedMarkup).toContain('All visible layers are locked; the mask falls back to all visible layers.');
    expect(lockedMarkup).toContain('Also include all closed contour loops');

    const emptyDoc = createInitialDocument(undefined, 'en');
    const clearMarkup = renderToStaticMarkup(createElement(ControlMapExportPanel, baseProps(emptyDoc, { hasSavedMaps: true })));
    expect(clearMarkup).toContain('Clear Saved Control Maps');
    expect(clearMarkup).not.toContain('disabled="">Clear Saved Control Maps');
  });
});
