import { translateCore } from '../i18n/registry';
import { layoutBounds } from './layout-bounds';
import type { ValidationIssue } from './moss-compiler';
import { compileRegionalLayout } from './regional-compiler';
import { draftOrder, resolveBoardLocale, type AtelierBoardDocument, type BoardLocale } from './schema';

export type ComfyAreaMode = 'pixel' | 'percentage';

type ComfySlotType = 'CLIP' | 'CONDITIONING' | 'LATENT';

export interface ComfyWorkflowNode {
  id: number;
  type: string;
  title?: string;
  pos: [number, number];
  size: [number, number];
  flags: Record<string, unknown>;
  order: number;
  mode: number;
  inputs: Array<{ name: string; type: ComfySlotType; link: number | null }>;
  outputs: Array<{ name: string; type: ComfySlotType; links: number[]; slot_index: number }>;
  properties: Record<string, unknown>;
  widgets_values: Array<string | number>;
}

export type ComfyWorkflowLink = [
  id: number, sourceNode: number, sourceSlot: number, targetNode: number, targetSlot: number, type: ComfySlotType,
];

export interface ComfyLiteGraphWorkflow {
  last_node_id: number;
  last_link_id: number;
  nodes: ComfyWorkflowNode[];
  links: ComfyWorkflowLink[];
  groups: unknown[];
  config: Record<string, unknown>;
  extra: Record<string, unknown>;
  version: number;
}

export type ComfyWorkflowCompileResult =
  | { valid: true; issues: ValidationIssue[]; mode: ComfyAreaMode; workflow: ComfyLiteGraphWorkflow; formattedJson: string; injectedVectorCueCount?: number }
  | { valid: false; issues: ValidationIssue[]; mode: ComfyAreaMode; workflow: null; formattedJson: '' };

