import {t} from "@lingui/core/macro";
import type {Contract, ContractSigner} from '../../logic/useContractManagement';

/** Overview label: staff title wins, then the per-brand number, then a neutral fallback. */
export function contractTitleLabel(contract: Contract): string {
    const title = contract.title?.trim();
    if (title) return title;
    if (contract.contract_number) return contract.contract_number;

    return t`Ohne Titel`;
}

/** Customer party names of a contract, with a legacy snapshot fallback. */
export function contractCustomerLabel(contract: Contract): string {
    const names = (contract.customer_names ?? []).filter(Boolean);
    if (names.length > 0) return names.join(', ');
    const recipient = contract.billing_recipient?.name?.trim();
    if (recipient) return recipient;
    const legacy = contract.billing_details?.name?.trim() || contract.billing_details?.company?.trim();
    if (legacy) return legacy;

    return '—';
}

export function signerDeliveryLabel(signer: ContractSigner): 'email' | 'link' {
    return signer.delivery === 'email' || signer.delivery === 'link'
        ? signer.delivery
        : (signer.email ? 'email' : 'link');
}

/**
 * Mirrors the server-side resend gate (active, not withdrawn, signing period
 * still open, unsigned e-mail party); the endpoint remains authoritative.
 */
export function canResendInvitation(contract: Contract, signer: ContractSigner): boolean {
    if (contract.status !== 'active' || contract.withdrawal?.received_at) return false;

    const now = Date.now();
    for (const deadline of [contract.expires_at, contract.closes_at]) {
        if (!deadline) continue;
        const timestamp = Date.parse(deadline);
        if (!Number.isFinite(timestamp) || timestamp <= now) return false;
    }

    return signer.status !== 'signed'
        && signerDeliveryLabel(signer) === 'email'
        && Boolean(signer.email?.trim());
}

/** Mirrors the server-side `can_reopen` gate; the endpoint remains authoritative. */
export function canReopenContract(contract: Contract): boolean {
    if (typeof contract.can_reopen === 'boolean') return contract.can_reopen;

    return contract.status === 'closed'
        && contract.is_fully_signed === false
        && !contract.withdrawal?.received_at;
}
