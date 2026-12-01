import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createPromptHistoryEntry } from '../../core/prompt-history';
import { createInitialDocument } from '../../core/schema';
import { PromptHistoryModal } from '../PromptHistoryModal';

const state = vi.hoisted(() => ({ comparison: 'previous' }));
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial?: string) => [initial === 'previous' ? state.comparison : initial, vi.fn()],
}));

function render(positivePrompt: string) {
  const previous = createPromptHistoryEntry({ source: 'manual', positivePrompt: 'old' }, { round: 1 });
  const latest = createPromptHistoryEntry({ source: 'manual', positivePrompt }, { round: 2 });
  const critique = { ...createInitialDocument().critique, history: [previous, latest] };
  return renderToStaticMarkup(createElement(PromptHistoryModal, {
    critique, copyPrompt: vi.fn(), onClose: vi.fn(), onRestore: vi.fn(),
  }));
}

it('基准被远端刷新淘汰后，下拉框和差异都回退到上一条', () => {
  state.comparison = 'entry:evicted';
  const html = render('new');
  expect(html).toContain('<option value="previous" selected="">');
  expect(html).toContain('<del>old</del>');
  expect(html).toContain('<ins>new</ins>');
});

it('历史摘要以码点截断，保留第 60 个完整的表情符号', () => {
  state.comparison = 'previous';
  const prefix = '图'.repeat(59) + '🎨';
  const html = render(prefix + '字'.repeat(1000));
  expect(html).toContain(`<span class="muted">${prefix}…</span>`);
});
