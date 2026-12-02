import { describe, expect, it } from 'vitest';
import { appendSketchSample, prepareSketchPoints, describeSketchGeometry, scaleSketchStroke, simplifySketchPoints, sketchBounds } from '../sketch';
import type { BoardSketchStroke } from '../schema';

function stroke(points: BoardSketchStroke['points']): BoardSketchStroke {
  return { id: 's1', kind: 'flow', label: 'Flow', comment: 'Lead the eye', color: '#abcdef', points };
}

describe('simplifySketchPoints', () => {
  it('removes adjacent duplicates, rounds coordinates, and removes redundant points', () => {
    expect(simplifySketchPoints([[0, 0], [1e-7, 0], [1, 1], [4.04, 4.06]])).toEqual([[0, 0], [4, 4.1]]);
    expect(simplifySketchPoints([[1, 1], [1, 1]])).toEqual([[1, 1]]);
    expect(simplifySketchPoints([])).toEqual([]);
    expect(simplifySketchPoints([[0, 0], [4, 8], [10, 0]], 2)).toEqual([[0, 0], [4, 8], [10, 0]]);
  });

  it('enforces the point limit on 1000 points while preserving endpoints', () => {
    const points: BoardSketchStroke['points'] = Array.from({ length: 1000 }, (_, index) => [index, 16 * (index % 2)]);
    const simplified = simplifySketchPoints(points, 0);
    expect(simplified.length).toBeGreaterThanOrEqual(2);
    expect(simplified.length).toBeLessThanOrEqual(64);
    expect(simplified[0]).toEqual(points[0]);
    expect(simplified.at(-1)).toEqual(points.at(-1));
  });

  it('忽略非有限坐标、限制自定义点数并拒绝量化后重合的点列', () => {
    expect(simplifySketchPoints([[NaN, 2], [0, 0], [2, Infinity], [3, 4]])).toEqual([[0, 0], [3, 4]]);
    expect(simplifySketchPoints([[Infinity, 0], [0, -Infinity]])).toEqual([]);
    expect(simplifySketchPoints([[0, 0], [0.01, 0.04]])).toEqual([[0, 0]]);
    expect(prepareSketchPoints([[100, 5], [120, 5]], { width: 64, height: 64 })).toEqual([[64, 5]]);
    const many: BoardSketchStroke['points'] = Array.from({ length: 100 }, (_, x) => [x * 1e12, x % 2 ? 1e12 : 0]);
    expect(simplifySketchPoints(many, 0, 1000)).toHaveLength(64);
    expect(simplifySketchPoints(many, 0, -Infinity)).toEqual([many[0], many.at(-1)]);
  });

  it('保留小闭环的最远内部点，最多两点时优先保留不同位置', () => {
    const loop: BoardSketchStroke['points'] = [[10, 10], [11, 10], [12, 12], [10, 10]];
    expect(simplifySketchPoints(loop)).toEqual([[10, 10], [12, 12], [10, 10]]);
    expect(simplifySketchPoints(loop, 4, 2)).toEqual([[10, 10], [12, 12]]);
    expect(simplifySketchPoints([...loop.slice(0, -1), [10.3, 10]])).toContainEqual([12, 12]);
  });

  it('uniformly downsamples when repeated tolerance doubling cannot reach the point limit', () => {
    const points: BoardSketchStroke['points'] = [[0, 0], [1e12, 3e12], [2e12, 0], [3e12, 3e12], [4e12, 0]];
    expect(simplifySketchPoints(points, 1e-20, 3)).toEqual([points[0], points[2], points[4]]);
  });
});

it('跳过屏幕距离不足的采样，并反复抽稀长手势同时保留首尾', () => {
  const points: BoardSketchStroke['points'] = [[0, 0]];
  expect(appendSketchSample(points, [5, 0], 3 / 0.5)).toBe(false);
  for (let i = 1; i < 512; i++) appendSketchSample(points, [i * 6, 0], 6);
  expect(points).toHaveLength(512);
  appendSketchSample(points, [512 * 6, 0], 6);
  expect(points).toHaveLength(257);
  expect(points.slice(-2)).toEqual([[511 * 6, 0], [512 * 6, 0]]);
  for (let i = 513; i < 4000; i++) {
    appendSketchSample(points, [i * 6, 0], 6);
    expect(points.length).toBeLessThanOrEqual(512);
  }
  expect(points[0]).toEqual([0, 0]);
  expect(points.at(-1)).toEqual([3999 * 6, 0]);
});

describe('sketch geometry', () => {
  it('preserves shape when scaling across aspect ratios and clamps to the new canvas', () => {
    const original = stroke([[-20, 40], [40, 80], [500, 200]]);
    expect(scaleSketchStroke(original, { width: 200, height: 200 }, { width: 100, height: 200 }))
      .toEqual({ ...original, points: [[0, 20], [20, 40], [100, 100]] });
    expect(sketchBounds(original.points)).toEqual([-20, 40, 500, 200]);
  });

  it.each([
    { points: [[20, 20], [80, 20], [80, 80], [20, 80], [23, 24]], zh: '闭环圈选', en: 'closed loop' },
    { points: [[0, 10], [20, 0], [50, 50], [80, 100], [100, 90]], zh: 'S 型双弯曲线', en: 'S-curve' },
    { points: [[10, 20], [20, 60], [50, 80], [80, 60], [90, 20]], zh: 'C 型弧线', en: 'curved arc' },
    { points: [[10, 10], [50, 50.2], [90, 90]], zh: '近似直线', en: 'near-straight path' },
  ])('describes $en in both locales', ({ points, zh, en }) => {
    const sample = stroke(points as BoardSketchStroke['points']);
    expect(describeSketchGeometry(sample, 100, 100, 'zh')).toContain(zh);
    expect(describeSketchGeometry(sample, 100, 100, 'en')).toContain(en);
  });

  it('reports endpoint regions and bounding-box coverage', () => {
    const sample = stroke([[0, 0], [100, 40]]);
    expect(describeSketchGeometry(sample, 100, 100, 'zh')).toContain('左上 → 右侧');
    expect(describeSketchGeometry(sample, 100, 100, 'en')).toContain('top-left → center-right');
    expect(describeSketchGeometry(sample, 100, 100, 'en')).toContain('~100% width × ~40% height, ~40% area');
  });
});
