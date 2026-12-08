import { describe, expect, it } from 'vitest';
import { compileComfyUiRegionalWorkflow } from '../comfyui-workflow';
import { compileRegionalLayout } from '../regional-compiler';
import { createInitialDocument, type DraftElement } from '../schema';

function createBoard() {
  const doc = createInitialDocument(undefined, 'en');
  doc.canvas = { width: 127, height: 127, gridMultiple: 16 };
  doc.outputIntent = 'regional-area';
  doc.summary = { ...doc.summary, caption: ' Cloud sea ', meta: [' cinematic ', ''] };
  const first: DraftElement = {
    id: 'clouds', kind: 'region', label: 'Clouds', caption: 'high clouds', bbox: [0, 0, 63.5, 63.5],
    zIndex: 0, locked: false, strength: 1.35,
  };
  doc.draftElements = [
    { ...first, id: 'title', kind: 'text', label: 'Title', caption: ' gold letters ', text: ' Dawn ', zIndex: 1 },
    first,
  ];
  return doc;
}

describe('ComfyUI 原生区域工作流', () => {
  it.each(['zh', 'en'] as const)('将矢量提示注入全局与区域编码节点，并在 %s 注释中按矢量计数', locale => {
    const doc = createBoard();
    doc.vectors = [
      { id: 'v1', kind: 'direction', label: 'rising mist', comment: '', from: [10, 70], to: [10, 30] },
      {
        id: 'v2', kind: 'light', label: 'morning sun', comment: '', from: [24, 24], to: [50, 50],
        fromAnchor: { elementId: 'clouds', relX: 0.5, relY: 0.5 },
        toAnchor: { elementId: 'title', relX: 0.5, relY: 0.5 },
      },
    ];

    const enabled = compileComfyUiRegionalWorkflow(doc, { locale });
    expect(enabled).toMatchObject({ valid: true, injectedVectorCueCount: 2 });
    expect(enabled.workflow?.nodes.filter(node => node.type === 'CLIPTextEncode').map(node => node.widgets_values[0])).toEqual([
      expect.stringMatching(/^Cloud sea, cinematic, .*rising mist$/),
      expect.stringMatching(/^high clouds, .*morning sun$/),
      expect.stringMatching(/^gold letters, Dawn, .*morning sun$/),
    ]);
    const plain = compileComfyUiRegionalWorkflow({ ...doc, vectors: undefined }, { locale });
    const previousNote = plain.workflow!.nodes[0].widgets_values[0];
    expect(enabled.workflow?.nodes[0].widgets_values[0]).toBe(`${previousNote}\n${locale === 'en'
      ? 'Vector cues injected from 2 vector(s) into Base/Region CLIPTextEncode prompts.'
      : '已将 2 根矢量的光影/方向提示自动注入全局/区域 CLIPTextEncode。'}`);
    expect(compileComfyUiRegionalWorkflow(doc, { locale, includeVectors: false })).toEqual(plain);
  });

  it.each([
    ['pixel', 'ConditioningSetArea', [64, 64, 0, 0, 1.35]],
    ['percentage', 'ConditioningSetAreaPercentage', [0.5, 0.5, 0, 0, 1.35]],
  ] as const)('以 %s 模式导出对应的区域坐标和提示词', (mode, type, widgets) => {
    const result = compileComfyUiRegionalWorkflow(createBoard(), { mode, locale: 'zh' });
    expect(result.valid).toBe(true);
    if (!result.valid) throw new Error('有效画布应成功导出工作流');

    expect(result.issues).toHaveLength(2);
    expect(result.workflow.nodes.find(node => node.type === 'EmptyLatentImage')?.widgets_values).toEqual([120, 120, 1]);
    expect(result.workflow.nodes.find(node => node.type === type)?.widgets_values).toEqual(widgets);
    expect(result.workflow.nodes[0].widgets_values[0]).toContain('画布 127 × 127');
    expect(result.workflow.nodes[0].widgets_values[0]).toContain(mode === 'pixel' ? '像素模式' : '百分比模式');
    expect(result.workflow.nodes.filter(node => node.type === 'CLIPTextEncode').map(node => [node.title, node.widgets_values[0]])).toEqual([
      ['全局提示词', 'Cloud sea, cinematic'],
      ['#1 Clouds', 'high clouds'],
      ['#2 Title', 'gold letters, Dawn'],
    ]);
    expect(JSON.parse(result.formattedJson)).toEqual(result.workflow);
  });

  it('零区域时保留全局条件输出，并接受对齐后的 16 × 16 画幅', () => {
    const doc = createBoard();
    doc.canvas = { ...doc.canvas, width: 17, height: 16 };
    doc.draftElements = [];
    const result = compileComfyUiRegionalWorkflow(doc);
    expect(result).toMatchObject({
      valid: true, mode: 'pixel',
      workflow: {
        last_node_id: 3, last_link_id: 0, links: [],
        nodes: [
          { type: 'Note', widgets_values: [expect.stringContaining('every CLIPTextEncode')] },
          { type: 'EmptyLatentImage', widgets_values: [16, 16, 1] },
          { type: 'CLIPTextEncode', title: 'Final Regional Conditioning' },
        ],
      },
    });
  });

  it.each(['pixel', 'percentage'] as const)('拒绝 %s 模式中对齐后不足 16 像素的画布', mode => {
    const doc = createBoard();
    doc.canvas.width = 15;
    doc.draftElements = [];
    expect(compileComfyUiRegionalWorkflow(doc, { mode })).toMatchObject({
      valid: false, mode, workflow: null, formattedJson: '',
      issues: expect.arrayContaining([expect.objectContaining({
        level: 'error', message: expect.stringMatching(/EmptyLatentImage.*16 × 16/),
      })]),
    });
  });

  it.each(['zh', 'en'] as const)('像素模式以 %s 报告小区域，百分比模式保留同一区域', locale => {
    const doc = createBoard();
    doc.draftElements[1].bbox = [0, 0, 56, 64];
    expect(compileComfyUiRegionalWorkflow(doc, { locale })).toMatchObject({
      valid: false, mode: 'pixel', workflow: null, formattedJson: '',
      issues: expect.arrayContaining([expect.objectContaining({
        level: 'error', elementId: 'clouds',
        message: expect.stringMatching(/ConditioningSetArea.*64 × 64.*ConditioningSetAreaPercentage/),
      })]),
    });
    const result = compileComfyUiRegionalWorkflow(doc, { mode: 'percentage', locale });
    expect(result.valid).toBe(true);
    expect(result.issues.every(issue => issue.level === 'warning')).toBe(true);
  });

  it('百分比模式保留通用 JSON 舍入后变为零的正比例区域', () => {
    const doc = createBoard();
    const clouds = doc.draftElements[1];
    doc.draftElements = [{ ...clouds, bbox: [0, 0, 0.001, 0.001] }];
    const result = compileComfyUiRegionalWorkflow(doc, { mode: 'percentage' });
    expect(result.workflow?.nodes.find(node => node.type === 'ConditioningSetAreaPercentage')?.widgets_values)
      .toEqual([0.001 / 127, 0.001 / 127, 0, 0, 1.35]);
  });

  it('区域条件沿级联顺序合并，节点和连线的双向索引一致', () => {
    const result = compileComfyUiRegionalWorkflow(createBoard());
    if (!result.valid) throw new Error('有效画布应成功导出工作流');

    const { nodes, links, last_node_id, last_link_id } = result.workflow;
    expect(last_node_id).toBe(nodes.length);
    expect(last_link_id).toBe(6);
    expect(links).toEqual([
      [1, 4, 0, 5, 0, 'CONDITIONING'], [2, 3, 0, 6, 0, 'CONDITIONING'], [3, 5, 0, 6, 1, 'CONDITIONING'],
      [4, 7, 0, 8, 0, 'CONDITIONING'], [5, 6, 0, 9, 0, 'CONDITIONING'], [6, 8, 0, 9, 1, 'CONDITIONING'],
    ]);
    expect(nodes.at(-1)?.title).toBe('Final Regional Conditioning');
    for (const [index, node] of nodes.entries()) {
      expect(node.id).toBe(index + 1);
      for (const [slot, input] of node.inputs.entries()) {
        const link = links.find(([, , , target, targetSlot]) => target === node.id && targetSlot === slot);
        expect(input.link).toBe(link?.[0] ?? null);
        if (link) expect(input.type).toBe(link[5]);
      }
      for (const [slot, output] of node.outputs.entries()) {
        expect(output.links).toEqual(links.filter(([, source, sourceSlot]) => source === node.id && sourceSlot === slot).map(([id]) => id));
      }
      for (const other of nodes.slice(index + 1)) {
        const [x, y] = node.pos;
        const [otherX, otherY] = other.pos;
        expect(x + node.size[0] <= otherX || otherX + other.size[0] <= x
          || y + node.size[1] <= otherY || otherY + other.size[1] <= y).toBe(true);
      }
    }
  });

  it('直接返回区域编译器报告的画幅错误', () => {
    const doc = createBoard();
    doc.canvas.width = 0;
    expect(compileComfyUiRegionalWorkflow(doc, { mode: 'percentage' })).toEqual({
      valid: false, mode: 'percentage', issues: compileRegionalLayout(doc).issues, workflow: null, formattedJson: '',
    });
  });
});
