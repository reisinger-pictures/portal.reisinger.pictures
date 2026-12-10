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
/** NE-09: Vergleich ohne Groß-/Kleinschreibung und ohne Ränder. */
const normalize = (value: string): string => value.trim().toLowerCase();

/**
 * NE-09: ein Dateiname trifft die Nummer nur als geschlossenes Vorkommen
 * (umgeben von Nicht-Buchstaben/-Ziffern oder den Stringrändern), damit
 * `NE-2026-001` nicht einen Namen wie `NE-2026-0010.pdf` kapert.
 */
const filenameMatchesNumber = (originalName: string, normalizedNumber: string): boolean => {
    const name = normalize(originalName);
    let index = name.indexOf(normalizedNumber);
    while (index !== -1) {
        const before = index === 0 ? undefined : name[index - 1];
        const afterIndex = index + normalizedNumber.length;
        const after = afterIndex >= name.length ? undefined : name[afterIndex];
        const isWordChar = (character: string | undefined): boolean =>
            character !== undefined && /[a-z0-9]/.test(character);
        if (!isWordChar(before) && !isWordChar(after)) return true;
        index = name.indexOf(normalizedNumber, index + 1);
    }
    return false;
};

export function nutzungseinlageBelegPreviewUrl(asset: EaAsset, plan: EaPlanYear): string {
    const number = plan.nutzungseinlage_beleg_no;
    const normalizedNumber = number === null || number === undefined ? '' : normalize(number);
    const documents = asset.documents ?? [];
    // NE-09: ein exakter `receipt_no`-Treffer (normalisierte Gleichheit)
    // gewinnt immer vor einem Dateinamen-Treffer — unabhängig von der
    // Listenreihenfolge; der Dateiname ist nur die Fallback-Erkennung.
    const attached = normalizedNumber === ''
        ? undefined
        : documents.find((document) =>
            document.receipt_no != null
            && normalize(document.receipt_no) === normalizedNumber)
            ?? documents.find((document) => filenameMatchesNumber(document.original_name, normalizedNumber));
    if (attached) return eaDocumentPreviewUrl(attached.id);

    const month = Number(asset.purchase_date.slice(5, 7));
    return eaNutzungseinlageBelegPdfUrl(
        plan.year,
        Number.isInteger(month) && month >= 1 && month <= 12 ? month : 1,
        number ?? asset.name,
        plan.nutzungseinlage_beleg_cents ?? 0,
    );
}
