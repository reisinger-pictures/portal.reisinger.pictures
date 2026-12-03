import {
    createEaCorrectionDocument,
    type EaDocument,
} from './useEa';
import {readIntakeError} from './useEaDocumentIntake';

/**
 * #309: a monthly correction PDF is named after the cockpit month, zero
 * padded exactly like `EaDocumentController::correctionFilename()`. Matching
 * that name keeps the explicit upload on the same document the portal can
 * produce — never on an arbitrary uploaded monthly PDF.
 */
export function signableMonthlyDocumentName(year: number, month: number): string {
    return `Monatsbericht-${year}-${String(month).padStart(2, '0')}.pdf`;
}

/**
 * The already loaded, brand-scoped document list is enough to decide whether
 * a signable monthly document exists. `signed_at === null` is the same guard
 * the upload endpoint uses for its immutability check (#280).
 */
export function findSignableMonthlyDocument(
    documents: EaDocument[],
    year: number,
    month: number,
): EaDocument | null {
    const name = signableMonthlyDocumentName(year, month);
    return documents
        .filter((document) => document.signed_at === null && document.original_name === name)
        .sort((left, right) => right.id - left.id)[0] ?? null;
}

/**
 * Two open dialogs (or a quick close/reopen) must not create two unsigned
 * monthly documents. The promise is shared per year/month until it settles;
 * a rejected creation is removed so the user can retry.
 */
const pendingCreations = new Map<string, Promise<EaDocument>>();

/** Test-only reset: the cache lives for the lifetime of the SPA. */
export function resetSignableMonthlyDocumentCache(): void {
    pendingCreations.clear();
}

export async function ensureSignableMonthlyDocument(
    documents: EaDocument[],
    year: number,
    month: number,
): Promise<EaDocument> {
    const existing = findSignableMonthlyDocument(documents, year, month);
    if (existing !== null) return existing;

    const key = `${year}-${month}`;
    const pending = pendingCreations.get(key);
    if (pending !== undefined) return pending;

    const creation = createEaCorrectionDocument({kind: 'monthly', year, month})
        .then(({document}) => document)
        .finally(() => {
            pendingCreations.delete(key);
        });
    pendingCreations.set(key, creation);
    return creation;
}

export interface MonthlySignatureFailure {
    /** The German server message, never an aggregate "(and N more errors)". */
    message: string;
    /** Points the user at the download action of the same dialog. */
    needsSignableDownload: boolean;
}

const MARKER_REJECTIONS = ['marker_missing', 'marker_modified', 'marker_foreign', 'content_modified'];

/** German server error plus the repair hint for a wrong source PDF. */
export function readMonthlySignatureFailure(cause: unknown, fallback: string): MonthlySignatureFailure {
    const info = cause !== null && typeof cause === 'object' && 'info' in cause ? cause.info : cause;
    const reason = info !== null && typeof info === 'object' && 'reason' in info && typeof info.reason === 'string'
        ? info.reason
        : null;

    return {
        message: readIntakeError(cause, fallback),
        needsSignableDownload: reason !== null && MARKER_REJECTIONS.includes(reason),
    };
}
