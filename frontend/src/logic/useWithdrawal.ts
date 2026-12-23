import useSWR from 'swr';
import useSWRInfinite from 'swr/infinite';
import { apiMutate, fetcher } from '../api';

/**
 * Austrian FAGG withdrawal API.
 *
 * The public lookup deliberately answers neutrally (always 202) so the UI must
 * not infer anything from the response; the confirmation text is the only
 * feedback. The electronic form endpoints are authenticated by the signed link
 * query (`contract`, `signer`, `token`, `expires`, `signature`) mailed after a
 * successful lookup, not by a session — so the page forwards the signed query
 * verbatim instead of rebuilding it, because every parameter is part of the
 * signature.
 */

/** The public Muster-Widerrufsformular as PDF (`GET`, anonymous). */
export const WITHDRAWAL_FORM_PDF_URL = '/api/contracts/withdraw/form.pdf';

export interface WithdrawalLookupInput {
    contract_reference: string;
    email: string;
}

/**
 * Always resolves for a syntactically valid request: the server answers
 * `202 {"success": true}` whether or not a matching contract exists.
 */
export function lookupWithdrawal(input: WithdrawalLookupInput): Promise<{ success: boolean }> {
    return apiMutate<{ success: boolean }>('/api/contracts/withdraw/lookup', 'POST', input);
}

export interface PublicWithdrawalSigner {
    name: string;
    email: string | null;
}

export interface PublicWithdrawalPeriod {
    starts_at: string | null;
    ends_at: string | null;
    ends_at_label: string | null;
}

export interface PublicWithdrawalForm {
    contract_number: string | null;
    concluded_at: string | null;
    /**
     * Earliest whole-contract declaration. Set when any signer already
     * withdrew: the contract is withdrawn as a whole (#476, option 2).
     */
    contract_withdrawn_at: string | null;
    signer: PublicWithdrawalSigner;
    withdrawal_instruction_version: string | null;
    withdrawal_instruction_text: string | null;
    withdrawal_model_form_text: string | null;
    /** Null when the contract has no open window for the addressed signer. */
    period: PublicWithdrawalPeriod | null;
    function_url: string | null;
}

export interface PublicWithdrawalSubmitInput {
    name: string;
    email: string;
    confirm: boolean;
}

export interface PublicWithdrawalReceipt {
    id: string;
    status: string;
    received_at: string | null;
    contract_reference: string;
    consumer_name: string;
    consumer_email: string;
}

/**
 * The signed link carries its credential in the query string. `signedQuery`
 * must stay byte-identical to the mailed link (`location.search`), because the
 * server validates the signature over the whole URL.
 */
function signedFormUrl(contractId: string, signedQuery: string): string {
    const normalized = signedQuery.startsWith('?') || signedQuery === ''
        ? signedQuery
        : `?${signedQuery}`;
    return `/api/contracts/withdraw/${encodeURIComponent(contractId)}${normalized}`;
}

export function fetchPublicWithdrawalForm(
    contractId: string,
    signedQuery: string,
): Promise<PublicWithdrawalForm> {
    return fetcher<PublicWithdrawalForm>(signedFormUrl(contractId, signedQuery));
}

export function usePublicWithdrawalForm(
    contractId: string | undefined,
    signedQuery: string,
    enabled: boolean,
) {
    const { data, error, isLoading } = useSWR<PublicWithdrawalForm>(
        enabled && contractId ? signedFormUrl(contractId, signedQuery) : null,
        () => fetchPublicWithdrawalForm(contractId as string, signedQuery),
    );

    return { form: data ?? null, error, isLoading };
}

export function submitPublicWithdrawal(
    contractId: string,
    signedQuery: string,
    input: PublicWithdrawalSubmitInput,
): Promise<PublicWithdrawalReceipt> {
    return apiMutate<PublicWithdrawalReceipt>(signedFormUrl(contractId, signedQuery), 'POST', input);
}

export type ManagementWithdrawalStatus = 'received' | 'in_review' | 'settled';

/** One row of `GET /api/management/contract-withdrawals` (paginated list). */
export interface ManagementWithdrawalSummary {
    id: string;
    contract_id: string;
    contract_signer_id?: string | null;
    contract_reference: string;
    consumer_name: string;
    consumer_email: string;
    channel?: string | null;
    status: string;
    received_at: string | null;
    refund_amount_cents?: number | null;
}

export interface ManagementWithdrawalDetail extends ManagementWithdrawalSummary {
    statement_text: string;
    internal_note?: string | null;
    refunded_at?: string | null;
    settled_at?: string | null;
    confirmation_sent_at?: string | null;
    confirmation_attempts?: number | null;
    created_at?: string | null;
    updated_at?: string | null;
}

export interface ManagementWithdrawalRefundInput {
    amount_cents: number;
    refunded_at: string;
    internal_note?: string | null;
}

export interface PaginatedManagementWithdrawals {
    data: ManagementWithdrawalSummary[];
    current_page: number;
    last_page: number;
    per_page: number;
    total: number;
}

export function useManagementWithdrawals(status: string) {
    const getKey = (pageIndex: number, previousPageData: PaginatedManagementWithdrawals | null) => {
        if (previousPageData && previousPageData.current_page >= previousPageData.last_page) return null;
        const query = new URLSearchParams();
        if (status) query.set('status', status);
        query.set('page', String(pageIndex + 1));
        return `/api/management/contract-withdrawals?${query.toString()}`;
    };

    const { data, error, isLoading, mutate, size, setSize } = useSWRInfinite<PaginatedManagementWithdrawals>(
        getKey,
        fetcher,
    );
    const withdrawals = data ? data.flatMap(page => page.data) : [];
    const isReachingEnd = Boolean(
        data && data.length > 0
        && data[data.length - 1].current_page >= data[data.length - 1].last_page,
    );
    const loadMore = () => setSize(size + 1);

    return { withdrawals, error, isLoading, mutate, isReachingEnd, loadMore };
}

export function useManagementWithdrawal(id: string | null) {
    const { data, error, isLoading, mutate } = useSWR<ManagementWithdrawalDetail>(
        id ? `/api/management/contract-withdrawals/${encodeURIComponent(id)}` : null,
        fetcher,
    );
    return { withdrawal: data ?? null, error, isLoading, mutate };
}

export function updateWithdrawalStatus(
    id: string,
    status: ManagementWithdrawalStatus,
    internalNote?: string | null,
): Promise<ManagementWithdrawalDetail> {
    return apiMutate<ManagementWithdrawalDetail>(
        `/api/management/contract-withdrawals/${encodeURIComponent(id)}`,
        'PATCH',
        {
            status,
            ...(internalNote ? { internal_note: internalNote } : {}),
        },
    );
}

export function recordWithdrawalRefund(
    id: string,
    input: ManagementWithdrawalRefundInput,
): Promise<ManagementWithdrawalDetail> {
    return apiMutate<ManagementWithdrawalDetail>(
        `/api/management/contract-withdrawals/${encodeURIComponent(id)}/refund`,
        'POST',
        input,
    );
}

export function resendWithdrawalConfirmation(id: string): Promise<{ success: boolean }> {
    return apiMutate<{ success: boolean }>(
        `/api/management/contract-withdrawals/${encodeURIComponent(id)}/resend-confirmation`,
        'POST',
    );
}
