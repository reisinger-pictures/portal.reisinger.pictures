import { fetcher, apiMutate } from '../api';
import {
    calculateContractTotal,
    normalizeContractSnapshot,
    type ContractWireDiscount,
    type ContractWireItem,
} from './contractPricing';

export interface JoinContractResponse {
    contract_id: string;
    status: string;
    /** Legacy role metadata; the join form no longer reads it (#508). */
    available_roles?: string[];
    allow_multiple_roles?: boolean;
    terms_html: string;
}

export interface JoinResult {
    success: boolean;
    name: string;
    /** Legacy role labels; the portal assigns "Kunde" itself (#508). */
    roles?: string[];
}

export interface SignContractParty {
    kind: 'photographer' | 'customer';
    name: string;
    company?: string;
    street?: string;
    zip?: string;
    city?: string;
    country?: string;
    uid?: string;
}

export interface SignContractPartyData {
    company: string | null;
    street: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
    uid: string | null;
}

export interface JoinPartyData {
    company: string;
    street: string;
    zip: string;
    city: string;
    country: string;
    uid: string;
}

export interface SignContractItem extends ContractWireItem {
    /** Legacy output only; authoritative totals never read this field. */
    row_total?: number;
}

export type SignContractDiscount = ContractWireDiscount;

export type SignContractLegalClassification =
    | 'consumer_distance'
    | 'consumer_off_premises'
    | 'consumer_no_withdrawal'
    | 'business'
    | 'unclear';

/** Frozen withdrawal window for the signer; every field is display-only. */
export interface SignContractWithdrawal {
    available: boolean;
    ends_at: string | null;
    ends_at_label: string | null;
    open: boolean;
    /** Null while the instruction has not been frozen yet (e.g. a draft preview). */
    instruction_text?: string | null;
    model_form_text?: string | null;
    function_url?: string;
}

/** The two independent early-performance declarations; both are optional. */
export interface SignContractEarlyPerformance {
    request_text: string;
    acknowledgement_text: string;
}

export interface SignContract {
    id: string;
    /** Human contract reference; fallback to the UUID for legacy rows. */
    contract_number?: string | null;
    terms_html: string;
    items: SignContractItem[];
    discounts: SignContractDiscount[];
    /** Authoritative server-calculated cents. */
    total: number;
    billing_details: Record<string, string> | null;
    /** Server-rendered, signer-owned parties block; optional for legacy payloads. */
    parties?: SignContractParty[];
    /** Legacy role metadata; read-only since #508. */
    available_roles?: string[];
    content_version: number;
    /**
     * UI info; optional for legacy payloads. The authoritative gate is the
     * sign endpoint, which checks a verified document in its transaction.
     * The client only uses this flag to show the upload step (#344).
     */
    identity_document_required?: boolean;
    /** Austrian FAGG classification; drives the withdrawal UI. */
    legal_classification?: SignContractLegalClassification;
    /** Frozen withdrawal instruction and window for this signer. */
    withdrawal?: SignContractWithdrawal;
    /**
     * Optional declarations. Rendering both boxes is a display concern; the
     * server records whichever were sent and never requires either one.
     */
    early_performance?: SignContractEarlyPerformance;
    /**
     * Deprecated single declaration text (#467). Kept for legacy payloads;
     * new responses use `early_performance`.
     */
    early_performance_text?: string;
    /**
     * A staff-chosen profile/customer document exists (#351). Display only:
     * the sign endpoint repeats the OCR check and stays authoritative.
     */
    identity_document_on_file?: boolean;
    /** Set while a re-sign round is open (#345); display only, never a gate. */
    resign_deadline_at?: string | null;
}

export interface SignContractSigner {
    /** Null only in the staff preview without a customer party (never persisted). */
    id: string | null;
    name: string;
    /** Null when the party has no address; the personal link is the credential. */
    email: string | null;
    /** Legacy role labels; read-only since #508. */
    roles?: string[];
    status: string;
    party_kind?: 'photographer' | 'customer';
    /**
     * True only for the signer whose document was invalidated (#345). Older
     * payloads omit it; the re-sign hint must then stay hidden.
     */
    resign_required?: boolean;
    resign_reason?: 'identity' | 'content' | null;
}

export interface SignContractResponse {
    contract: SignContract;
    signer: SignContractSigner;
    party_data?: SignContractPartyData;
    existing_customer_match?: boolean;
}

type SignContractApiContract = Omit<SignContract, 'total'> & { total?: number };
export interface SignContractApiResponse {
    contract: SignContractApiContract;
    signer: SignContractSigner;
}

const isAuthoritativeTotal = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;

/**
 * Normalize the one intentional legacy boundary: responses from before the
 * server `total` field existed. The public hook always returns the strict
 * authoritative response type after this boundary.
 */
export function normalizeSignContractResponse(response: SignContractApiResponse): SignContractResponse {
    const snapshot = normalizeContractSnapshot(response.contract.items, response.contract.discounts);
    const total = isAuthoritativeTotal(response.contract.total)
        ? response.contract.total
        : calculateContractTotal(snapshot);

    return {
        ...response,
        contract: {
            ...response.contract,
            items: snapshot.items,
            discounts: snapshot.discounts,
            total,
        },
    };
}

export function fetchJoinContract(token: string): Promise<JoinContractResponse> {
    return fetcher<JoinContractResponse>(`/api/contracts/join/${token}`);
}

export function submitJoin(token: string, name: string, email: string, partyData?: Partial<JoinPartyData>): Promise<JoinResult> {
    return apiMutate<JoinResult>(`/api/contracts/join/${token}`, 'POST', { name, email, ...partyData });
}

export async function fetchSignContract(personalToken: string): Promise<SignContractResponse> {
    const response = await fetcher<SignContractApiResponse>(`/api/contracts/sign/${personalToken}`);
    return normalizeSignContractResponse(response);
}

/**
 * Staff preview of the signer page (#517): same payload shape as the public
 * content endpoint, but read-only, without a personal token and independent
 * of the contract's deadline/lifecycle state.
 */
export async function fetchPreviewContract(contractId: string): Promise<SignContractResponse> {
    const response = await fetcher<SignContractApiResponse>(`/api/management/contracts/${contractId}/preview`);
    return normalizeSignContractResponse(response);
}

export function submitSign(
    personalToken: string,
    contentVersion: number,
    earlyPerformanceRequested = false,
    earlyPerformanceAcknowledged = false,
): Promise<{ success: boolean; message: string }> {
    return apiMutate(`/api/contracts/sign/${personalToken}`, 'POST', {
        accept_contract: true,
        content_version: contentVersion,
        early_performance_requested: earlyPerformanceRequested,
        early_performance_acknowledged: earlyPerformanceAcknowledged,
    });
}

export function saveSignPartyData(
    personalToken: string,
    partyData: Partial<SignContractPartyData> & { adopt_existing?: boolean },
): Promise<{ party_data: SignContractPartyData; existing_customer_match: boolean; parties: SignContractParty[] }> {
    return apiMutate<{ party_data: SignContractPartyData; existing_customer_match: boolean; parties: SignContractParty[] }>(
        `/api/contracts/sign/${personalToken}/party-data`,
        'POST',
        partyData,
    );
}

export function sendPageExit(personalToken: string): void {
    navigator.sendBeacon(`/api/contracts/sign/${personalToken}/page-exit`, '');
}
