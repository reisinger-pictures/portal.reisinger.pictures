import useSWR from 'swr';
import {apiMutate, fetcher} from '../api';
import type {Customer, InvoiceDiscount, InvoiceItem} from '../api';
import {
    calculateContractTotal,
    fixedPointToMajorUnits,
    normalizeContractSnapshot,
    serializeContractSnapshot,
    type ContractWireDiscount,
    type ContractWireItem,
} from './contractPricing';

export interface BillingDetails {
    name?: string;
    company?: string;
    street?: string;
    zip?: string;
    city?: string;
    country?: string;
    email?: string;
    uid?: string;
    birthdate?: string;
}

/** Austrian FAGG classification of a contract (§ 18 FAGG). */
export type LegalClassification =
    | 'consumer_distance'
    | 'consumer_off_premises'
    | 'consumer_no_withdrawal'
    | 'business'
    | 'unclear';

/** Statutory exclusion basis, only meaningful for `consumer_no_withdrawal`. */
export type WithdrawalExclusionBasis =
    | 'sec18_1_10_leisure_fixed_date'
    | 'sec18_1_11_digital_content';

/**
 * A new contract is a distance consumer contract until staff decide otherwise.
 * For legacy rows without a stored classification the server maps the old
 * boolean flag to `consumer_distance`/`business`; `unclear` is only returned
 * when explicitly stored (or for an unknown stored value), never as the
 * editor default for a fresh contract.
 */
export const DEFAULT_LEGAL_CLASSIFICATION: LegalClassification = 'consumer_distance';

/** Per-signer withdrawal window returned by the management payload. */
export interface ContractSignerWithdrawal {
    available: boolean;
    ends_at: string | null;
    ends_at_label: string | null;
    open: boolean;
    request_status: string | null;
}

/**
 * Contract-level FAGG state (#476, option 2): one consumer declaration ends
 * the contract as a whole. Derived server-side from the recorded declarations.
 */
export interface ContractWithdrawalSummary {
    received_at: string | null;
    request_count: number;
}

export interface ContractSigner {
    id: string;
    contract_id: string;
    name: string;
    /** Null when the party has no address; the personal link is the credential. */
    email: string | null;
    /** Invitation channel; older payloads omit it and derive from the address. */
    delivery?: 'email' | 'link' | null;
    /** Resolved party role (`photographer`/`customer`); legacy rows derive it server-side. */
    party_kind?: 'photographer' | 'customer' | null;
    /** CRM customer of this party, if linked (#510/#522). */
    customer_id?: string | null;
    /** Legacy role labels; the portal assigns Fotograf/Kunde itself (#508). */
    roles?: string[];
    status: 'invited' | 'joined' | 'signed';
    signed_at: string | null;
    created_at: string;
    /** Verification metadata only; never a storage path or OCR text (#345). */
    identity_document_status?: 'verified' | 'rejected' | 'none';
    identity_document_checked_at?: string | null;
    identity_document_valid?: boolean;
    identity_document_invalidated_at?: string | null;
    content_resign_pending?: boolean;
    /** Early-performance declaration of this signer; null when none was given. */
    early_performance_requested?: boolean | null;
    /** Acknowledgement declaration; null when absent in legacy audit logs. */
    early_performance_acknowledged?: boolean | null;
    withdrawal?: ContractSignerWithdrawal | null;
}

/**
 * Derived invoice recipient (#510): the first created customer party. Display
 * only - the editor never re-enters billing data.
 */
export interface ContractBillingRecipient {
    signer_id: string;
    name: string | null;
    email: string | null;
    customer_id: string | null;
}

/** Staff-chosen takeover source for the signer's identity document (#351). */
export interface ContractIdentityDocumentSource {
    customer_id: string;
    name: string | null;
    company: string | null;
    is_model: boolean;
    has_identity_document: boolean;
    has_model_age_proof: boolean;
}

