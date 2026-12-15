import { translateCore } from '../src/i18n/registry';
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
  if (typeof schema !== 'object' || schema === null || Object.getPrototypeOf(schema) !== Object.prototype) {
    throw new Error(pathLabel + translateCore(locale, 'bridge.schemaObject'));
  }

  const source = schema as Record<string, unknown>;
  for (const keyword of ['$ref', '$dynamicRef', 'anyOf', 'allOf', 'oneOf', 'not', 'patternProperties', 'prefixItems',
    'if', 'then', 'else', 'dependencies', 'dependentRequired', 'dependentSchemas', 'propertyNames', 'contains',
    'additionalItems', 'unevaluatedProperties', 'unevaluatedItems']) {
    if (Object.hasOwn(source, keyword)) throw new Error(pathLabel + translateCore(locale, 'bridge.schemaKeyword') + keyword);
  }
  if (Array.isArray(source.type) || (Object.hasOwn(source, 'additionalProperties') && typeof source.additionalProperties !== 'boolean')) {
    throw new Error(pathLabel + translateCore(locale, 'bridge.schemaType'));
  }
  const result: Record<string, unknown> = {};
  for (const key of dshSchemaKeywords) {
    if (source[key] !== undefined) result[key] = source[key];
  }
  const constraints = [
    ['minItems', 'bridge.minItems'], ['maxItems', 'bridge.maxItems'], ['minLength', 'bridge.minLength'],
    ['minimum', 'bridge.minimum'], ['maximum', 'bridge.maximum'], ['exclusiveMinimum', 'bridge.exclusiveMinimum'],
  ] as const;
  let description = typeof result.description === 'string' ? result.description : '';
  for (const [key, format] of constraints) {
    const value = source[key];
    if (typeof value !== 'number') continue;
    const hint = translateCore(locale, format, value);
    if (!description.includes(hint)) description += (description ? ' ' : '') + hint + translateCore(locale, 'bridge.period');
  }
  if (description) result.description = description;
  if (source.type === 'object') {
    result.additionalProperties = false;
    result.properties = Object.fromEntries(Object.entries(source.properties ?? {}).map(
      ([name, property]) => [name, toDshJsonSchema(property, pathLabel + '.' + name, locale)],
    ));
  }
  if (source.items !== undefined) result.items = toDshJsonSchema(source.items, pathLabel + '[]', locale);
  if (Object.keys(result).length === 0) throw new Error(pathLabel + translateCore(locale, 'bridge.schemaEmpty'));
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
        const locale = getLocale();
        const paths = parsed.error.issues.map(issue => issue.path.join('.') || (translateCore(locale, 'bridge.request')));
        throw new Error(translateCore(locale, 'bridge.invalidArguments', paths.join(translateCore(locale, 'bridge.separator'))));
      }
      return run(parsed.data);
    },
  };
}

function summarize(state: BoardState, note?: string): ToolOutput {
  const locale = resolveBoardLocale(state.document.locale);
  const t = translator(locale);
  const { critique } = state.document;
  const context = buildSemanticContext(state.document);
  const summary = context.length > 12_000
    ? `${context.slice(0, 12_000)}\n\n${translateCore(locale, 'bridge.more')}`
    : context;
  return {
    revision: state.revision,
    text: [
      translateCore(locale, 'bridge.revision', state.revision),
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
  const files = [
    { label: translateCore(locale, 'bridge.project'), path: store.statePath },
    { label: translateCore(locale, 'bridge.semantic'), path: store.contextPath },
    { label: translateCore(locale, 'bridge.moss'), path: store.mossPath,
      missing: isMossLayout(state.document) ? translateCore(locale, 'bridge.missingMoss') : undefined },
    { label: translateCore(locale, 'bridge.regional'), path: store.regionalPath },
    ...(isRegionalLayout(state.document) && existsSync(store.comfyWorkflowPath)
      ? [{ label: translateCore(locale, 'bridge.workflow'), path: store.comfyWorkflowPath }] : []),
    { label: translateCore(locale, 'bridge.annotated'), path: state.annotatedPngPath },
    { label: translateCore(locale, 'bridge.target'), path: state.targetImagePath },
    { label: translateCore(locale, 'bridge.collage'), path: state.referenceSheetPngPath },
    ...(state.sketchControlPngPath ? [{
      label: translateCore(locale, 'bridge.sketchControl'), path: state.sketchControlPngPath,
    }] : []),
    ...(state.maskControlPngPath ? [{
      label: translateCore(locale, 'bridge.maskControl'), path: state.maskControlPngPath,
    }] : []),
  ];
  const lines = [
    buildSemanticContext(state.document),
    '',
    translator(locale)('layoutRevision', layoutRevision),
    '',
    `### ${translateCore(locale, 'bridge.saved', state.revision)}`,
    ...files.map(({ label, path, missing }) => `- ${label}${translateCore(locale, 'bridge.colon')}${path ?? translateCore(locale, 'bridge.unsaved')}${path && !existsSync(path) ? missing ?? translateCore(locale, 'bridge.missing') : ''}`),
  ];
  if (state.annotatedPngStale) lines.push(translateCore(locale, 'bridge.staleImage'));
  if (state.referenceSheetStale) lines.push(translateCore(locale, 'bridge.staleCollage'));
  if (state.sketchControlPngStale) lines.push(translateCore(locale, 'bridge.staleSketch'));
  if (state.maskControlPngStale) lines.push(translateCore(locale, 'bridge.staleMask'));
  if (includeImage) lines.push(translateCore(locale, 'bridge.readFiles'));
  if (state.agentPromptNote) lines.push(`${translateCore(locale, 'bridge.noteLine')}${state.agentPromptNote}`);
  if (state.lastSubmittedAt) lines.push(`${translateCore(locale, 'bridge.submittedLine')}${state.lastSubmittedAt}`);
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
      return summarize(state, translateCore(resolveBoardLocale(state.document.locale), 'bridge.openPanel'));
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