export function compileComfyUiRegionalWorkflow(
  doc: AtelierBoardDocument,
  { mode = doc.regionalOptions?.areaMode ?? 'pixel', locale = resolveBoardLocale(doc.locale),
    includeVectors = doc.regionalOptions?.includeVectors ?? true }:
    { mode?: ComfyAreaMode; locale?: BoardLocale; includeVectors?: boolean } = {},
): ComfyWorkflowCompileResult {
  const compiled = compileRegionalLayout(doc, { locale, includeVectors });
  if (!compiled.valid) return { valid: false, issues: compiled.issues, mode, workflow: null, formattedJson: '' };

  const { payload, issues, injectedVectorCueCount } = compiled;
  const { width, height } = payload.canvas;
  const alignedWidth = Math.floor(width / 8) * 8;
  const alignedHeight = Math.floor(height / 8) * 8;
  const elements = draftOrder(doc);
  if (alignedWidth < 16 || alignedHeight < 16) {
    issues.push({ level: 'error', message: translateCore(locale, 'workflow.size') });
  }
  if (mode === 'pixel') {
    for (const { area_px_8: area, index, label } of payload.regions) {
      if (area.width >= 64 && area.height >= 64) continue;
      issues.push({ level: 'error', elementId: elements[index - 1].id, message: translateCore(locale, 'workflow.region', label) });
    }
  }
  if (issues.some(issue => issue.level === 'error')) return { valid: false, issues, mode, workflow: null, formattedJson: '' };

  const nodes: ComfyWorkflowNode[] = [];
  const links: ComfyWorkflowLink[] = [];
  function addNode({
    type, title, pos, size, inputs = [], output, widgets = [],
  }: {
    type: string;
    title?: string;
    pos: ComfyWorkflowNode['pos'];
    size: ComfyWorkflowNode['size'];
    inputs?: Array<[string, ComfySlotType]>;
    output?: ComfySlotType;
    widgets?: ComfyWorkflowNode['widgets_values'];
  }): ComfyWorkflowNode {
    const node: ComfyWorkflowNode = {
      id: nodes.length + 1, type, ...(title ? { title } : {}), pos, size, flags: {}, order: nodes.length, mode: 0,
      inputs: inputs.map(([name, type]) => ({ name, type, link: null })),
      outputs: output ? [{ name: output, type: output, links: [], slot_index: 0 }] : [],
      properties: { 'Node name for S&R': type },
      widgets_values: widgets,
    };
    nodes.push(node);
    return node;
  }

  function connect(source: ComfyWorkflowNode, target: ComfyWorkflowNode, slot: number) {
    const id = links.length + 1;
    const output = source.outputs[0];
    links.push([id, source.id, 0, target.id, slot, output.type]);
    output.links.push(id);
    target.inputs[slot].link = id;
  }

  const sizeLabel = `${width} × ${height}`;
  const latentLabel = `${alignedWidth} × ${alignedHeight}`;
  const areaLabel = mode === 'pixel' ? (translateCore(locale, 'workflow.pixel')) : (translateCore(locale, 'workflow.percentage'));
  const note = translateCore(locale, 'workflow.note', sizeLabel, latentLabel, areaLabel);
  const vectorNote = injectedVectorCueCount ? translateCore(locale, 'workflow.vectors', injectedVectorCueCount) : '';
  const finalTitle = translateCore(locale, 'workflow.final');
  addNode({ type: 'Note', pos: [40, 40], size: [360, 200], widgets: [note + vectorNote] });
  addNode({
    type: 'EmptyLatentImage', pos: [450, 40], size: [280, 130], output: 'LATENT',
    widgets: [alignedWidth, alignedHeight, 1],
  });

  function encode(title: string, y: number, prompt: string) {
    return addNode({
      type: 'CLIPTextEncode', title, pos: [40, y], size: [360, 170],
      inputs: [['clip', 'CLIP']], output: 'CONDITIONING', widgets: [prompt],
    });
  }

  let accumulated = encode(
    payload.regions.length ? (translateCore(locale, 'workflow.base')) : finalTitle,
    300, [payload.base_prompt, ...payload.meta, ...(payload.vector_cues ?? [])].filter(Boolean).join(', '),
  );
  for (const [index, region] of payload.regions.entries()) {
    const y = 520 + index * 220;
    const encoder = encode(
      `#${region.index} ${region.label}`, y, [region.prompt, region.text?.trim(), ...(region.vector_cues ?? [])].filter(Boolean).join(', '),
    );
    let area = mode === 'pixel' ? region.area_px_8 : region.area_pct;
    if (mode === 'percentage' && (area.width === 0 || area.height === 0)) {
      // 极小区域在通用 JSON 中可能被舍入为零，原生节点保留实际比例。
      const { bounds: [x1, y1, x2, y2] } = layoutBounds(elements[region.index - 1], doc.canvas);
      area = { x: x1 / width, y: y1 / height, width: (x2 - x1) / width, height: (y2 - y1) / height };
    }
    const placement = addNode({
      type: mode === 'pixel' ? 'ConditioningSetArea' : 'ConditioningSetAreaPercentage',
      pos: [450, y], size: [280, 180], inputs: [['conditioning', 'CONDITIONING']], output: 'CONDITIONING',
      widgets: [area.width, area.height, area.x, area.y, region.strength],
    });
    const combine = addNode({
      type: 'ConditioningCombine', title: index === payload.regions.length - 1 ? finalTitle : undefined,
      pos: [780, y], size: [280, 90],
      inputs: [['conditioning_1', 'CONDITIONING'], ['conditioning_2', 'CONDITIONING']], output: 'CONDITIONING',
    });
    connect(encoder, placement, 0);
    connect(accumulated, combine, 0);
    connect(placement, combine, 1);
    accumulated = combine;
  }

  const workflow: ComfyLiteGraphWorkflow = {
    last_node_id: nodes.length, last_link_id: links.length, nodes, links,
    groups: [], config: {}, extra: {}, version: 0.4,
  };
  return {
    valid: true, issues, mode, workflow, formattedJson: JSON.stringify(workflow, null, 2),
    ...(injectedVectorCueCount ? { injectedVectorCueCount } : {}),
  };
}
