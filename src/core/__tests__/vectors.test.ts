import { describe, expect, it } from 'vitest';
import {
  clampPoint, createInitialDocument, describeVectorDirection, scaleVector,
  type AtelierBoardDocument, type BoardVector,
} from '../schema';
import { buildCompactSubmissionSummary, buildSemanticContext } from '../semantic-lens';

const vector: BoardVector = {
  id: 'vector-1', kind: 'direction', label: '手势指向', comment: '手伸向画面前方',
  from: [160, 80], to: [840, 420], depthHint: 'toward-camera',
};

describe('构图矢量方向与缩放', () => {
  it('描述起止位置、对角线跨度和冲向镜头的透视', () => {
    expect(describeVectorDirection(vector, 1000, 500)).toBe(
      '从画面偏左上指向偏右下（斜向右下，跨度约 68%），纵深倾向：冲向镜头（近大远小）',
    );
  });

  it.each<[BoardVector['to'], string]>([
    [[750, 500], '向右'], [[750, 750], '斜向右下'], [[500, 750], '向下'], [[250, 750], '斜向左下'],
    [[250, 500], '向左'], [[250, 250], '斜向左上'], [[500, 250], '向上'], [[750, 250], '斜向右上'],
  ])('终点为 %j 时描述为%s', (to, direction) => {
    const description = describeVectorDirection({ ...vector, from: [500, 500], to, depthHint: 'neutral' }, 1000, 1000);
    expect(description).toContain(`（${direction}，跨度约 `);
    expect(description).not.toContain('纵深倾向');
  });

  it('描述远离镜头的透视并识别重合端点', () => {
    expect(describeVectorDirection({ ...vector, to: vector.from, depthHint: 'away-from-camera' }, 1000, 500))
      .toContain('跨度约 0%），纵深倾向：远离镜头（向深处延伸）');
  });

  it('按新画幅映射两端点、钳制越界坐标并保留箭头属性', () => {
    expect(clampPoint([-8, 520], 1000, 500)).toEqual([0, 500]);
    expect(scaleVector(vector, { width: 1000, height: 500 }, { width: 500, height: 1000 }))
      .toEqual({ ...vector, from: [80, 160], to: [420, 840] });
    expect(vector.from).toEqual([160, 80]);
  });
});

describe('矢量箭头语义稿', () => {
  it.each<[AtelierBoardDocument['mode'], AtelierBoardDocument['outputIntent']]>([
    ['draft', 'spatial-discussion'], ['draft', 'moss-layout-json'], ['critique', 'spatial-discussion'],
  ])('在 %s / %s 中用标注图编号列出箭头', (mode, outputIntent) => {
    const doc = createInitialDocument();
    doc.mode = mode;
    doc.outputIntent = outputIntent;
    doc.vectors = [vector, { ...vector, id: 'vector-2', kind: 'gaze', label: '视线落点', depthHint: undefined }];

    const markdown = buildSemanticContext(doc);
    expect(markdown).toContain('### 光影、视线与物体指向（矢量箭头，对应标注图 V1/V2…）');
    expect(markdown).toContain('V1 [物体指向] 手势指向');
    expect(markdown).toContain('V2 [视线 / 朝向] 视线落点');
    expect(markdown).toContain('方向：');
    expect(markdown).toContain('起止坐标：`[160, 80]` → `[840, 420]`');
    expect(markdown).toContain('说明：手伸向画面前方');

    const summary = buildCompactSubmissionSummary(doc);
    expect(summary).toContain('- V1 [物体指向] 手势指向');
    expect(summary).toContain('- V2 [视线 / 朝向] 视线落点');
  });

  it('无箭头时省略矢量章节', () => {
    const doc = createInitialDocument();
    expect(buildSemanticContext(doc)).not.toContain('光影、视线与物体指向');
    expect(buildCompactSubmissionSummary(doc)).not.toContain('- V1');
  });
});