export interface Contract {
    id: string;
    /** Optional staff-chosen label for the overview (#531). */
    title?: string | null;
    type: 'contract' | 'template';
    status: 'draft' | 'active' | 'closed' | 'cancelled';
    /** Legacy/invoice snapshot; the editor no longer sends it (#510). */
    billing_details: BillingDetails | null;
    /** Derived invoice recipient (first customer party), never the photographer. */
    billing_recipient?: ContractBillingRecipient | null;
    has_customer_party?: boolean;
    customer_party_count?: number;
    /** Customer party names in creation order (#531), derived server-side. */
    customer_names?: string[];
    /** True for a closed, not fully signed, non-withdrawn contract (#531). */
    can_reopen?: boolean;
    items: ContractItem[];
    discounts: ContractDiscount[];
    /** Authoritative server-calculated cents. */
    total: number;
    terms_html: string;
    /** Legacy role metadata; read-only in the UI since #508. */
    available_roles?: string[];
    allow_multiple_roles_per_signer?: boolean;
    identity_document_required?: boolean;
    /** Austrian FAGG classification; legacy rows resolve on read. */
    legal_classification?: LegalClassification | null;
    /** Only set for `consumer_no_withdrawal`. */
    withdrawal_exclusion_basis?: WithdrawalExclusionBasis | null;
    /** Per-brand reference once the contract period opens. */
    contract_number?: string | null;
    withdrawal_instruction_version?: string | null;
    withdrawal_instruction_delivered_at?: string | null;
    /** Whole-contract FAGG withdrawal state; absent on older payloads. */
    withdrawal?: ContractWithdrawalSummary | null;
    /** True when the company data lacks a field the instruction must name. */
    withdrawal_instruction_incomplete?: boolean;
    /** Staff-chosen profile/customer document; the signer still needs a fresh OCR check. */
    identity_document_source?: ContractIdentityDocumentSource | null;
    join_token: string | null;
    closes_at: string | null;
    /** Re-sign deadline of the current invalidation round (#345). */
    resign_deadline_at?: string | null;
    /** Final only with a customer party and every party signed (#509). */
    is_fully_signed?: boolean;
    template_id: string | null;
    expires_at: string | null;
    created_at: string;
    updated_at: string;
    signers?: ContractSigner[];
}

export type ContractInstance = Contract;

export type ContractItem = ContractWireItem & {
    /** Legacy output only; authoritative totals never read this field. */
    row_total?: number;
};

export type ContractDiscount = ContractWireDiscount & {
    /** Legacy output only; authoritative totals never read this field. */
    row_total?: number;
};

/** Normalize a management response and calculate its server-equivalent total. */
export function normalizeManagementContract(contract: Omit<Contract, 'total'> & { total?: number }): Contract {
    const snapshot = normalizeContractSnapshot(contract.items, contract.discounts);
    const total = typeof contract.total === 'number' && Number.isSafeInteger(contract.total) && contract.total >= 0
        ? contract.total
        : calculateContractTotal(snapshot);
    return {
        ...contract,
        items: snapshot.items,
        discounts: snapshot.discounts,
        total,
    };
}

/** Convert API cents to the editor's major-unit display value. */
export function contractItemToEditor(item: ContractItem): InvoiceItem {
    return {
        type: 'item',
        description: item.description,
        notes: item.notes,
        qty: item.qty,
        price: fixedPointToMajorUnits(item.price),
    };
}

/** Convert fixed-discount cents or percentage basis points to editor units. */
export function contractDiscountToEditor(discount: ContractDiscount): InvoiceDiscount {
    return {
        type: discount.type,
        description: discount.description,
        notes: discount.notes,
        price: fixedPointToMajorUnits(discount.price),
    };
}

/** Serialize one editor item into the canonical contract items array. */
export function contractItemToSnapshot(item: InvoiceItem): ContractItem {
    return serializeContractSnapshot([item], []).items[0];
}

/** Serialize one editor discount into the canonical contract discounts array. */
export function contractDiscountToSnapshot(discount: InvoiceDiscount): ContractDiscount {
    return serializeContractSnapshot([], [discount]).discounts[0];
}

export interface ContractFormData {
    title?: string | null;
    items: ContractItem[];
    discounts: ContractDiscount[];
    terms_html: string;
    /** Legacy role metadata; read-only in the UI since #508. */
    available_roles?: string[];
    allow_multiple_roles_per_signer?: boolean;
    /** Always sent: a new contract starts off, the editor never derives a default. */
    identity_document_required: boolean;
    /** Austrian FAGG classification; the server derives the consumer gate from it. */
    legal_classification: LegalClassification;
    /** Only sent for `consumer_no_withdrawal`; null everywhere else. */
    withdrawal_exclusion_basis: WithdrawalExclusionBasis | null;
    /** Optional staff-chosen source; the signer's own upload stays the fallback. */
    identity_document_source_customer_id: string | null;
    closes_at: string | null;
    type: 'contract' | 'template';
    expires_at: string | null;
}

export async function fetchInstances(id: string): Promise<Contract[]> {
    return fetcher(`/api/management/contracts/${id}/instances`);
}

/** Exact SWR list key, also used to invalidate the list without subscribing to it. */
export const CONTRACT_LIST_KEY = '/api/management/contracts';

export function useContracts() {
    const {data, error, isLoading, mutate} = useSWR<Contract[]>(CONTRACT_LIST_KEY, fetcher);
    return {contracts: data ?? [], error, isLoading, mutate};
}

export function useContract(id: string | null) {
    // `GET /api/management/contracts/{id}` returns `{contract: ...}`, unlike the
    // list endpoint's bare array. Unwrap once so consumers get the Contract.
    const {data, error, isLoading, mutate} = useSWR<{contract: Contract}>(
        id ? `/api/management/contracts/${id}` : null,
        fetcher
    );
    return {contract: data?.contract, error, isLoading, mutate};
}

