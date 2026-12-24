import {describe, expect, it} from 'vitest';
import {canResendInvitation} from '../contractManagementHelpers';
import type {Contract, ContractSigner} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const SIGNER_ID = 'a1a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const emailSigner: ContractSigner = {
    id: SIGNER_ID,
    contract_id: CONTRACT_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    delivery: 'email',
    status: 'invited',
    signed_at: null,
    created_at: '2026-01-01T00:00:00Z',
};

function contractFixture(overrides: Partial<Contract> = {}): Contract {
    return {
        id: CONTRACT_ID,
        type: 'contract',
        status: 'active',
        billing_details: null,
        items: [],
        discounts: [],
        total: 0,
        terms_html: '<p>Vertragstext</p>',
        join_token: 'token',
        closes_at: '2099-01-01T00:00:00Z',
        expires_at: null,
        template_id: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

describe('canResendInvitation (#531)', () => {
    it('allows an active, open, non-withdrawn contract with an unsigned e-mail party', () => {
        expect(canResendInvitation(contractFixture(), emailSigner)).toBe(true);
    });

    it('blocks a withdrawn active contract', () => {
        expect(canResendInvitation(contractFixture({
            withdrawal: {received_at: '2026-01-02T00:00:00Z', request_count: 1},
        }), emailSigner)).toBe(false);
    });

    it('blocks an expired or closed signing period', () => {
        expect(canResendInvitation(contractFixture({
            expires_at: '2020-01-01T00:00:00Z',
        }), emailSigner)).toBe(false);
        expect(canResendInvitation(contractFixture({
            closes_at: '2020-01-01T00:00:00Z',
        }), emailSigner)).toBe(false);
    });

    it('blocks signed and link-only parties', () => {
        expect(canResendInvitation(contractFixture(), {...emailSigner, status: 'signed'})).toBe(false);
        expect(canResendInvitation(contractFixture(), {...emailSigner, delivery: 'link'})).toBe(false);
    });
});
