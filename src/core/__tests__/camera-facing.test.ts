import { describe, expect, it } from 'vitest';
import {
  createInitialDocument, describeFacingYaw, facingYawShortLabel, isValidFacingYaw, normalizeFacingYaw,
  type DraftElement,
} from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

const subject: DraftElement = {
  id: 'subject', kind: 'subject', label: 'Subject', caption: '', bbox: [100, 100, 300, 300],
  zIndex: 0, locked: false, facingYaw: -135,
};

describe('摄影与视觉语言语义', () => {
  it.each(['spatial-discussion', 'moss-layout-json', 'regional-area', 'critique'] as const)(
    '在 %s 顶部标明对焦对象、视平线、荷兰角与单点灭点',
    mode => {
      const doc = createInitialDocument();
      doc.draftElements = [{ ...subject, id: 'lamp', label: 'Streetlamp', zIndex: 1 }, subject];
      if (mode === 'critique') doc.mode = mode;
      else doc.outputIntent = mode;
      doc.camera = {
        shotSize: 'wide', angle: 'low-angle', lens: 'standard', dof: 'shallow',
        focusElementId: subject.id, horizon: { enabled: true, y: 0.75, rollDeg: -12, vanishingPointX: 0.25 },
      };
      const en = buildSemanticContext(doc, 'en');
      expect(en).toContain('Focus: #1 Subject');
      expect(en).toContain('Horizon: 75% down');
      expect(en).toContain('upward tilt');
      expect(en).toContain('Dutch angle: -12°');
      expect(en).toContain('One-point vanishing point: 25% from the left');
      expect(buildSemanticContext(doc, 'zh')).toContain('对焦：#1 Subject');
    },
  );

  it('默认摄影选项、隐藏视平线与无效对焦不改变语义稿', () => {
    const doc = createInitialDocument();
    const original = buildSemanticContext(doc);
    doc.camera = {
      shotSize: 'auto', angle: 'auto', lens: 'auto', dof: 'auto', focusElementId: 'missing',
      horizon: { enabled: false, y: 0.25 },
    };
    expect(buildSemanticContext(doc)).toBe(original);
  });

  it.each(['zh', 'en'] as const)('在 %s 语义稿中区分背身回眸、双端锚定与主光属性', locale => {
    const doc = createInitialDocument();
    doc.draftElements = [subject, { ...subject, id: 'lamp', label: 'Streetlamp', zIndex: 1, facingYaw: undefined }];
    doc.vectors = [{
      id: 'gaze', kind: 'gaze', label: '', comment: '', from: [150, 150], to: [300, 150],
      fromAnchor: { elementId: 'subject', relX: 0.25, relY: 0.25 },
      toAnchor: { elementId: 'lamp', relX: 1, relY: 0.25 },
    }, {
      id: 'light', kind: 'light', label: '', comment: '', from: [300, 150], to: [150, 150],
      lightTemp: 'warm', lightQuality: 'soft', lightColor: '#FFC080',
    }];
    const output = buildSemanticContext(doc, locale);
    expect(output).toContain(locale === 'en' ? 'three-quarter back view angled left (~135°)' : '斜背影');
    expect(output).toContain(locale === 'en' ? 'Anchored: #1 Subject → #2 Streetlamp' : '绑定关系：#1 Subject → #2 Streetlamp');
    expect(output).toContain(locale === 'en' ? 'looking back' : '回眸');
    expect(output).toContain(locale === 'en' ? 'Light character' : '光色与光质');
    expect(output).toContain('#FFC080');
  });

  it('为未解决的评审项输出期望朝向和锚点编号', () => {
    const doc = createInitialDocument();
    doc.mode = 'critique';
    const open = { id: 'open', label: 'Open', op: 'fix', status: 'open', actualBbox: subject.bbox, comment: '', targetFacingYaw: 0 } as const;
    doc.critique.items = [{ ...open, id: 'resolved', status: 'resolved' }, open];
    doc.vectors = [{
      id: 'gaze', kind: 'gaze', label: '', comment: '', from: [150, 150], to: [300, 150],
      toAnchor: { elementId: 'open', relX: 1, relY: 0.25 },
      fromAnchor: { elementId: 'resolved', relX: 0.25, relY: 0.25 },
    }];
    expect(buildSemanticContext(doc, 'en')).toContain('Target facing: front view, facing camera directly (0°)');
    expect(buildSemanticContext(doc, 'en')).toContain('Anchored: Start → #1 Open');
    expect(buildSemanticContext(doc, 'zh')).toContain('期望朝向：正对镜头');
  });

  it.each(['zh', 'en'] as const)('在 %s 语义稿中标明参考贴片两轴翻转和源图箭头方向', locale => {
    const doc = createInitialDocument();
    doc.references = [{
      id: 'reference', code: 'A', name: 'Portrait', imageDataUrl: '', naturalWidth: 100, naturalHeight: 100,
    }];
    doc.draftElements = [{ ...subject, reference: {
      assetId: 'reference', role: 'character', cropBbox: [0, 0, 100, 100], opacity: 1, visible: true,
      flipX: true, flipY: true, sourceVectors: [{ kind: 'gaze', from: [10, 10], to: [80, 20] }],
    } }];
    const markdown = buildSemanticContext(doc, locale);
    expect(markdown).toContain(locale === 'en' ? 'Flipped H · Flipped V' : '水平镜像 · 垂直翻转');
    expect(markdown).toContain(locale === 'en' ? 'left/right and top/bottom are reversed' : '左右及上下相反');
    expect(markdown).toContain(locale === 'en' ? 'arrows follow the original image direction' : '源图箭头按原图方向计');
  });

  it.each(['zh', 'en'] as const)('在 %s 完整语义稿和紧凑摘要中使用同一草图编号', locale => {
    const doc = createInitialDocument();
    doc.sketches = [{ id: 'flow', kind: 'flow', label: 'Ribbon', comment: 'Guide the eye', points: [[20, 20], [600, 400]] }];
    const output = buildSemanticContext(doc, locale);
    expect(output).toContain(locale === 'en' ? '### Freehand Sketches & Flow Curves' : '### 构图草图与动线');
    expect(output).toContain(locale === 'en' ? 'S1 [Flow Curve] Ribbon' : 'S1 [引导动线] Ribbon');
    expect(output).toContain('Guide the eye');
    expect(buildCompactSubmissionSummary(doc, locale)).toContain(locale === 'en' ? 'S1 [Flow Curve] Ribbon' : 'S1 [引导动线] Ribbon');
  });
});

