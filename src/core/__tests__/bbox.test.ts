import { describe, expect, it } from 'vitest';
import { fitEditedBBox, moveBBox } from '../../canvas/geometry';
import { scaleBBox } from '../schema';

describe('画框编辑', () => {
  it('平移前纠正倒置坐标，触边时保持宽高', () => {
    expect(moveBBox([50, 60, 30, 20], 100, -100, 100, 80)).toEqual([80, 0, 100, 40]);
  });

  it('旧框大于画布时限制宽高，同时保留可容纳的维度', () => {
    expect(moveBBox([-30, 20, 120, 50], 10, 40, 100, 80)).toEqual([0, 50, 100, 80]);
  });

  it('缩放或手动修改坐标时规范化并钳制到画布边界', () => {
    expect(fitEditedBBox([130, 90, -20, 30], 100, 80)).toEqual([0, 30, 100, 80]);
  });

  it('拒绝零宽或钳制后零高的画框', () => {
    expect(fitEditedBBox([30, 10, 30, 50], 100, 80)).toBeUndefined();
    expect(fitEditedBBox([10, 90, 80, 100], 100, 80)).toBeUndefined();
  });
});

describe('按画布比例缩放画框', () => {
  const from = { width: 100, height: 200 };

  it('根据各轴比例保留画框相对位置', () => {
    expect(scaleBBox([10, 40, 80, 140], from, { width: 200, height: 100 })).toEqual([20, 20, 160, 70]);
  });

  it('规范化倒置框并钳制越界坐标', () => {
    expect(scaleBBox([120, 180, -10, -10], from, { width: 200, height: 100 })).toEqual([0, 0, 200, 90]);
  });

  it('缩放后至少保留一像素宽高，包括贴在右下边界的旧框', () => {
    expect(scaleBBox([99, 199, 100, 200], from, { width: 10, height: 10 })).toEqual([9, 9, 10, 10]);
    expect(scaleBBox([100, 200, 100, 200], from, { width: 1, height: 1 })).toEqual([0, 0, 1, 1]);
  });
});
