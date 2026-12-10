import useSWR from 'swr';
import { apiMutate, fetcher } from '../api';

/**
 * `POST /api/management/ea/signatures/sign-all` — records the existing external
 * signature for every open month up to the current month of the selected year.
 *
 * The backend owns the completeness gate: a month is either created (complete)
 * or returned in `skipped` with a reason (incomplete, in the future, or already
 * signed). The client never decides which months qualify; it only renders the
 * response. `year` scopes the run to the year selected in the EAR cockpit.
 *
 * `GET` on the same URL is the read-only preview (#251): the same plan without
 * writing a signature, so the confirmation dialog can name the affected months
 * before the user commits.
 *
 * This module stays separate from `useEa.ts` on purpose: the batch call is a
 * one-shot mutation without SWR state, and the existing signature hooks are
 * shared with the single-month dialog.
 */
export interface EaSignatureBatchCreated {
    year: number;
    month: number;
}

export interface EaSignatureBatchSkipped {
    month: number;
    /** API code: `already_signed`, `missing_receipts` or `pending_afa`. */
    reason: string;
    /** Only for `missing_receipts`: the receipt numbers the completeness gate names. */
    missing_receipts?: string[];
    /** Only for `missing_receipts`: how many receipts are missing. */
    count?: number;
}

export interface EaSignatureBatchResult {
    created: EaSignatureBatchCreated[];
    skipped: EaSignatureBatchSkipped[];
    count: number;
}

export interface EaSignatureBatchPreviewMonth {
    month: number;
    /** `create` signs the month, `skip` leaves it untouched. */
    action: 'create' | 'skip';
    /** `already_signed`, `missing_receipts` or null for a month to sign. */
    reason: string | null;
    missing_receipts?: string[];
    count?: number;
}

export interface EaSignatureBatchPreview {
    year: number;
    months: EaSignatureBatchPreviewMonth[];
    /** Number of months the batch would sign. */
    count: number;
}

export interface EaSignatureBatchPayload {
    year?: number;
    provider: string;
    status?: string;
    note?: string | null;
}

export function signAllEaSignatures(payload: EaSignatureBatchPayload): Promise<EaSignatureBatchResult> {
    return apiMutate<EaSignatureBatchResult>('/api/management/ea/signatures/sign-all', 'POST', payload);
}

/** Read-only plan for the confirmation dialog; `null` suspends the request. */
export function useEaSignatureBatchPreview(year: number | null) {
    return useSWR<EaSignatureBatchPreview>(
        year === null ? null : `/api/management/ea/signatures/sign-all?year=${year}`,
        fetcher,
    );
}
