import { apiMutate } from '../api';

/**
 * `POST /api/management/ea/signatures/sign-all` — records the existing external
 * signature for every open month up to the current month of the selected year.
 *
 * The backend owns the completeness gate: a month is either created (complete)
 * or returned in `skipped` with a reason (incomplete, in the future, or already
 * signed). The client never decides which months qualify; it only renders the
 * response. `year` scopes the run to the year selected in the EAR cockpit.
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
    reason: string;
}

export interface EaSignatureBatchResult {
    created: EaSignatureBatchCreated[];
    skipped: EaSignatureBatchSkipped[];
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
