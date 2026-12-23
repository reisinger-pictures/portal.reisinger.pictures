import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract, ContractBillingRecipient, ContractSigner} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const photographerSigner: ContractSigner = {
    id: 'signer-photographer',
    contract_id: CONTRACT_ID,
    name: 'Studio Peterson',
    email: 'studio@example.test',
    party_kind: 'photographer',
    roles: ['Fotograf'],
    status: 'signed',
    signed_at: '2026-01-02T00:00:00Z',
    created_at: '2026-01-01T00:00:00Z',
};

const annaSigner: ContractSigner = {
    id: 'signer-anna',
    contract_id: CONTRACT_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    party_kind: 'customer',
    roles: ['Kunde'],
    status: 'joined',
    signed_at: null,
    created_at: '2026-01-02T00:00:00Z',
};

const benSigner: ContractSigner = {
    ...annaSigner,
    id: 'signer-ben',
    name: 'Ben Schmidt',
    email: 'ben@example.test',
    created_at: '2026-01-03T00:00:00Z',
};

const annaRecipient: ContractBillingRecipient = {
    signer_id: annaSigner.id,
    name: annaSigner.name,
    email: annaSigner.email,
    customer_id: 'customer-anna',
};

const baseContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'active',
    billing_details: null,
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 10000}],
    discounts: [],
    total: 10000,
    terms_html: '<p>Hallo</p>',
    available_roles: ['Fotograf', 'Kunde'],
    allow_multiple_roles_per_signer: false,
    join_token: 'join-token',
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

const mocks = vi.hoisted(() => ({
    contracts: [] as unknown[],
    closeContract: vi.fn(),
    updateContract: vi.fn(),
    mutateList: vi.fn(),
    confirm: vi.fn(async (_options: {title?: string; message?: string} = {}) => true),
    showToast: vi.fn(),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        closeContract: mocks.closeContract,
        updateContract: mocks.updateContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

const jsonResponse = (data: unknown, status = 200) => new Response(
    JSON.stringify(data),
    {status, headers: {'Content-Type': 'application/json'}},
);

function installFetch() {
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
        const target = String(url);
        if (target.endsWith('/api/management/text-snippets')) {
            return Promise.resolve(jsonResponse([]));
        }
        return Promise.resolve(jsonResponse([]));
    }));
}

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<ManagementContractView />} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView invoice recipient', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        installFetch();
        mocks.confirm.mockResolvedValue(true);
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.closeContract.mockImplementation(async () => ({success: true, contract: baseContract}));
        mocks.updateContract.mockResolvedValue(baseContract);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('shows the derived customer party read-only and never renders billing inputs', async () => {
        mocks.contracts = [{
            ...baseContract,
            signers: [photographerSigner, annaSigner, benSigner],
            billing_recipient: annaRecipient,
            has_customer_party: true,
            customer_party_count: 2,
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByTestId('billing-recipient-name')).toHaveTextContent('Anna Müller');
        expect(screen.getByTestId('billing-recipient-email')).toHaveTextContent('anna@example.test');
        expect(screen.getByTestId('billing-recipient-multiple')).toHaveTextContent('zuerst angelegte Partei');
        expect(screen.queryByTestId('billing-recipient-no-crm')).not.toBeInTheDocument();

        // No free billing form fields survive (#510).
        expect(screen.queryByLabelText('Name')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Firma')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('UID')).not.toBeInTheDocument();
        expect(screen.queryByLabelText('Geburtsdatum')).not.toBeInTheDocument();

        expect(screen.getByRole('button', {name: /Vertrag schließen/i})).toBeEnabled();
    });

    it('warns when the customer party has no linked CRM customer', async () => {
        mocks.contracts = [{
            ...baseContract,
            signers: [photographerSigner, annaSigner],
            billing_recipient: {...annaRecipient, customer_id: null},
            has_customer_party: true,
            customer_party_count: 1,
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByTestId('billing-recipient-no-crm')).toHaveTextContent('nicht mit einem CRM-Kunden verknüpft');
        expect(screen.getByRole('button', {name: /Vertrag schließen/i})).toBeEnabled();
    });

    it('disables close when the customer party has neither a name nor an e-mail', async () => {
        mocks.contracts = [{
            ...baseContract,
            signers: [photographerSigner, annaSigner],
            billing_recipient: {signer_id: annaSigner.id, name: null, email: null, customer_id: null},
            has_customer_party: true,
            customer_party_count: 1,
            billing_details: null,
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByRole('button', {name: /Vertrag schließen/i})).toBeDisabled();
        expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('warns and disables close when neither a customer party nor legacy billing exists', async () => {
        mocks.contracts = [{
            ...baseContract,
            signers: [photographerSigner],
            billing_recipient: null,
            has_customer_party: false,
            customer_party_count: 0,
            billing_details: null,
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByTestId('billing-recipient-missing')).toHaveTextContent('Kein Rechnungsempfänger');
        expect(screen.getByRole('button', {name: /Vertrag schließen/i})).toBeDisabled();
        expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('keeps a legacy snapshot closable and names it in the close confirmation', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{
            ...baseContract,
            signers: [photographerSigner],
            billing_recipient: null,
            has_customer_party: false,
            customer_party_count: 0,
            billing_details: {name: 'Alt Kunde', email: 'alt@example.test', street: 'Altstraße 1'},
        }];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByTestId('billing-recipient-legacy-summary')).toHaveTextContent('Alt Kunde');

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
        const confirmOptions = mocks.confirm.mock.calls[0]?.[0];
        expect(confirmOptions?.message).toContain('Alt Kunde');
        await waitFor(() => expect(mocks.closeContract).toHaveBeenCalledWith(CONTRACT_ID));
    });

    it('saves without sending billing_details', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...baseContract, status: 'draft', signers: [photographerSigner]}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /Entwurf speichern/i}));

        await waitFor(() => expect(mocks.updateContract).toHaveBeenCalled());
        const payload = mocks.updateContract.mock.calls[0][1] as Record<string, unknown>;
        expect(payload).not.toHaveProperty('billing_details');
    });
});
