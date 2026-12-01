import {
    eaDocumentPreviewUrl,
    eaPdfEigenbelegUrl,
    type EaAsset,
    type EaPlanYear,
} from '../../../logic/useEa';

/**
 * Preview source of a Nutzungseinlage's Eigenbeleg. A receipt attached to the
 * asset master with the Eigenbeleg number wins (authenticated same-origin
 * preview). Without one, the generated Eigenbeleg PDF endpoint is the
 * documented fallback.
 */
export function eigenbelegPreviewUrl(asset: EaAsset, plan: EaPlanYear): string {
    const number = plan.eigenbeleg_no;
    const attached = number === null || number === undefined
        ? undefined
        : (asset.documents ?? []).find((document) =>
            document.receipt_no === number || document.original_name.includes(number));
    if (attached) return eaDocumentPreviewUrl(attached.id);

    const month = Number(asset.purchase_date.slice(5, 7));
    return eaPdfEigenbelegUrl(
        plan.year,
        Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1,
        number ?? asset.name,
        plan.eigenbeleg_cents ?? 0,
    );
}
