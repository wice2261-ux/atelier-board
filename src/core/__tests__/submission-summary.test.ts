import { describe, expect, it } from 'vitest';
import { createInitialDocument } from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

describe('提交给画室的精简摘要', () => {
  it('列出本轮策略、底图、来源和当前差异框，由工具提供完整基底与图像', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    doc.critique.round = 3;
    doc.critique.strategy = 'iterative-restore';
    doc.critique.imageName = 'round-3.png';
    const positivePrompt = 'full source prompt '.repeat(100).trim();
    doc.critique.sourceContext = { source: 'comfyui-png', positivePrompt, negativePrompt: 'base negative prompt' };
    doc.critique.items = [
      { id: 'old', op: 'fix', label: '旧框', comment: '已完成', actualBbox: [1, 2, 3, 4], status: 'resolved' },
      { id: 'current', op: 'move', label: '主体', comment: '向右移动\n保留姿势', actualBbox: [1, 2, 3, 4], status: 'open' },
    ];

    const summary = buildCompactSubmissionSummary(doc);
    for (const text of ['Atelier Board', '出图差异反馈', '第 3 轮', '改稿策略', 'round-3.png',
      '来源：ComfyUI PNG', '#1 [MOVE', '向右移动 保留姿势', 'get_board_state', '高清标注图']) {
      expect(summary).toContain(text);
    }
    expect(summary).not.toMatch(/full source prompt|base negative prompt|旧框/);
    expect(buildSemanticContext(doc)).toContain(positivePrompt);
    doc.critique.sourceContext.source = 'atelier-ai';
    expect(buildCompactSubmissionSummary(doc)).toContain('来源：AI 回写');
    doc.critique.sourceContext = undefined;
    expect(buildCompactSubmissionSummary(doc)).toContain('来源：未提供');
  });

  it('按标注图层顺序列出 Draft 元素和意图', () => {
    const doc = createInitialDocument();
    doc.outputIntent = 'moss-layout-json';
    doc.draftElements = [
      { id: 'subject', kind: 'subject', label: '主体', caption: '松树居中', bbox: [1, 2, 3, 4], locked: true, zIndex: 2 },
      { id: 'region', kind: 'region', label: '背景', caption: '保留晨雾', bbox: [1, 2, 3, 4], locked: false, zIndex: 1 },
    ];
    const summary = buildCompactSubmissionSummary(doc);
    expect(summary).toContain('模式：MOSS JSON 布局草案');
    expect(summary).toContain('#1 [背景/区域] 背景 · 保留晨雾');
    expect(summary).toContain('#2 [主体] 主体 [LOCK] · 松树居中');
  });
});

it.each([
  ['zh', 'DEL 移除物体'],
  ['en', 'DEL Remove element'],
] as const)('在 %s 紧凑摘要中显示 DEL', (locale, label) => {
  const doc = createInitialDocument(undefined, locale);
  doc.mode = 'critique';
  doc.critique.items = [
    { id: '路灯', op: 'remove', label: '路灯', comment: '保留树林', actualBbox: [0, 0, 16, 16], status: 'open' },
  ];
  expect(buildCompactSubmissionSummary(doc)).toContain(`#1 [${label}] 路灯`);
});
