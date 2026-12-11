import {useState} from 'react';
import {t} from '@lingui/core/macro';
import {useUI} from '../ui/components/UIContext';
import {documentTooLargeMessage, isAcceptedDocumentFile} from './useDocumentDrop';
import {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES, EA_INTAKE_ACCEPT, isEaDocumentTooLarge} from './eaUpload';
import {isCalendarIsoDate, isFutureIsoDate} from './eaInputGuards';
import {
    classifyEaIntakeFile,
    revalidateEa,
    takeOverEaInvoice,
    uploadSignedMonthlyEaDocument,
    type EaCreateAssetPayload,
    type EaDocument,
    type EaIntakeDecision,
    type EaIntakeFingerprint,
    type EaIntakeSuggestions,
    type EaIntakeTakeoverResult,
    type EaSimilarDocument,
} from './useEa';

/**
 * #399/R3: the accept/size source lives in `eaUpload`; re-exported here so
 * existing importers (including the entry-edit dialog) keep their path.
 */
export {EA_DOCUMENT_ACCEPT, EA_DOCUMENT_MAX_BYTES, EA_INTAKE_ACCEPT, isEaDocumentTooLarge};

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The server's German 422 reason lives on `ApiError.info.error` (or `.message`).
 * A Laravel `validate()` response carries its German field messages in
 * `info.errors`; they win over `message`, whose aggregate text ("and N more
 * errors") is not a user-facing sentence. `info.error` keeps precedence for
 * the typed 422 answers.
 */
export function readIntakeError(cause: unknown, fallback: string): string {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (isRecord(info) && typeof info.error === 'string' && info.error.trim() !== '') return info.error;
    if (isRecord(info) && isRecord(info.errors)) {
        const messages = Object.values(info.errors)
            .flatMap((value) => (Array.isArray(value) ? value : []))
            .filter((value): value is string => typeof value === 'string' && value.trim() !== '');
        if (messages.length > 0) return messages.join(' ');
    }
    if (isRecord(info) && typeof info.message === 'string' && info.message.trim() !== '') return info.message;
    if (cause instanceof Error && cause.message.trim() !== '') return cause.message;
    return fallback;
}

/**
 * D-132/#296: a signed portal document is never booked. It is only offered for
 * the signature path when its fingerprint points at an existing unsigned EA
 * document. The hash equality is the primary anchor; the German correction
 * filename is the fallback, because the stored `sha256` covers the marked PDF
 * while the fingerprint binds the bytes in front of the marker.
 */
const SIGNATURE_FILE_NAMES: Record<string, (year: number, month: number | null) => string> = {
    monthly: (year, month) => `Monatsbericht-${year}-${String(month ?? 0).padStart(2, '0')}`,
    annual: (year) => `Jahresbericht-${year}`,
    assets: (year) => `Anlagenverzeichnis-${year}`,
    interne_ausgabe: (year, month) => `Eigenbeleg-${year}-${String(month ?? 0).padStart(2, '0')}`,
    berichtigung: (year, month) => `Berichtigung-${year}-${String(month ?? 0).padStart(2, '0')}`,
};

export function findSignedDocumentForFingerprint(
    documents: EaDocument[],
    fingerprint: EaIntakeFingerprint | null,
): EaDocument | null {
    if (fingerprint === null) return null;
    const unsigned = documents.filter((document) => document.signed_at === null);
    const hashes = [fingerprint.sha256, fingerprint.pre_marker_sha256]
        .map((value) => value.trim().toLowerCase())
        .filter((value) => value !== '');
    const byHash = unsigned.find((document) =>
        (typeof document.sha256 === 'string' && hashes.includes(document.sha256.trim().toLowerCase()))
        || (typeof document.signed_sha256 === 'string'
            && hashes.includes(document.signed_sha256.trim().toLowerCase())));
    if (byHash !== undefined) return byHash;

    const nameForKind = SIGNATURE_FILE_NAMES[fingerprint.kind];
    if (nameForKind === undefined) return null;
    const prefix = nameForKind(fingerprint.year, fingerprint.month).toLowerCase();
    return unsigned.find((document) => document.original_name.toLowerCase().startsWith(prefix)) ?? null;
}

/** jsdom has no `URL.createObjectURL`; callers then simply show no preview. */
export const createPreviewUrl = (file: File): string =>
    typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : '';

export function revokePreviewUrl(url: string): void {
    if (url !== '' && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(url);
    }
}

/**
 * #391: editable prefill for the asset/Nutzungseinlage create dialog, taken
 * from the intake preview. Every OCR value stays a suggestion the user
 * confirms or edits in the dialog — nothing is created from this alone, and
 * the printed supplier number is only ever the (optional) supplier invoice
 * number, never the asset's own Belegnummer (#384).
 */
export function assetPrefillFromIntake(
    fileName: string,
    suggestions: EaIntakeSuggestions | null,
): Partial<EaCreateAssetPayload> {
    const amountCents = suggestions?.amount_cents ?? 0;
    const date = suggestions?.date;
    const supplierInvoiceNo = suggestions?.external_receipt_no?.trim() ?? '';
    const supplier = suggestions?.supplier?.trim() ?? '';

    return {
        name: fileName.replace(/\.[^.]+$/, ''),
        ...(amountCents > 0 ? {cost_cents: amountCents} : {}),
        ...(date !== null && date !== undefined && isCalendarIsoDate(date)
            ? {purchase_date: date}
            : {}),
        ...(supplierInvoiceNo !== '' ? {supplier_invoice_no: supplierInvoiceNo.slice(0, 64)} : {}),
        ...(supplier !== '' ? {supplier} : {}),
    };
}

export interface EaIntakePreviewPayload {
    file: File;
    previewUrl: string;
    decision: EaIntakeDecision;
    /** OCR values are advisory only and never a booking source. */
    suggestions: EaIntakeSuggestions | null;
    reason: string | null;
    reasonCode: string | null;
    fingerprint: EaIntakeFingerprint | null;
    /** Null means there is no unsigned EA document this signature can be uploaded to. */
    signedDocumentId: number | null;
    /** #403: brand-scoped similar existing documents from classify; empty when none. */
    similarDocuments?: EaSimilarDocument[];
}

export interface EaDocumentIntakeOptions {
    documents: EaDocument[];
    onPreview: (payload: EaIntakePreviewPayload) => void;
    onBooked?: (result: EaIntakeTakeoverResult) => void;
    /** #398: a signed monthly PDF was auto-uploaded as a document (no booking). */
    onDocumentUploaded?: () => void;
}

type ShowToast = (type: 'success' | 'error' | 'info', text: string) => void;

/**
 * Module-level so the hook itself stays compiler-friendly: try/catch and
 * try/finally belong outside component and hook bodies. Returns the German
 * error to show, or `null` when the file was routed without a failure.
 */
async function routeEaIntakeFile(
    file: File,
    documents: EaDocument[],
    showToast: ShowToast,
    onPreview: EaDocumentIntakeOptions['onPreview'],
    onBooked: EaDocumentIntakeOptions['onBooked'],
    onDocumentUploaded: EaDocumentIntakeOptions['onDocumentUploaded'],
): Promise<string | null> {
    try {
        const decision = await classifyEaIntakeFile(file);
        if (decision.kind === 'manual_invoice') {
            // #456: das Rechnungsdatum steht in der Klassifikations-Antwort
            // (`date`). Liegt es in der Zukunft, würde die Übernahme erst am
            // Server mit 422 scheitern — hier wird sie vorab blockiert statt
            // geroutet. Die API bleibt die Autorität für alle übrigen Fälle.
            if (isFutureIsoDate(decision.date)) {
                const invoiceNumber = decision.invoice_number;
                const message = t`Die Rechnung ${invoiceNumber} kann nicht übernommen werden: Das Datum darf nicht in der Zukunft liegen.`;
                showToast('error', message);
                return message;
            }
            try {
                const result = await takeOverEaInvoice(file);
                const invoiceNumber = result.invoice_number;
                showToast('success', result.status === 'booked'
                    ? t`Die Rechnung ${invoiceNumber} wurde als Einnahme gebucht.`
                    : t`Die Rechnung ${invoiceNumber} war bereits gebucht. Es wurde nichts geändert.`);
                onBooked?.(result);
                await revalidateEa().catch(() => undefined);
            } catch (cause) {
                const message = readIntakeError(cause, t`Die Rechnung konnte nicht übernommen werden.`);
                showToast('error', message);
                return message;
            }
            return null;
        }

        // #398: a signed standard monthly PDF without a marker is uploaded
        // automatically into its detected month — a document only, never a
        // booking. The monthly-signed endpoint re-checks signature, text
        // binding, month state and brand server-side before it writes.
        //
        // #403: weak hits (`requires_choice: false`, the adjacent-month
        // amount hint) never block the auto-upload; the success feedback
        // names the similar file instead. Any hit requiring a choice opens
        // the duplicate preview below without uploading — a monthly
        // statement is the signed proof itself, booking linkage
        // ("Bestehende verwenden") does not apply, so that preview only
        // offers uploading the new file anyway or cancelling.
        let monthlyFallbackReason: string | null = null;
        if (decision.kind === 'signed_monthly'
            && !decision.similar_documents.some((similar) => similar.requires_choice)) {
            try {
                await uploadSignedMonthlyEaDocument({year: decision.year, month: decision.month, file});
                const documentName = decision.document_name;
                const monthLabel = `${String(decision.month).padStart(2, '0')}/${decision.year}`;
                const successMessage = t`Die signierte Monatsbericht-PDF ${documentName} für ${monthLabel} wurde hochgeladen.`;
                const similarName = decision.similar_documents[0]?.original_name;
                showToast('success', similarName === undefined
                    ? successMessage
                    : `${successMessage} ${t`Hinweis: Die ähnliche Datei ${similarName} ist bereits vorhanden.`}`);
                onDocumentUploaded?.();
                await revalidateEa().catch(() => undefined);
                return null;
            } catch (cause) {
                const message = readIntakeError(cause, t`Die signierte Monatsbericht-PDF konnte nicht hochgeladen werden.`);
                showToast('error', message);
                monthlyFallbackReason = message;
                // Owner #398: a rejected auto-upload leaves nothing behind;
                // the file continues through the normal preview flow.
            }
        }

        const suggestions = decision.kind === 'preview' ? (decision.suggestions ?? null) : null;
        const reason = monthlyFallbackReason ?? ('reason' in decision ? (decision.reason ?? null) : null);
        const reasonCode = decision.kind === 'preview' ? (decision.reason_code ?? null) : null;
        const similarDocuments = decision.kind === 'preview'
            ? (decision.similar_documents ?? [])
            : decision.kind === 'signed_monthly'
                ? decision.similar_documents
                : [];
        const fingerprint = decision.kind === 'signed_document' ? decision.fingerprint : null;
        const signedDocument = findSignedDocumentForFingerprint(documents, fingerprint);
        onPreview({
            file,
            previewUrl: createPreviewUrl(file),
            decision,
            suggestions,
            reason,
            reasonCode,
            fingerprint,
            signedDocumentId: signedDocument?.id ?? null,
            similarDocuments,
        });
        return null;
    } catch (cause) {
        const message = readIntakeError(cause, t`Die Datei konnte nicht eingestuft werden.`);
        showToast('error', message);
        return message;
    }
}

/**
 * #290/#296/#398: one file in, one decision. A marked manual invoice is taken
 * over by the server (and only then revalidated); a signed standard monthly
 * PDF without a marker auto-uploads as a document into its detected month
 * unless a similar hit requires a choice (#403), in which case it opens the
 * preview dialog without a write; every other file does the same.
 * `cancel` only clears local state.
 */
export function useEaDocumentIntake({documents, onPreview, onBooked, onDocumentUploaded}: EaDocumentIntakeOptions) {
    const {showToast} = useUI();
    const [isClassifying, setIsClassifying] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const start = async (file: File): Promise<void> => {
        if (isClassifying) return;
        if (!isAcceptedDocumentFile(file, EA_DOCUMENT_ACCEPT)) {
            const message = t`Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.`;
            setError(message);
            showToast('error', message);
            return;
        }
        if (isEaDocumentTooLarge(file)) {
            const message = documentTooLargeMessage(EA_DOCUMENT_MAX_BYTES);
            setError(message);
            showToast('error', message);
            return;
        }

        setIsClassifying(true);
        setError(null);
        const message = await routeEaIntakeFile(file, documents, showToast, onPreview, onBooked, onDocumentUploaded);
        setError(message);
        setIsClassifying(false);
    };

    const cancel = (): void => {
        setError(null);
        setIsClassifying(false);
    };

    return {isClassifying, error, start, cancel};
}
