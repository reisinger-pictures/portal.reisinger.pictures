import {readIntakeError} from './useEaDocumentIntake';

/**
 * #311: machine-readable rejection reasons of `POST /ea/documents/monthly-signed`.
 * The uploaded PDF is the ordinary current `Monatsbericht`; there is no marker
 * and no stored unsigned document any more.
 */
export const MONTHLY_SIGNATURE_REASONS = [
    'stale_content',
    'invalid_signature',
    'invalid_file',
    'already_signed',
    'missing_receipts',
    'checks',
] as const;

export type MonthlySignatureReason = (typeof MONTHLY_SIGNATURE_REASONS)[number];

export interface MonthlySignatureFailure {
    /** The German server message, never an aggregate "(and N more errors)". */
    message: string;
    /** Points the user back to the download action of the same dialog. */
    needsCurrentDownload: boolean;
}

const DOWNLOAD_REASONS: readonly MonthlySignatureReason[] = ['stale_content'];

/** German server error plus the repair hint for a stale monthly PDF. */
export function readMonthlySignatureFailure(cause: unknown, fallback: string): MonthlySignatureFailure {
    const info = cause !== null && typeof cause === 'object' && 'info' in cause ? cause.info : cause;
    const reason = info !== null && typeof info === 'object' && 'reason' in info && typeof info.reason === 'string'
        && (MONTHLY_SIGNATURE_REASONS as readonly string[]).includes(info.reason)
        ? info.reason as MonthlySignatureReason
        : null;

    return {
        message: readIntakeError(cause, fallback),
        needsCurrentDownload: reason !== null && DOWNLOAD_REASONS.includes(reason),
    };
}

/** #274: a 422 of the month PDF names every missing receipt, in server order. */
export interface MonthPdfFailure {
    message: string;
    missingReceipts: string[];
    /** Only used when the server sent a count without receipt numbers. */
    missingCount: number | null;
}

const isRecordValue = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Shared by the standalone month PDF download and the download inside the
 * signature dialog. A 422 shows every missing receipt number (the count stays a
 * fallback); any other error keeps a German fallback instead of a raw body.
 */
export function monthPdfFailure(cause: unknown, fallback: string): MonthPdfFailure {
    if (cause instanceof Error) {
        const info = 'info' in cause ? cause.info : null;
        if (isRecordValue(info)) {
            const message = typeof info.message === 'string' && info.message.trim() !== ''
                ? info.message
                : (typeof info.error === 'string' && info.error.trim() !== '' ? info.error : null);
            const missingReceipts = Array.isArray(info.missing_receipts)
                ? info.missing_receipts.filter((value): value is string =>
                    typeof value === 'string' && value.trim() !== '')
                : [];
            const missingCount = missingReceipts.length > 0
                ? missingReceipts.length
                : (typeof info.count === 'number' ? info.count : null);
            if (message !== null) return {message, missingReceipts, missingCount};
        }
        if (cause.message.trim() !== '') {
            return {message: cause.message, missingReceipts: [], missingCount: null};
        }
    }
    return {message: fallback, missingReceipts: [], missingCount: null};
}
