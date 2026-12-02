import { expect, it } from 'vitest';
import { LIGHT_TEMP_COLORS } from '../../core/schema';
import { facingIndicatorGeometry, horizonDragUpdate, horizonLineGeometry, moveSketchPoints,
  sketchSvgPath, sketchTipHead, vectorAppearance, vectorColors, type Point } from '../geometry';

it('倾斜视平线贯穿左右边界，灭点与透视射线共享起点', () => {
  const geometry = horizonLineGeometry({ enabled: true, y: 0.6, rollDeg: 45, vanishingPointX: 0.75 }, 200, 200);
  expect(geometry.center).toEqual([100, 120]);
  expect(geometry.start[0]).toBe(0);
  expect(geometry.start[1]).toBeCloseTo(20);
  expect(geometry.end[1]).toBeCloseTo(220);
  expect(geometry.vp).toEqual([150, 170]);
  expect(geometry.rays).toHaveLength(10);
  for (const [from, [x, y]] of geometry.rays) {
    expect(from).toEqual(geometry.vp);
    expect(x === 0 || x === 200 || y === 0 || y === 200).toBe(true);
  }
});

it('视平线拖动支持高度限制、角度吸附和沿线投影', () => {
  const horizon = { enabled: true, y: 0.5, rollDeg: 45 };
  expect(horizonDragUpdate(horizon, 'center', [0, -20], 200, 200, false).y).toBe(0.02);
  expect(horizonDragUpdate(horizon, 'right', [200, 119], 200, 200, true).rollDeg).toBe(10);
  expect(horizonDragUpdate(horizon, 'left', [0, 81], 200, 200, true).rollDeg).toBe(10);
  expect(horizonDragUpdate(horizon, 'vp', [100, 140], 200, 200, false).vanishingPointX).toBeCloseTo(0.6);
  expect(horizonDragUpdate(horizon, 'vp', [400, 400], 200, 200, false).vanishingPointX).toBe(1);
});

it('草图曲线保留端点，箭头取末段方向，平移保持形状', () => {
  const points: Point[] = [[10, 20], [20, 30], [30, 30], [40, 30]];
  expect(sketchSvgPath(points.slice(0, 2))).toBe('M 10 20 L 20 30');
  expect(sketchSvgPath(points)).toBe('M 10 20 Q 20 30 25 30 Q 30 30 40 30');
  const [left, tip, right] = sketchTipHead([...points, points[3]], 1)!;
  expect(tip).toEqual(points[3]);
  expect(left[0]).toBeCloseTo(right[0]);
  expect(left[1] + right[1]).toBeCloseTo(60);
  expect(sketchTipHead([[0, 0], [0, 0]], 1)).toBeUndefined();
  expect(moveSketchPoints(points, 100, -100, 50, 50)).toEqual([[20, 0], [30, 10], [40, 10], [50, 10]]);
});

it('主光支持色值优先级与三种光质', () => {
  const light = { kind: 'light', from: [0, 0], to: [100, 0] } as const;
  const vector = { ...light, from: [0, 0] as Point, to: [100, 0] as Point };
  const base = vectorAppearance(vector, 1);
  expect(base.color).toBe(vectorColors.light);
  const soft = vectorAppearance({ ...vector, lightTemp: 'warm', lightQuality: 'soft' }, 1);
  expect(soft.color).toBe(LIGHT_TEMP_COLORS.warm);
  expect(soft.glowWidth).toBeGreaterThan(base.glowWidth);
  expect(soft.glowOpacity).toBe(0.28);
  const hard = vectorAppearance({ ...vector, lightTemp: 'warm', lightColor: '#123abc', lightQuality: 'hard' }, 1);
  expect(hard.color).toBe('#123abc');
  expect(hard.hardAccent).toBe(true);
  expect(hard.shaftWidth).toBeGreaterThan(base.shaftWidth);
  expect(vectorAppearance({ ...vector, lightQuality: 'rim' }, 1).railOffsets).toHaveLength(2);
});

it.each([[0, 0, 8], [-90, -8, 0], [90, 8, 0], [180, 0, -8]])('朝向 %i° 与镜头罗盘一致', (yaw, x, y) => {
  const { tip, shoulders } = facingIndicatorGeometry(yaw, 10);
  expect(tip[0]).toBeCloseTo(x);
  expect(tip[1]).toBeCloseTo(y);
  expect(shoulders[0][0] * x + shoulders[0][1] * y).toBeCloseTo(0);
});
