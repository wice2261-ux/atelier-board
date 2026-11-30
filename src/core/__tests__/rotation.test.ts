import { describe, expect, it } from 'vitest';
import { computeDragRotation, fitCanvasBBox, handleOffsets, moveFreeBBox, resizeRotatedBox, rotatePoint } from '../../canvas/geometry';
import { compileMossLayout } from '../moss-compiler';
import { compileRegionalLayout } from '../regional-compiler';
import { buildSemanticContext, describeRotation } from '../semantic-lens';
import { createInitialDocument, isValidRotation, normalizeRotation, rotatedBBoxBounds, type BBoxXYXY } from '../schema';

const box: BBoxXYXY = [40, 60, 80, 80];

describe('box rotation', () => {
  it('normalizes finite angles and rejects invalid stored values', () => {
    expect([undefined, -0, 1e-7, NaN, Infinity, -180, 225, -450].map(normalizeRotation))
      .toEqual([0, 0, 0, 0, 0, 180, -135, -90]);
    expect([-180, 180, 15.5].every(isValidRotation)).toBe(true);
    expect([181, '12', null, NaN, Infinity].some(isValidRotation)).toBe(false);
  });

  it('computes the axis-aligned bounds of rotated corners', () => {
    expect(rotatedBBoxBounds([80, 80, 40, 60], 0)).toEqual(box);
    expect(rotatedBBoxBounds(box, 90)).toEqual([50, 50, 70, 90]);
    const reach = 15 * Math.SQRT2;
    rotatedBBoxBounds(box, 45).forEach((value, i) => {
      expect(value).toBeCloseTo([60 - reach, 70 - reach, 60 + reach, 70 + reach][i], 10);
    });
    const dx = 10 * Math.sqrt(3) + 5;
    const dy = 10 + 5 * Math.sqrt(3);
    rotatedBBoxBounds(box, -30).forEach((value, i) => {
      expect(value).toBeCloseTo([60 - dx, 70 - dy, 60 + dx, 70 + dy][i], 10);
    });
  });

  it('moves freely until the center reaches the canvas edges', () => {
    expect(moveFreeBBox(box, -50, 25, 100, 100)).toEqual([-10, 85, 30, 105]);
    expect(moveFreeBBox(box, -80, 90, 100, 100)).toEqual([-20, 90, 20, 110]);
  });

  it('accepts out-of-canvas coordinates only for ordered boxes with an in-canvas center', () => {
    expect(fitCanvasBBox([-20, 60, 20, 110], 100, 100)).toEqual([-20, 60, 20, 110]);
    expect(fitCanvasBBox([-30, 60, 20, 110], 100, 100)).toBeUndefined();
    expect(fitCanvasBBox([20, 60, -20, 110], 100, 100)).toBeUndefined();
    expect(fitCanvasBBox([0, 0, Infinity, 20], 100, 100)).toBeUndefined();
  });

  it.each([45, 90])('preserves opposite world anchors for all eight handles at %s°', (rotation) => {
    handleOffsets.forEach(([hx, hy], handle) => {
      const oppositeWorld = ([left, top, right, bottom]: BBoxXYXY) => rotatePoint(
        [left + (1 - hx) * (right - left), top + (1 - hy) * (bottom - top)],
        [(left + right) / 2, (top + bottom) / 2],
        rotation,
      );
      const anchor = oppositeWorld(box);
      const next = resizeRotatedBox(box, rotation, handle, 13, -8, 200, 200, v => v);
      const nextAnchor = oppositeWorld(next);
      expect(nextAnchor[0]).toBeCloseTo(anchor[0], 10);
      expect(nextAnchor[1]).toBeCloseTo(anchor[1], 10);
      expect(next).not.toEqual(box);
    });
  });

  it('adds the clockwise drag angle and snaps to 15° when requested', () => {
    expect(computeDragRotation([0, 0], [1, 0], [2, 1], 7, false)).toBe(34);
    expect(computeDragRotation([0, 0], [1, 0], [2, 1], 7, true)).toBe(30);
    expect(computeDragRotation([0, 0], [1, 0], [0, 1], 150, false)).toBe(-120);
  });

  it('keeps the local dimensions positive and clamps only the center during resize', () => {
    expect(resizeRotatedBox(box, 0, 3, -100, 0, 100, 100)).toEqual([40, 60, 41, 80]);
    expect(resizeRotatedBox(box, 0, 3, 100, 0, 100, 100)).toEqual([30, 60, 170, 80]);
  });
});

