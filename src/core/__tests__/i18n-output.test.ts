import { expect, it } from 'vitest';
import { compileMossLayout } from '../moss-compiler';
import { compileRegionalLayout } from '../regional-compiler';
import { createInitialDocument, type AtelierBoardDocument, type CritiqueStrategy } from '../schema';
import { buildCompactBoardSummary, buildSemanticContext } from '../semantic-lens';

function englishBoard(): AtelierBoardDocument {
  const doc = createInitialDocument(undefined, 'en');
  doc.draftElements = [{
    id: 'subject', kind: 'subject', label: 'Hiker', caption: 'A hiker looking down the ridge',
    bbox: [0, 0, 384, 256], zIndex: 0, locked: true,
    reference: {
      assetId: 'A', role: 'character', cropBbox: [0, 0, 200, 200], opacity: 1, visible: true,
      sourceVector: { kind: 'gaze', from: [0, 0], to: [200, 200] },
    },
  }];
  doc.vectors = [{ id: 'light', kind: 'light', label: '', comment: '', from: [0, 0], to: [1500, 1000], depthHint: 'toward-camera' }];
  doc.references = ['A', 'B'].map(code => ({
    id: code, code, name: `${code}.png`, naturalWidth: 200, naturalHeight: 200, imageDataUrl: '',
  }));
  return doc;
}

it.each([
  ['spatial-discussion', 'Draft Layout', 'Locked Elements (LOCK)'],
  ['moss-layout-json', 'MOSS JSON Layout Draft', 'Compiled Single-Line MOSS JSON'],
  ['regional-area', 'Regional Area / ComfyUI', 'ConditioningSetArea'],
] as const)('renders English semantic context for %s', (intent, heading, detail) => {
  const doc = englishBoard();
  doc.outputIntent = intent;
  const markdown = buildSemanticContext(doc);
  for (const text of [
    heading, detail, 'top-left', 'V1 [Key Light]', 'to bottom-right', 'toward camera', 'Asset Usage',
    'Ref A', 'Ref B', 'Character / Subject', 'Source image arrow (Gaze)', 'No linked layers',
  ]) expect(markdown).toContain(text);
  expect(markdown).not.toMatch(/\p{Script=Han}/u);
  expect(buildSemanticContext(doc, 'zh')).toMatch(/\p{Script=Han}/u);
  const compact = buildCompactBoardSummary(doc);
  expect(compact).toContain('Ref A(Character)');
  expect(compact).toContain('get_board_state');
  expect(compact).not.toMatch(/\p{Script=Han}/u);
});

it.each([
  ['incremental', 'Incremental Edit', 'revise the base prompt'],
  ['reference-remix', 'Reference Remix', 'composition and mood reference'],
  ['iterative-restore', 'Iterative Restore', 'compare the **original target**'],
] as const)('renders English feedback and guidance for %s', (strategy: CritiqueStrategy, label, guidance) => {
  const doc = englishBoard();
  doc.mode = 'critique';
  doc.critique = {
    round: 2, strategy, targetImageName: 'target.png', imageName: 'render.png',
    globalNote: 'The subject feels too close.',
    sourceContext: { source: 'comfyui-png', positivePrompt: 'Alpine poster', negativePrompt: 'fog', model: 'moss' },
    items: [{
      id: 'move', op: 'move', status: 'open', label: 'Hiker', comment: 'Move down and right',
      actualBbox: [0, 0, 384, 256], targetBbox: [384, 256, 768, 512],
    }],
  };
  const markdown = buildSemanticContext(doc);
  for (const text of [
    'Critique & Diff · Round 2', label, guidance, 'Original Positive Prompt', 'Original Negative Prompt',
    'Generation settings', 'Target position', '384 px right', 'sync_prompt_to_board',
  ]) expect(markdown).toContain(text);
  expect(markdown).not.toMatch(/\p{Script=Han}/u);
  expect(buildCompactBoardSummary(doc)).not.toMatch(/\p{Script=Han}/u);
});

it('localizes MOSS and Regional Area diagnostics without changing the payloads', () => {
  const doc = englishBoard();
  doc.canvas.width = 1537;
  const moss = compileMossLayout(doc);
  const regional = compileRegionalLayout(doc);
  expect(moss.issues[0].message).toContain('must be a positive multiple of 16');
  expect(regional.issues[0].message).toContain('align to 8 pixels');
  expect([...moss.issues, ...regional.issues].map(issue => issue.message).join(' ')).not.toMatch(/\p{Script=Han}/u);
  expect(compileMossLayout(doc, 'zh').finalPayload).toEqual(moss.finalPayload);
  expect(compileRegionalLayout(doc, 'zh').payload).toEqual(regional.payload);
  expect(compileMossLayout(doc, 'zh').issues[0].message).toMatch(/\p{Script=Han}/u);
  expect(compileRegionalLayout(doc, 'zh').issues[0].message).toMatch(/\p{Script=Han}/u);
});
