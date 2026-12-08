import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { resolveBoardLocale, type BoardLocale } from '../src/core/schema';
import { buildSemanticContext } from '../src/core/semantic-lens';
import { translator } from '../src/i18n';
import { createBridgeHandler } from './local-bridge';
import { agentPromptInput, draftInput, getBoardStateDescription, isMossLayout, isRegionalLayout, openBoardDescription, pushDraftDescription, StateStore, syncPromptDescription, type BoardState } from './state-store';

interface DshRuntimeOptions {
  htmlPath: string;
  dataDir?: string;
  prefix?: string;
}

const openInput = z.strictObject({ mode: z.enum(['draft', 'critique']).optional().describe('Mode to open. Omit to keep the current mode.') });
const readInput = z.strictObject({ includeImage: z.boolean().optional().describe('List saved PNGs with a hint for reading them. Defaults to true.') });
const pushInput = draftInput.strict();
const promptInput = agentPromptInput.strict();
const toolOutput = z.strictObject({ revision: z.number().int().nonnegative(), text: z.string() });
type ToolOutput = z.infer<typeof toolOutput>;

const dshSchemaKeywords = ['type', 'required', 'enum', 'const', 'description', 'title'] as const;

export function toDshJsonSchema(schema: unknown, pathLabel: string, locale: BoardLocale = 'zh'): Record<string, unknown> {
  const t = (zh: string, en: string) => locale === 'en' ? en : zh;
  if (typeof schema !== 'object' || schema === null || Object.getPrototypeOf(schema) !== Object.prototype) {
    throw new Error(pathLabel + t('：DSH 工具 JSON Schema 节点必须是普通对象', ': DSH JSON Schema node must be a plain object'));
  }

  const source = schema as Record<string, unknown>;
  for (const keyword of ['$ref', '$dynamicRef', 'anyOf', 'allOf', 'oneOf', 'not', 'patternProperties', 'prefixItems',
    'if', 'then', 'else', 'dependencies', 'dependentRequired', 'dependentSchemas', 'propertyNames', 'contains',
    'additionalItems', 'unevaluatedProperties', 'unevaluatedItems']) {
    if (Object.hasOwn(source, keyword)) throw new Error(pathLabel + t('：DSH 不支持 JSON Schema 关键字 ', ': DSH does not support JSON Schema keyword ') + keyword);
  }
  if (Array.isArray(source.type) || (Object.hasOwn(source, 'additionalProperties') && typeof source.additionalProperties !== 'boolean')) {
    throw new Error(pathLabel + t('：DSH 不支持此类型或附加属性结构', ': DSH does not support this type or additionalProperties structure'));
  }
  const result: Record<string, unknown> = {};
  for (const key of dshSchemaKeywords) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  const constraints = [
    ['minItems', t('至少 %s 项', 'At least %s item(s)')], ['maxItems', t('最多 %s 项', 'At most %s item(s)')], ['minLength', t('至少 %s 个字符', 'At least %s character(s)')],
    ['minimum', t('最小值 %s', 'Minimum: %s')], ['maximum', t('最大值 %s', 'Maximum: %s')], ['exclusiveMinimum', t('须大于 %s', 'Must be greater than %s')],
  ] as const;
  let description = typeof result.description === 'string' ? result.description : '';
  for (const [key, format] of constraints) {
    const value = source[key];
    if (typeof value !== 'number') continue;
    const hint = format.replace('%s', String(value));
    if (!description.includes(hint)) description += (description ? ' ' : '') + hint + t('。', '.');
  }
  if (description) result.description = description;
  if (source.type === 'object') {
    result.additionalProperties = false;
    result.properties = Object.fromEntries(Object.entries(source.properties ?? {}).map(
      ([name, property]) => [name, toDshJsonSchema(property, pathLabel + '.' + name, locale)],
    ));
  }
  if (source.items !== undefined) result.items = toDshJsonSchema(source.items, pathLabel + '[]', locale);
  if (Object.keys(result).length === 0) throw new Error(pathLabel + t('：DSH 工具 JSON Schema 节点为空', ': DSH JSON Schema node is empty'));
  return result;
}

function nativeTool<S extends z.ZodType>(
  name: string,
  description: string,
  input: S,
  run: (args: z.output<S>) => ToolOutput,
  getLocale: () => BoardLocale,
) {
  return {
    name,
    description,
    parameters: toDshJsonSchema(z.toJSONSchema(input, { io: 'input', target: 'draft-7' }), name + '.parameters', 'en'),
    timeoutMs: 60_000,
    output: {
      schema: toDshJsonSchema(z.toJSONSchema(toolOutput, { target: 'draft-7' }), name + '.output', 'en'),
      render: (_args: unknown, result: ToolOutput) => [{ type: 'text' as const, text: result.text }],
    },
    async execute(args: unknown) {
      const parsed = input.safeParse(args);
      if (!parsed.success) {
        const english = getLocale() === 'en';
        const paths = parsed.error.issues.map(issue => issue.path.join('.') || (english ? 'request' : '请求'));
        throw new Error(english ? `Invalid board tool arguments: ${paths.join(', ')}` : `画板工具参数无效：${paths.join('、')}`);
      }
      return run(parsed.data);
    },
  };
}

