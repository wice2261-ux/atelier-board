import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { createBridgeHandler } from './local-bridge';
import { agentPromptInput, draftInput, StateStore, type BoardState } from './state-store';

interface DshRuntimeOptions {
  htmlPath: string;
  dataDir?: string;
  prefix?: string;
}

const openInput = z.strictObject({ mode: z.enum(['draft', 'critique']).optional() });
const readInput = z.strictObject({ includeImage: z.boolean().optional() });
const pushInput = draftInput.strict();
const promptInput = agentPromptInput.strict();
const toolOutput = z.strictObject({ revision: z.number().int().nonnegative(), text: z.string() });
type ToolOutput = z.infer<typeof toolOutput>;

const dshSchemaKeywords = ['type', 'required', 'enum', 'const', 'description', 'title'] as const;

export function toDshJsonSchema(schema: unknown, pathLabel: string): Record<string, unknown> {
  if (typeof schema !== 'object' || schema === null || Object.getPrototypeOf(schema) !== Object.prototype) {
    throw new Error(pathLabel + '：DSH 工具 JSON Schema 节点必须是普通对象');
  }

  const source = schema as Record<string, unknown>;
  for (const keyword of ['$ref', '$dynamicRef', 'anyOf', 'allOf', 'oneOf', 'not', 'patternProperties', 'prefixItems',
    'if', 'then', 'else', 'dependencies', 'dependentRequired', 'dependentSchemas', 'propertyNames', 'contains',
    'additionalItems', 'unevaluatedProperties', 'unevaluatedItems']) {
    if (Object.hasOwn(source, keyword)) throw new Error(pathLabel + '：DSH 不支持 JSON Schema 关键字 ' + keyword);
  }
  if (Array.isArray(source.type) || (Object.hasOwn(source, 'additionalProperties') && typeof source.additionalProperties !== 'boolean')) {
    throw new Error(pathLabel + '：DSH 不支持此类型或附加属性结构');
  }
  const result: Record<string, unknown> = {};
  for (const key of dshSchemaKeywords) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  const constraints = [
    ['minItems', '至少 %s 项'], ['maxItems', '最多 %s 项'], ['minLength', '至少 %s 个字符'],
    ['minimum', '最小值 %s'], ['maximum', '最大值 %s'], ['exclusiveMinimum', '须大于 %s'],
  ] as const;
  let description = typeof result.description === 'string' ? result.description : '';
  for (const [key, format] of constraints) {
    const value = source[key];
    if (typeof value !== 'number') continue;
    const hint = format.replace('%s', String(value));
    if (!description.includes(hint)) description += (description ? ' ' : '') + hint + '。';
  }
  if (description) result.description = description;
  if (source.type === 'object') {
    result.additionalProperties = false;
    result.properties = Object.fromEntries(Object.entries(source.properties ?? {}).map(
      ([name, property]) => [name, toDshJsonSchema(property, pathLabel + '.' + name)],
    ));
  }
  if (source.items !== undefined) result.items = toDshJsonSchema(source.items, pathLabel + '[]');
  if (Object.keys(result).length === 0) throw new Error(pathLabel + '：DSH 工具 JSON Schema 节点为空');
  return result;
}

function nativeTool<S extends z.ZodType>(
  name: string,
  description: string,
  input: S,
  run: (args: z.output<S>) => ToolOutput,
) {
  return {
    name,
    description,
    parameters: toDshJsonSchema(z.toJSONSchema(input, { io: 'input', target: 'draft-7' }), name + '.parameters'),
    timeoutMs: 60_000,
    output: {
      schema: toDshJsonSchema(z.toJSONSchema(toolOutput, { target: 'draft-7' }), name + '.output'),
      render: (_args: unknown, result: ToolOutput) => [{ type: 'text' as const, text: result.text }],
    },
    async execute(args: unknown) {
      const parsed = input.safeParse(args);
      if (!parsed.success) throw new Error(`画板工具参数无效：${parsed.error.issues.map(issue => issue.path.join('.') || '请求').join('、')}`);
      return run(parsed.data);
    },
  };
}

function summarize(state: BoardState, note?: string): ToolOutput {
  const context = buildSemanticContext(state.document);
  const summary = context.length > 12_000
    ? `${context.slice(0, 12_000)}\n\n…完整语义稿可通过 get_board_state 获取。`
    : context;
  return {
    revision: state.revision,
    text: [`画板版本 ${state.revision}`, summary, note].filter(Boolean).join('\n\n'),
  };
}

function readBoard(store: StateStore, includeImage: boolean): ToolOutput {
  const state = store.state;
  const files = [
    { label: '工程状态', path: store.statePath },
    { label: '语义稿', path: store.contextPath },
    { label: 'MOSS 单行 JSON', path: store.mossPath },
    { label: '通用区域 JSON', path: store.regionalPath },
    { label: '标注图', path: state.annotatedPngPath },
    { label: '复原目标图', path: state.targetImagePath },
    { label: '多图参考拼版', path: state.referenceSheetPngPath },
  ];
  const lines = [
    buildSemanticContext(state.document),
    '',
    `### 落盘文件（版本 ${state.revision}）`,
    ...files.map(({ label, path }) => `- ${label}：${path ?? '尚未落盘'}${path && !existsSync(path) ? '（尚未落盘）' : ''}`),
  ];
  if (state.annotatedPngStale) lines.push('- 标注图尚未反映最新画板变更，请以最新语义稿为准。');
  if (state.referenceSheetStale) lines.push('- 参考拼版尚未反映最新素材取用，请以最新参考取用清单为准。');
  if (includeImage) lines.push('- 可直接用文件读取工具查看上述已落盘的 PNG。');
  if (state.agentPromptNote) lines.push(`- AI 回写备注：${state.agentPromptNote}`);
  if (state.lastSubmittedAt) lines.push(`- 最近提交：${state.lastSubmittedAt}`);
  return { revision: state.revision, text: lines.join('\n') };
}

export function createDshRuntime(options: DshRuntimeOptions) {
  const dataDir = options.dataDir ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'atelier-board');
  const store = new StateStore(dataDir);
  const bridge = createBridgeHandler(store, options.htmlPath, {
    prefix: options.prefix ?? '/atelier-board',
    allowSameOriginFrame: true,
  });
  const tools = [
    nativeTool('open_atelier_board', '打开画板并读取当前构图或差异评审摘要。', openInput, ({ mode }) =>
      summarize(store.setMode(mode), '画板位于 DSH 左侧栏「Atelier Board」面板，用户可随时点击侧栏直接打开或编辑。')),
    nativeTool('get_board_state', '读取完整画板语义稿和落盘文件路径。', readInput, ({ includeImage = true }) =>
      readBoard(store, includeImage)),
    nativeTool('push_draft_to_board', '推送 MOSS JSON 或结构化构图草案，省略的字段沿用当前草案。', pushInput, input =>
      summarize(store.pushDraft(input))),
    nativeTool('sync_prompt_to_board', '将完整提示词与生成参数回写为画板基底，可推进评审轮次。', promptInput, input =>
      summarize(store.syncPromptFromAgent(input))),
  ];
  return { bridge, tools, close: () => bridge.close() };
}
