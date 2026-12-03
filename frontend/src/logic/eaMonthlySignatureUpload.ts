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