function rotatedDocument(rotation: number, bbox: BBoxXYXY) {
  const doc = createInitialDocument();
  doc.canvas = { width: 128, height: 128, gridMultiple: 16 };
  doc.summary.caption = 'A composition';
  doc.draftElements = [{ id: 'accent', kind: 'foreground', label: 'Accent', caption: 'A branch', bbox, rotation, zIndex: 1, locked: false }];
  return doc;
}

describe('rotated layout compilation and semantics', () => {
  it.each(['en', 'zh'] as const)('compiles the clipped bounding rectangle and warns in %s', (locale) => {
    const doc = rotatedDocument(90, [-10, 20, 30, 68]);
    const moss = compileMossLayout(doc, locale);
    const regional = compileRegionalLayout(doc, locale);
    for (const compiled of [moss, regional]) {
      expect(compiled.valid).toBe(true);
      expect(compiled.issues).toEqual([expect.objectContaining({
        level: 'warning', elementId: 'accent', message: expect.stringContaining(locale === 'en' ? 'rotated 90°' : '旋转了 90°'),
      })]);
    }
    expect(moss.draftPayload.items[0].bbox).toEqual([0, 24, 34, 64]);
    expect(moss.finalPayload.items[0].bbox).toEqual([-40, -64, 0, -30]);
    expect(regional.payload?.regions[0]).toMatchObject({
      rotation_deg: 90,
      bbox_xyxy_norm: [0, 0.1875, 0.2656, 0.5],
      area_px_8: { x: 0, y: 24, width: 40, height: 40 },
    });
    doc.draftElements[0].rotation = 25.24;
    expect(compileRegionalLayout(doc, locale).payload?.regions[0].rotation_deg).toBe(25.2);
  });

  it('rejects a fully off-canvas rotated frame and a partly off-canvas unrotated frame', () => {
    const offCanvas = rotatedDocument(45, [-90, -90, -50, -50]);
    const horizontal = rotatedDocument(0, [-10, 20, 30, 60]);
    for (const doc of [offCanvas, horizontal]) {
      for (const result of [compileMossLayout(doc), compileRegionalLayout(doc)]) {
        expect(result.valid).toBe(false);
        expect(result.issues).toEqual(expect.arrayContaining([expect.objectContaining({ level: 'error', elementId: 'accent' })]));
      }
    }
  });

  it.each(['spatial-discussion', 'moss-layout-json', 'regional-area'] as const)('describes rotation and clipped coverage for %s', (intent) => {
    const doc = rotatedDocument(-30, [-20, 0, 20, 40]);
    doc.outputIntent = intent;
    const english = buildSemanticContext(doc, 'en');
    expect(english).toContain('tilted counter-clockwise 30° (diagonal tilt)');
    expect(english).toContain('extends past canvas edge');
    expect(english).toContain('~21% width');
    const chinese = buildSemanticContext(doc, 'zh');
    expect(chinese).toContain('逆时针倾斜 30°（对角斜构图）');
    expect(chinese).toContain('部分延伸出画幅');
    expect(describeRotation(0, 'en')).toBe('');
  });

  it('describes a straightening move in both languages', () => {
    const doc = rotatedDocument(0, box);
    doc.mode = 'critique';
    doc.critique.items = [{
      id: 'move', op: 'move', actualBbox: [-10, 20, 30, 60], targetBbox: box,
      actualRotation: 15, targetRotation: 0, status: 'open', label: 'Accent', comment: '',
    }];
    const english = buildSemanticContext(doc, 'en');
    expect(english).toContain('tilted clockwise 15°');
    expect(english).toContain('extends past canvas edge');
    expect(english).toContain('Rotation: +15° → 0° (straightened)');
    const chinese = buildSemanticContext(doc, 'zh');
    expect(chinese).toContain('顺时针倾斜 15°');
    expect(chinese).toContain('部分延伸出画幅');
    expect(chinese).toContain('旋转调整：+15° → 0°（摆正）');
  });
});
