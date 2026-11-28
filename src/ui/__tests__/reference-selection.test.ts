import { describe, expect, it } from 'vitest';
import type { CritiqueItem, ReferenceAsset } from '../../core/schema';
import {
  applyReferenceGesture, changeReferenceTarget, createReferenceEditor, deleteReferenceSelection,
  referenceEditorSelection, selectWholeImage, setReferenceRole, setReferenceVisibility,
  updateReferenceBox,
} from '../reference-selection';

const asset: ReferenceAsset = {
  id: 'asset-a', code: 'A', name: '山景', imageDataUrl: 'data:image/png;base64,AA==',
  naturalWidth: 200, naturalHeight: 100,
};

describe('源图多对象裁选', () => {
  it('从当前评审模式打开后用 FIX 工具连续裁出多个默认自定义项', () => {
    let state = createReferenceEditor(asset, 'critique');
    expect(state.tool).toBe('fix');
    expect(state.boxes).toEqual([]);

    state = applyReferenceGesture(state, { type: 'draw-box', kind: 'fix', start: [80, 60] }, [20, 10], 200, 100);
    state = applyReferenceGesture(state, { type: 'draw-box', kind: 'add', start: [100, 20] }, [170, 80], 200, 100);
    expect(referenceEditorSelection(state)).toMatchObject({
      targetMode: 'critique',
      boxes: [
        { kind: 'fix', role: 'none', cropBbox: [20, 10, 80, 60], visible: true },
        { kind: 'add', role: 'none', cropBbox: [100, 20, 170, 80], visible: true },
      ],
    });
    expect(state.selected).toEqual({ type: 'box', id: state.boxes[1].id });
  });

  it('切换目标时保留已有裁选范围及说明并转换工具与框类型', () => {
    let state = selectWholeImage(createReferenceEditor(asset, 'draft'), asset);
    const id = state.boxes[0].id;
    state = updateReferenceBox(state, id, { label: ' 山间云层 ', caption: ' 保留雾气 ' });
    state = changeReferenceTarget(state, 'critique');
    expect(state.tool).toBe('add');
    expect(state.selected).toEqual({ type: 'box', id });
    expect(referenceEditorSelection(state)).toMatchObject({
      targetMode: 'critique',
      boxes: [{ kind: 'add', cropBbox: [0, 0, 200, 100], label: '山间云层', caption: '保留雾气' }],
    });
    expect(changeReferenceTarget(state, 'draft').boxes[0].kind).toBe('region');
  });

  it('只在用户未手动调整显隐时跟随维度默认值', () => {
    let state = selectWholeImage(createReferenceEditor(asset, 'draft'), asset);
    const id = state.boxes[0].id;
    state = setReferenceRole(state, id, 'lighting');
    expect(state.boxes[0].visible).toBe(false);
    state = setReferenceRole(state, id, 'none');
    expect(state.boxes[0].visible).toBe(true);
    state = setReferenceVisibility(state, id, true);
    expect(setReferenceRole(state, id, 'style').boxes[0].visible).toBe(true);
  });

  it('拖动裁选框和向右缩放手柄时将坐标限制在源图范围内', () => {
    let state = applyReferenceGesture(createReferenceEditor(asset, 'draft'),
      { type: 'draw-box', kind: 'region', start: [30, 10] }, [90, 40], 200, 100);
    state = applyReferenceGesture(state, { type: 'edit-box', box: state.boxes[0], start: [40, 20] }, [10, 0], 200, 100);
    expect(state.boxes[0].cropBbox).toEqual([0, 0, 60, 30]);
    state = applyReferenceGesture(state,
      { type: 'edit-box', box: state.boxes[0], handle: 3, start: [60, 15] }, [250, 30], 200, 100);
    expect(state.boxes[0].cropBbox).toEqual([0, 0, 200, 30]);
    expect(deleteReferenceSelection(state).boxes).toEqual([]);
  });

  it('支持多根源图箭头，编辑端点和删除只影响当前选中箭头', () => {
    let state = createReferenceEditor(asset, 'draft');
    state = applyReferenceGesture(state, { type: 'draw-vector', kind: 'light', start: [10, 10] }, [30, 20], 200, 100);
    state = applyReferenceGesture(state, { type: 'draw-vector', kind: 'direction', start: [120, 10] }, [150, 40], 200, 100);
    let vector = state.vectors[1];
    state = applyReferenceGesture(state, { type: 'edit-vector', vector, start: [130, 20] }, [175, 35], 200, 100);
    vector = state.vectors[1];
    expect(vector).toMatchObject({ from: [165, 25], to: [195, 55] });
    state = applyReferenceGesture(state, { type: 'edit-vector', vector, endpoint: 'to', start: [195, 55] }, [210, 60], 200, 100);
    expect(referenceEditorSelection(state).sourceVectors).toEqual([
      { kind: 'light', from: [10, 10], to: [30, 20] },
      { kind: 'direction', from: [165, 25], to: [200, 60] },
    ]);
    expect(deleteReferenceSelection(state).vectors).toHaveLength(1);
  });

  it('重新裁选评审项时锁定目标和唯一框，保留既有说明及箭头', () => {
    const item: CritiqueItem = {
      id: 'item', op: 'move', label: '山体', comment: '向右移', status: 'open', actualBbox: [30, 40, 60, 70],
      reference: {
        assetId: asset.id, role: 'none', opacity: 0.8, visible: false, cropBbox: [2, 5, 45, 43],
        sourceVector: { kind: 'gaze', from: [8, 10], to: [40, 12] },
      },
    };
    let state = createReferenceEditor(asset, 'draft', { targetMode: 'critique', item });
    expect(state.tool).toBe('select');
    expect(referenceEditorSelection(state)).toMatchObject({
      targetMode: 'critique',
      boxes: [{ kind: 'move', label: '山体', caption: '向右移', visible: false, cropBbox: [2, 5, 45, 43] }],
      sourceVectors: [{ kind: 'gaze', from: [8, 10], to: [40, 12] }],
    });
    state = changeReferenceTarget(state, 'draft');
    state = deleteReferenceSelection(state);
    state = applyReferenceGesture(state, { type: 'draw-box', kind: 'fix', start: [5, 10] }, [55, 50], 200, 100);
    expect(referenceEditorSelection(state)).toMatchObject({
      targetMode: 'critique',
      boxes: [{ kind: 'fix', label: '山体', caption: '向右移', visible: false, cropBbox: [5, 10, 55, 50] }],
    });
    expect(selectWholeImage(state, asset).boxes[0].cropBbox).toEqual([0, 0, 200, 100]);
  });

  it('从整图关联创建贴片时预载整图和已有评审意见', () => {
    const state = createReferenceEditor(asset, 'critique', {
      targetMode: 'critique',
      item: { id: 'item', op: 'lock', label: '山体', comment: '保留轮廓', status: 'open',
        actualBbox: [30, 40, 60, 70], referenceAssetId: asset.id },
    });
    expect(referenceEditorSelection(state).boxes).toMatchObject([
      { kind: 'lock', label: '山体', caption: '保留轮廓', role: 'none', visible: true, cropBbox: [0, 0, 200, 100] },
    ]);
  });
});
