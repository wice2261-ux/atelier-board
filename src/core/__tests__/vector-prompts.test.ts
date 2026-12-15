import { describe, expect, it } from 'vitest';
import { createInitialDocument, type BoardVector, type DraftElement } from '../schema';
import { buildSemanticContext } from '../semantic-lens';
import { compileVectorPromptCues } from '../vector-prompts';

function anchor(elementId: string): NonNullable<BoardVector['fromAnchor']> {
  return { elementId, relX: 0.5, relY: 0.5 };
}

function arrow(overrides: Partial<BoardVector> = {}): BoardVector {
  return { id: 'v1', kind: 'light', label: '', comment: '', from: [40, 60], to: [700, 60], ...overrides };
}

function board() {
  const doc = createInitialDocument(undefined, 'en');
  doc.canvas = { width: 1000, height: 600, gridMultiple: 16 };
  const source: DraftElement = {
    id: 'lamp', kind: 'foreground', label: ' Lamp ', caption: '', bbox: [0, 0, 80, 120], locked: false, zIndex: 1,
  };
  doc.draftElements = [
    { ...source, id: 'subject', kind: 'subject', label: 'Traveler', bbox: [620, 0, 780, 120], zIndex: 2 },
    source,
  ];
  return doc;
}

describe('矢量提示词编译', () => {
  it('将无锚点光线编译成全局提示，并清理重复备注与 Markdown 标记', () => {
    const doc = board();
    doc.vectors = [arrow({
      lightTemp: 'warm', lightQuality: 'hard', lightColor: '#FFC080', label: ' **Sunbeam** ', comment: ' `Sunbeam` ',
    })];

    const result = compileVectorPromptCues(doc);
    expect(result).toMatchObject({ byElementId: {}, injectedCount: 1 });
    expect(result.global).toHaveLength(1);
    expect(result.global[0]).toMatch(/warm gold hard light from top-left toward right.*#FFC080.*Sunbeam/i);
    expect(result.global[0].match(/Sunbeam/g)).toHaveLength(1);
    expect(result.global[0]).not.toMatch(/\*\*|`|#1\b/);
  });

  it('跨图层光线分别注入投射与受光提示，只计为一条矢量', () => {
    const doc = board();
    doc.vectors = [arrow({ fromAnchor: anchor('lamp'), toAnchor: anchor('subject'), lightQuality: 'rim' })];

    const result = compileVectorPromptCues(doc);
    expect(result.global).toEqual([]);
    expect(result.injectedCount).toBe(1);
    expect(result.byElementId.lamp[0]).toMatch(/casting rim light toward Traveler/);
    expect(result.byElementId.subject[0]).toMatch(/lit by rim light from Lamp/);
  });

  it('隐藏参考图层后仍以画板原有编号区分同名图层', () => {
    const doc = board();
    doc.outputIntent = 'regional-area';
    const [subject, lamp] = doc.draftElements;
    subject.label = 'Lamp';
    doc.draftElements.push({
      ...lamp, id: 'hidden', zIndex: 0,
      reference: { assetId: 'asset', role: 'lighting', opacity: 1, cropBbox: [0, 0, 80, 120], visible: false },
    });
    doc.vectors = [arrow({ fromAnchor: anchor('lamp'), toAnchor: anchor('subject') })];

    expect(compileVectorPromptCues(doc).byElementId).toMatchObject({
      lamp: [expect.stringContaining('toward Lamp 3')],
      subject: [expect.stringContaining('from Lamp 2')],
    });
    expect(buildSemanticContext(doc)).toMatch(/#2 Lamp[\s\S]*#3 Lamp/);
  });

  it('保留作为标签子串的独立备注', () => {
    const doc = board();
    doc.vectors = [arrow({ label: 'train', comment: 'rain' })];
    expect(compileVectorPromptCues(doc).global).toEqual([expect.stringMatching(/, train, rain$/)]);
  });

  it.each([
    { fromAnchor: anchor('lamp') },
    { toAnchor: anchor('lamp') },
    { fromAnchor: anchor('lamp'), toAnchor: anchor('lamp') },
  ])('单一可见锚点只为所属区域生成一条光线提示', anchors => {
    const doc = board();
    doc.vectors = [arrow({ ...anchors, lightTemp: 'auto', lightQuality: 'auto', comment: 'illuminated face' })];

    const result = compileVectorPromptCues(doc);
    expect(result.global).toEqual([]);
    expect(result.byElementId.lamp).toEqual([expect.stringMatching(/^key light .*illuminated face$/)]);
    expect(result.byElementId.lamp[0]).not.toMatch(/auto|casting|lit by/i);
  });

  it('忽略隐藏参考图层锚点，并为无标签的可见图层使用当地语言的类型名', () => {
    const doc = board();
    const [subject, lamp] = doc.draftElements;
    lamp.reference = { assetId: 'asset', role: 'lighting', opacity: 1, cropBbox: [0, 0, 80, 120], visible: false };
    subject.label = '  ';
    doc.vectors = [
      arrow({ fromAnchor: anchor('lamp'), toAnchor: anchor('subject'), lightTemp: 'warm', lightQuality: 'hard' }),
      arrow({ id: 'v2', fromAnchor: anchor('lamp'), comment: '窗光' }),
      arrow({ id: 'v3', kind: 'gaze', fromAnchor: anchor('subject'), toAnchor: anchor('subject') }),
    ];
    const result = compileVectorPromptCues(doc, 'zh');
    expect(result.byElementId.lamp).toBeUndefined();
    expect(result.byElementId.subject).toEqual([expect.stringContaining('暖金硬光'), expect.stringContaining('视线朝右')]);
    expect(result.byElementId.subject.join(' ')).not.toContain('Lamp');
    expect(result.global).toEqual([expect.stringContaining('窗光')]);

    lamp.reference.visible = true;
    expect(compileVectorPromptCues(doc, 'zh').byElementId.lamp[0]).toContain('向主体投射');
  });

  it.each([
    { facingYaw: 0, withFacing: true },
    { facingYaw: undefined, withFacing: false },
  ])('将有目标的视线归到发出视线的图层，并区分独立的身体朝向（$facingYaw）', ({ facingYaw, withFacing }) => {
    const doc = board();
    doc.draftElements[0].facingYaw = facingYaw;
    doc.vectors = [arrow({
      kind: 'gaze', from: [700, 60], to: [40, 60], fromAnchor: anchor('subject'), toAnchor: anchor('lamp'),
      label: 'quick glance', comment: 'looking over shoulder',
    })];

    const { byElementId, global } = compileVectorPromptCues(doc);
    expect(byElementId.subject[0]).toMatch(/gaze toward Lamp.*left.*quick glance.*looking over shoulder/);
    expect(byElementId.subject[0].includes('distinct from body orientation')).toBe(withFacing);
    expect(byElementId.lamp).toBeUndefined();
    expect(global).toEqual([]);
    expect(compileVectorPromptCues(doc, 'zh').byElementId.subject[0].includes('与身体朝向区分')).toBe(withFacing);
  });

  it('将仅有终点锚点的视线归到被注视的图层，并将无锚点视线归到全局', () => {
    const doc = board();
    doc.vectors = [arrow({ kind: 'gaze', toAnchor: anchor('subject') }), arrow({ id: 'v2', kind: 'gaze' })];

    const result = compileVectorPromptCues(doc);
    expect(result.byElementId.subject).toEqual([expect.stringMatching(/gaze target.*right/)]);
    expect(result.global).toEqual([expect.stringMatching(/gaze directed right/)]);
  });

  it('将动作指向归到可见起点或终点，保留相对图层和非中性纵深', () => {
    const doc = board();
    doc.vectors = [
      arrow({ kind: 'direction', fromAnchor: anchor('lamp'), toAnchor: anchor('subject'), depthHint: 'toward-camera' }),
      arrow({ id: 'v2', kind: 'direction', toAnchor: anchor('subject'), depthHint: 'away-from-camera', label: 'Long coat' }),
      arrow({ id: 'v3', kind: 'direction', depthHint: 'neutral' }),
    ];

    const result = compileVectorPromptCues(doc);
    expect(result.byElementId.lamp).toEqual([expect.stringMatching(/motion toward Traveler.*toward camera.*foreshortened/)]);
    expect(result.byElementId.subject).toEqual([expect.stringMatching(/motion directed right.*receding away from camera.*Long coat/)]);
    expect(result.global).toEqual(['motion directed right']);
    expect(compileVectorPromptCues(doc, 'zh').byElementId.lamp[0]).toContain('冲向镜头');
  });

  it('按区分别去重并保留矢量顺序，跳过退化箭头', () => {
    const doc = board();
    const first = arrow({ kind: 'direction', label: 'first' });
    doc.vectors = [
      first, arrow({ ...first, id: 'v2', toAnchor: anchor('subject') }),
      arrow({ ...first, id: 'v3', label: 'second' }), arrow({ ...first, id: 'v4' }),
      arrow({ ...first, id: 'v5', to: first.from, label: 'degenerate' }),
    ];

    const result = compileVectorPromptCues(doc);
    expect(result.global).toEqual([expect.stringContaining('first'), expect.stringContaining('second')]);
    expect(result.byElementId.subject).toEqual([result.global[0]]);
    expect(result.injectedCount).toBe(3);
  });
});

it('韩语主光包含位置、色温和方向', () => {
  const doc = createInitialDocument(undefined, 'ko');
  doc.vectors = [arrow({ lightTemp: 'warm' })];
  expect(JSON.stringify(compileVectorPromptCues(doc))).toContain('화면 왼쪽 위에서 오른쪽 방향으로 비추는 따뜻한 금빛 주광');
});
