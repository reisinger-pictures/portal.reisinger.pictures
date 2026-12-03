import {useState} from 'react';
import {t} from '@lingui/core/macro';
import {useUI} from '../ui/components/UIContext';
import {documentTooLargeMessage} from './useDocumentDrop';
import {
    classifyEaIntakeFile,
    revalidateEa,
    takeOverEaInvoice,
    type EaDocument,
    type EaIntakeDecision,
    type EaIntakeFingerprint,
    type EaIntakeSuggestions,
    type EaIntakeTakeoverResult,
} from './useEa';

/** Genau die Typen, die der Backend-Validator `mimes:pdf,png,jpeg` zulässt. */
export const EA_INTAKE_ACCEPT = 'application/pdf,image/png,image/jpeg';
/** Serverseitig `max:10240` KiB — vor dem Request prüfen, statt eine 422 zu provozieren. */
export const EA_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const isEaDocumentTooLarge = (file: File): boolean => file.size > EA_DOCUMENT_MAX_BYTES;
const ACCEPTED_MIMES = ['application/pdf', 'image/png', 'image/jpeg'];
const ACCEPTED_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg'];

/** Browsers may report an empty MIME type for dragged files; the suffix then decides. */
export function isAcceptedIntakeFile(file: File): boolean {
    if (file.type !== '') return ACCEPTED_MIMES.includes(file.type);
    const name = file.name.toLowerCase();
    return ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension));
}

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
}

export interface EaDocumentIntakeOptions {
    documents: EaDocument[];
    onPreview: (payload: EaIntakePreviewPayload) => void;
    onBooked?: (result: EaIntakeTakeoverResult) => void;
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
): Promise<string | null> {
    try {
        const decision = await classifyEaIntakeFile(file);
        if (decision.kind === 'manual_invoice') {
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

        const suggestions = decision.kind === 'preview' ? (decision.suggestions ?? null) : null;
        const reason = 'reason' in decision ? (decision.reason ?? null) : null;
        const reasonCode = decision.kind === 'preview' ? (decision.reason_code ?? null) : null;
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
        });
        return null;
    } catch (cause) {
        const message = readIntakeError(cause, t`Die Datei konnte nicht eingestuft werden.`);
        showToast('error', message);
        return message;
    }
}

/**
 * #290/#296: one file in, one decision. A marked manual invoice is taken over
 * by the server (and only then revalidated); every other file opens the preview
 * dialog without a single write. `cancel` only clears local state.
 */
export function useEaDocumentIntake({documents, onPreview, onBooked}: EaDocumentIntakeOptions) {
    const {showToast} = useUI();
    const [isClassifying, setIsClassifying] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const start = async (file: File): Promise<void> => {
        if (isClassifying) return;
        if (!isAcceptedIntakeFile(file)) {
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
        const message = await routeEaIntakeFile(file, documents, showToast, onPreview, onBooked);
        setError(message);
        setIsClassifying(false);
    };

    const cancel = (): void => {
        setError(null);
        setIsClassifying(false);
    };

    return {isClassifying, error, start, cancel};
}