describe('主体水平朝向', () => {
  it.each([
    [0, '正对镜头', 'front view, facing camera directly (0°)', '正面', 'Front'],
    [-25, '微微侧身朝左（约 25°）', 'slightly angled left (~25°), mostly front-facing', '左25°', '25° L'],
    [25, '微微侧身朝右（约 25°）', 'slightly angled right (~25°), mostly front-facing', '右25°', '25° R'],
    [-45, '经典 3/4 侧面朝左（约 45°）', 'three-quarter view facing left (~45°)', '左45°', '45° L'],
    [45, '经典 3/4 侧面朝右（约 45°）', 'three-quarter view facing right (~45°)', '右45°', '45° R'],
    [-90, '正侧面朝左（约 90°）', 'side profile facing left (~90°)', '左侧90°', '90° L'],
    [90, '正侧面朝右（约 90°）', 'side profile facing right (~90°)', '右侧90°', '90° R'],
    [-135, '斜背影朝左（约 135°）', 'three-quarter back view angled left (~135°)', '左背135°', '135° L'],
    [135, '斜背影朝右（约 135°）', 'three-quarter back view angled right (~135°)', '右背135°', '135° R'],
    [-180, '纯背影（180°）', 'full back view, facing away from camera (180°)', '背影', 'Back'],
    [180, '纯背影（180°）', 'full back view, facing away from camera (180°)', '背影', 'Back'],
  ] as const)('用双语描述 %s° 并生成角标', (yaw, zh, en, shortZh, shortEn) => {
    expect(describeFacingYaw(yaw, 'zh')).toBe(zh);
    expect(describeFacingYaw(yaw, 'en')).toBe(en);
    expect(facingYawShortLabel(yaw, 'zh')).toBe(shortZh);
    expect(facingYawShortLabel(yaw, 'en')).toBe(shortEn);
  });

  it.each([
    [12, 'front view', 'slightly angled'],
    [33, 'slightly angled', 'three-quarter view'],
    [66, 'three-quarter view', 'side profile'],
    [113, 'side profile', 'three-quarter back view'],
    [156, 'three-quarter back view', 'full back view'],
  ] as const)('在 %s° 包含下一档的下界', (threshold, before, after) => {
    for (const sign of [-1, 1]) {
      expect(describeFacingYaw((threshold - 0.1) * sign, 'en')).toContain(before);
      expect(describeFacingYaw(threshold * sign, 'en')).toContain(after);
    }
  });

  it('校验可导入的范围并将任意有限角归一化至一位小数', () => {
    expect(isValidFacingYaw(-180)).toBe(true);
    expect(isValidFacingYaw(180)).toBe(true);
    for (const input of [-181, 181, NaN, Infinity, '0']) expect(isValidFacingYaw(input)).toBe(false);
    expect(normalizeFacingYaw(undefined)).toBeUndefined();
    expect(normalizeFacingYaw(Infinity)).toBeUndefined();
    expect(normalizeFacingYaw(-0)).toBe(0);
    expect(normalizeFacingYaw(-180)).toBe(180);
    expect(normalizeFacingYaw(-179.99)).toBe(180);
    expect(normalizeFacingYaw(335.24)).toBe(-24.8);
  });
});