function summarize(state: BoardState, note?: string): ToolOutput {
  const locale = resolveBoardLocale(state.document.locale);
  const english = locale === 'en';
  const t = translator(locale);
  const { critique } = state.document;
  const context = buildSemanticContext(state.document);
  const summary = context.length > 12_000
    ? `${context.slice(0, 12_000)}\n\n${english ? '…Call get_board_state for the full semantic context.' : '…完整语义稿可通过 get_board_state 获取。'}`
    : context;
  return {
    revision: state.revision,
    text: [
      english ? `Board revision ${state.revision}` : `画板版本 ${state.revision}`,
      t('layoutRevision', state.layoutRevision ?? 0),
      summary,
      critique.sourceContext?.basedOnOlderLayout && t('stalePromptLayout'),
      critique.suggestions?.length && critique.suggestionsMeta?.basedOnOlderLayout
        && t(critique.suggestionsMeta.basedOnLayout ? 'staleSuggestionsLayout' : 'staleSuggestionsLayoutWithoutPreview'),
      note,
    ].filter(Boolean).join('\n\n'),
  };
}

function readBoard(store: StateStore, includeImage: boolean): ToolOutput {
  const state = store.state;
  const layoutRevision = store.markAgentReadLayout(state.layoutRevision ?? 0);
  const locale = resolveBoardLocale(state.document.locale);
  const english = locale === 'en';
  const t = (zh: string, en: string) => english ? en : zh;
  const files = [
    { label: t('工程状态', 'Board project state'), path: store.statePath },
    { label: t('语义稿', 'Semantic context'), path: store.contextPath },
    { label: t('MOSS 单行 JSON', 'MOSS single-line JSON'), path: store.mossPath,
      missing: isMossLayout(state.document) ? t('（尚未落盘，请查看 MOSS 校验结果）', ' (not written, see MOSS validation)') : undefined },
    { label: t('通用区域 JSON', 'Regional Area JSON'), path: store.regionalPath },
    ...(isRegionalLayout(state.document) && existsSync(store.comfyWorkflowPath)
      ? [{ label: t('ComfyUI 原生区域工作流', 'Native ComfyUI Regional Workflow'), path: store.comfyWorkflowPath }] : []),
    { label: t('标注图', 'Annotated image'), path: state.annotatedPngPath },
    { label: t('复原目标图', 'Restoration target image'), path: state.targetImagePath },
    { label: t('多图参考拼版', 'Reference collage'), path: state.referenceSheetPngPath },
    ...(state.sketchControlPngPath ? [{
      label: t('纯净草图控制图（ControlNet）', 'Clean sketch control map (ControlNet)'), path: state.sketchControlPngPath,
    }] : []),
    ...(state.maskControlPngPath ? [{
      label: t('纯净遮罩图（Inpaint / Regional Mask）', 'Clean mask map (Inpaint / Regional Mask)'), path: state.maskControlPngPath,
    }] : []),
  ];
  const lines = [
    buildSemanticContext(state.document),
    '',
    translator(locale)('layoutRevision', layoutRevision),
    '',
    `### ${t(`落盘文件（版本 ${state.revision}）`, `Saved files (revision ${state.revision})`)}`,
    ...files.map(({ label, path, missing }) => `- ${label}${t('：', ': ')}${path ?? t('尚未落盘', 'not written')}${path && !existsSync(path) ? missing ?? t('（尚未落盘）', ' (not written)') : ''}`),
  ];
  if (state.annotatedPngStale) lines.push(t('- 标注图尚未反映最新画板变更，请以最新语义稿为准。', '- The annotated image is out of date. Use the latest semantic context.'));
  if (state.referenceSheetStale) lines.push(t('- 参考拼版尚未反映最新素材取用，请以最新参考取用清单为准。', '- The reference collage is out of date. Use the current reference checklist.'));
  if (state.sketchControlPngStale) lines.push(t('- 纯净草图控制图已过时。', '- The clean sketch control map is out of date.'));
  if (state.maskControlPngStale) lines.push(t('- 纯净遮罩图已过时。', '- The clean mask map is out of date.'));
  if (includeImage) lines.push(t('- 可直接用文件读取工具查看上述已落盘的 PNG。', '- Use a file-reading tool to view the PNGs saved at the paths above.'));
  if (state.agentPromptNote) lines.push(`${t('- AI 回写备注：', '- AI revision note: ')}${state.agentPromptNote}`);
  if (state.lastSubmittedAt) lines.push(`${t('- 最近提交：', '- Last submitted: ')}${state.lastSubmittedAt}`);
  return { revision: state.revision, text: lines.join('\n') };
}

export function createDshRuntime(options: DshRuntimeOptions) {
  const dataDir = options.dataDir ?? join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'atelier-board');
  const store = new StateStore(dataDir);
  const bridge = createBridgeHandler(store, options.htmlPath, {
    prefix: options.prefix ?? '/atelier-board',
    allowSameOriginFrame: true,
  });
  const getLocale = () => resolveBoardLocale(store.state.document.locale);
  const tools = [
    nativeTool('open_atelier_board', openBoardDescription, openInput, ({ mode }) => {
      const state = store.setMode(mode);
      store.markAgentReadLayout(state.layoutRevision ?? 0);
      return summarize(state, resolveBoardLocale(state.document.locale) === 'en'
        ? 'Open or edit the board from the Atelier Board panel in the DSH sidebar.'
        : '画板位于 DSH 左侧栏「Atelier Board」面板，用户可随时点击侧栏直接打开或编辑。');
    }, getLocale),
    nativeTool('get_board_state', getBoardStateDescription, readInput, ({ includeImage = true }) =>
      readBoard(store, includeImage), getLocale),
    nativeTool('push_draft_to_board', pushDraftDescription, pushInput, input =>
      summarize(store.pushDraft(input)), getLocale),
    nativeTool('sync_prompt_to_board', syncPromptDescription, promptInput, input =>
      summarize(store.syncPromptFromAgent(input)), getLocale),
  ];
  return { bridge, tools, close: () => bridge.close() };
}
