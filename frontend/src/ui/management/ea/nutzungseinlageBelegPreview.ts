import {
    eaDocumentPreviewUrl,
    eaNutzungseinlageBelegPdfUrl,
    type EaAsset,
    type EaPlanYear,
} from '../../../logic/useEa';

/**
 * Preview source of a Nutzungseinlage's Beleg der Nutzungseinlage. A receipt attached to the
 * asset master with the Beleg der Nutzungseinlage number wins (authenticated same-origin
 * preview). Without one, the generated Beleg der Nutzungseinlage PDF endpoint is the
 * documented fallback. D-131 keeps this kind-A endpoint distinct from the monthly
 * interneAusgabe PDF used for kind B.
 */
export function nutzungseinlageBelegPreviewUrl(asset: EaAsset, plan: EaPlanYear): string {
    const number = plan.nutzungseinlage_beleg_no;
    const attached = number === null || number === undefined
        ? undefined
        : (asset.documents ?? []).find((document) =>
            document.receipt_no === number || document.original_name.includes(number));
    if (attached) return eaDocumentPreviewUrl(attached.id);

    const month = Number(asset.purchase_date.slice(5, 7));
    return eaNutzungseinlageBelegPdfUrl(
        plan.year,
        Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1,
        number ?? asset.name,
        plan.nutzungseinlage_beleg_cents ?? 0,
    );
}
