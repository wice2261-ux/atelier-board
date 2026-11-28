import { describe, expect, it } from 'vitest';
import { placeBadge } from '../../canvas/geometry';

const canvas = { width: 200, height: 120 };

describe('外置徽章定位', () => {
  it('在框顶上方留出四像素，并与框左侧对齐', () => {
    expect(placeBadge([20, 45, 80, 70], 60, 22, [], canvas)).toEqual({ x: 20, y: 19, width: 60, height: 22 });
  });

  it('贴顶时翻到框下方', () => {
    expect(placeBadge([20, 5, 80, 45], 60, 22, [], canvas).y).toBe(49);
  });

  it('在画布左右边缘约束徽章', () => {
    expect(placeBadge([170, 45, 200, 70], 60, 22, [], canvas).x).toBe(140);
    expect(placeBadge([-10, 45, 80, 70], 60, 22, [], canvas).x).toBe(0);
  });

  it('上下空间均不足时回退到框内顶边', () => {
    expect(placeBadge([20, 0, 80, 120], 60, 22, [], canvas).y).toBe(4);
  });

  it('碰撞时优先在同一行水平错开', () => {
    const used = [{ x: 20, y: 19, width: 60, height: 22 }];
    expect(placeBadge([20, 45, 80, 70], 60, 22, used, canvas)).toMatchObject({ x: 84, y: 19 });
  });

  it('顶边接近且两个框贴底时，徽章均在画布内且互不重叠', () => {
    const bounds = { width: 1024, height: 1536 };
    const used: Parameters<typeof placeBadge>[3] = [];
    const first = placeBadge([144, 112, 880, 1536], 640, 52, used, bounds, 8);
    const second = placeBadge([144, 128, 880, 1536], 640, 52, used, bounds, 8);
    for (const badge of [first, second]) {
      expect(badge.x).toBeGreaterThanOrEqual(0);
      expect(badge.y).toBeGreaterThanOrEqual(0);
      expect(badge.x + badge.width).toBeLessThanOrEqual(bounds.width);
      expect(badge.y + badge.height).toBeLessThanOrEqual(bounds.height);
    }
    expect(first.x + first.width <= second.x || second.x + second.width <= first.x
      || first.y + first.height <= second.y || second.y + second.height <= first.y).toBe(true);
  });
});