export async function createContract(formData: ContractFormData): Promise<Contract> {
    const response = await apiMutate<{ success: boolean; contract: Contract }>('/api/management/contracts', 'POST', formData);
    return response.contract;
}

export async function updateContract(id: string, formData: Partial<ContractFormData>): Promise<Contract> {
    const response = await apiMutate<{ success: boolean; contract: Contract }>(`/api/management/contracts/${id}`, 'PUT', formData);
    return response.contract;
}

export async function openContract(id: string): Promise<{ success: boolean; join_link: string; contract: Contract }> {
    return apiMutate(`/api/management/contracts/${id}/open`, 'POST');
}

export async function closeContract(id: string): Promise<{ success: boolean; contract: Contract }> {
    return apiMutate(`/api/management/contracts/${id}/close`, 'POST');
}

/** #531: reopen a prematurely closed contract into the draft state. */
export async function reopenContract(id: string): Promise<{ success: boolean; contract: Contract }> {
    return apiMutate(`/api/management/contracts/${id}/reopen`, 'POST');
}

/** #531: send the invitation e-mail again to an existing unsigned party. */
export async function resendContractSignerInvitation(contractId: string, signerId: string): Promise<{ success: boolean }> {
    return apiMutate(`/api/management/contracts/${contractId}/signers/${signerId}/resend`, 'POST');
}

export interface ContractSignerAddResult {
    success: boolean;
    signer: ContractSigner;
    sign_link: string;
    /** Channel the server stored for this invitation. */
    delivery: 'email' | 'link';
    /** True only when the portal actually queued the invitation mail. */
    mail_sent: boolean;
}

export async function addContractSigner(
    contractId: string,
    payload: {customer_id: string; roles?: string[]; email?: string; delivery?: 'email' | 'link'},
): Promise<ContractSignerAddResult> {
    return apiMutate(`/api/management/contracts/${contractId}/signers`, 'POST', payload);
}

/**
 * Add the logged-in staff user as a signer. The server assigns the fixed
 * studio role "Fotograf" (#508), so the UI sends no role payload.
 */
export async function addSelfContractSigner(contractId: string): Promise<ContractSignerAddResult> {
    return apiMutate(`/api/management/contracts/${contractId}/signers/self`, 'POST');
}

export interface ContractSignerLinkResult {
    success: boolean;
    signer_id: string;
    sign_link: string;
}

/** Read the personal signing link of an existing signer. */
export async function getContractSignerLink(
    contractId: string,
    signerId: string,
): Promise<ContractSignerLinkResult> {
    return apiMutate(`/api/management/contracts/${contractId}/signers/${signerId}/link`, 'POST');
}

export type IdentityInvalidationReason = 'document_incorrect' | 'age_proof_incorrect';

export interface IdentityInvalidationPayload {
    reason_code: IdentityInvalidationReason;
    reason_text: string;
    restart?: boolean;
}

export interface IdentityInvalidationResult {
    success: boolean;
    resign_deadline_at: string | null;
    document_ids: number[];
    restart: boolean;
}

/** Invalidate one signer's identity document and start the 48-hour re-sign window. */
export async function invalidateContractIdentity(
    contractId: string,
    signerId: string,
    payload: IdentityInvalidationPayload,
): Promise<IdentityInvalidationResult> {
    return apiMutate<IdentityInvalidationResult>(
        `/api/management/contracts/${contractId}/signers/${signerId}/identity/invalidate`,
        'POST',
        payload,
    );
}

/**
 * Staff fields for #522. `save` is the persisted "Kunde speichern" decision;
 * without an e-mail the server only creates a customer after
 * `confirm_create_without_email` and reports same-name customers as duplicates.
 */
export interface ContractSignerCustomerSavePayload {
    save: boolean;
    name?: string;
    email?: string | null;
    company?: string;
    street?: string;
    zip?: string;
    city?: string;
    country?: string;
    uid?: string;
    birthdate?: string | null;
    confirm_create_without_email?: boolean;
    /** Explicit staff confirmation before an existing customer document is replaced. */
    replace_identity_document?: boolean;
}

export interface ContractSignerCustomerSaveResult {
    success: boolean;
    signer_id: string;
    customer: Customer;
    created: boolean;
    duplicate_warning: string | null;
    document: {id: number; checked_at: string | null} | null;
}

/** Copy the verified identity document onto a CRM customer of the contract brand (#522). */
export async function saveContractSignerCustomer(
    contractId: string,
    signerId: string,
    payload: ContractSignerCustomerSavePayload,
): Promise<ContractSignerCustomerSaveResult> {
    return apiMutate<ContractSignerCustomerSaveResult>(
        `/api/management/contracts/${contractId}/signers/${signerId}/customer`,
        'POST',
        payload,
    );
}

export async function fetchContract(id: string): Promise<Contract> {
    const response = await fetcher<{ contract: Contract }>(`/api/management/contracts/${id}`);
    return normalizeManagementContract(response.contract);
}
