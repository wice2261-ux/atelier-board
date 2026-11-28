import { draftOrder, openItems, referenceSourceVectors, type AtelierBoardDocument, type BoardMode, type ReferenceClipBinding } from './schema';

function sheetClips(entries: { reference?: ReferenceClipBinding }[], scope: BoardMode) {
  return entries.flatMap(({ reference }, index) => {
    if (!reference) return [];
    const { assetId, role, cropBbox, visible } = reference;
    return [{ number: index + 1, scope, reference: { assetId, role, cropBbox, visible, sourceVectors: referenceSourceVectors(reference) } }];
  });
}

export function referenceSheetInputs(doc: AtelierBoardDocument) {
  const items = openItems(doc);
  const clips = [...sheetClips(draftOrder(doc), 'draft'), ...sheetClips(items, 'critique')];
  const critiqueAssetIds = [...new Set(items.flatMap(({ reference, referenceAssetId }) =>
    reference || referenceAssetId === undefined ? [] : [referenceAssetId]))].sort();
  const assets = [...(doc.references ?? [])].sort((a, b) => a.code.localeCompare(b.code));
  return { assets, clips, critiqueAssetIds };
}
