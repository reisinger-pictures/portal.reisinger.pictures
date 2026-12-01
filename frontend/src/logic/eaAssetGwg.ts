import type { EaAsset } from './useEa';

/**
 * D-93 / EUE-051: the GWG hint is a depreciation-method hint, valid only in
 * the acquisition year and only for a business asset below the limit.
 * Nutzungseinlage assets are always depreciated linearly, so they never get the hint.
 *
 * All money values are whole cents; the limit comes from the reference API.
 */
export function gwgEligible(asset: EaAsset, year: number, limitCents: number): boolean {
    // D-128: Grund und Boden wird nicht abgeschrieben, auch nicht als GWG.
    if (asset.asset_kind === 'land') {
        return false;
    }

    if (asset.scope === 'nutzungseinlage' || asset.is_nutzungseinlage === true) {
        return false;
    }

    if (Number(asset.purchase_date.slice(0, 4)) !== year) {
        return false;
    }

    return asset.cost_cents < limitCents;
}
