import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract, ContractSigner} from '../../../logic/useContractManagement';
import type {Customer} from '../../../api';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const anna: Customer = {
    id: 'customer-anna',
    name: 'Anna Müller',
    company: 'Müller GmbH',
    email: 'anna@example.test',
    street: 'Hauptstraße 1',
    zip: '4020',
    city: 'Linz',
    country: 'Österreich',
    uid: 'ATU12345678',
    birthdate: '1990-05-01',
};

const draftContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'draft',
    billing_details: null,
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 10000}],
    discounts: [],
    total: 10000,
    terms_html: '<p>Hallo</p>',
    available_roles: ['Model'],
    allow_multiple_roles_per_signer: false,
    join_token: null,
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

const invitedSigner: ContractSigner = {
    id: 'signer-1',
    contract_id: CONTRACT_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    roles: ['Fotograf'],
    status: 'invited',
    signed_at: null,
    created_at: '2026-01-02T00:00:00Z',
};

const signedSigner: ContractSigner = {
    ...invitedSigner,
    id: 'signer-2',
    name: 'Bernd Schmidt',
    status: 'signed',
    signed_at: '2026-01-03T00:00:00Z',
};

const mocks = vi.hoisted(() => ({
    contracts: [] as unknown[],
    mutateList: vi.fn(),
    fetchContract: vi.fn(),
    addContractSigner: vi.fn(),
    addSelfContractSigner: vi.fn(),
    getContractSignerLink: vi.fn(),
    confirm: vi.fn(async () => true),
    showToast: vi.fn(),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        fetchContract: mocks.fetchContract,
        addContractSigner: mocks.addContractSigner,
        addSelfContractSigner: mocks.addSelfContractSigner,
        getContractSignerLink: mocks.getContractSignerLink,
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

/**
 * SWR resolves the customer search through the global fetch. Serving the
 * customer fixture for every `/api/management/customers?q=` request keeps the
 * real AutocompleteInput (including its 300 ms debounce) in the loop.
 */
function installCustomerFetch(customers: Customer[]) {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
        const target = String(url);
        if (target.includes('/api/management/customers?q=')) {
            return Promise.resolve(jsonResponse(customers));
        }
        // The contract editor's WYSIWYG fetches the snippet catalog as a list.
        if (target.endsWith('/api/management/text-snippets')) {
            return Promise.resolve(jsonResponse([]));
        }
        // Every other background read in this view is a list autocomplete
        // (e.g. invoice positions fetching products).
        return Promise.resolve(jsonResponse([]));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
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

describe('ManagementContractView customer selection and signer creation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [draftContract];
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.fetchContract.mockResolvedValue(draftContract);
        mocks.confirm.mockResolvedValue(true);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
    });

    it('fills the billing details from the selected signer customer only while they are empty', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        // The billing section has no customer search of its own anymore.
        expect(screen.queryByTestId('billing-customer-search')).not.toBeInTheDocument();

        const signerSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(signerSearch, 'Anna');
        await user.click(await screen.findByRole('option', {name: /Anna Müller/}, {timeout: 3000}));

        await user.click(screen.getByText('Rechnungsempfänger'));
        expect(screen.getByText('Wird beim Auswählen eines Unterzeichners übernommen, solange hier nichts eingetragen ist.')).toBeInTheDocument();
        expect(screen.getByLabelText('Name')).toHaveValue('Anna Müller');
        expect(screen.getByLabelText('Firma')).toHaveValue('Müller GmbH');
        expect(screen.getByLabelText('Straße')).toHaveValue('Hauptstraße 1');
        expect(screen.getByLabelText('PLZ')).toHaveValue('4020');
        expect(screen.getByLabelText('Stadt')).toHaveValue('Linz');
        expect(screen.getByLabelText('Land')).toHaveValue('Österreich');
        expect(screen.getByLabelText('E-Mail')).toHaveValue('anna@example.test');
        expect(screen.getByLabelText('UID')).toHaveValue('ATU12345678');
        expect(screen.getByLabelText('Geburtsdatum')).toHaveValue('1990-05-01');

        // The prefill is only a starting point: a manual edit is never
        // overwritten by a later signer selection.
        const nameInput = screen.getByLabelText('Name');
        await user.clear(nameInput);
        await user.type(nameInput, 'Manuell geändert');

        await user.click(screen.getByTestId('signer-customer-clear'));
        const laterSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(laterSearch, 'Anna');
        await user.click(await screen.findByRole('option', {name: /Anna Müller/}, {timeout: 3000}));

        expect(screen.getByLabelText('Name')).toHaveValue('Manuell geändert');
        expect(screen.getByLabelText('Firma')).toHaveValue('Müller GmbH');
    });

    it('adds a signer for the selected customer and role and shows the returned sign link', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        mocks.addContractSigner.mockResolvedValue({
            success: true,
            signer: {
                id: 'signer-1',
                contract_id: CONTRACT_ID,
                name: 'Anna Müller',
                email: 'anna@example.test',
                delivery: 'email',
                roles: ['Model'],
                status: 'invited',
                signed_at: null,
                created_at: '2026-01-02T00:00:00Z',
            },
            sign_link: 'https://portal.example/contracts/sign/sign-token-123',
            delivery: 'email',
            mail_sent: true,
        });
        mocks.fetchContract.mockResolvedValue({
            ...draftContract,
            signers: [{
                ...invitedSigner,
                email: 'anna@example.test',
                delivery: 'email',
                roles: ['Model'],
            }],
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        // The card renders as its own section, independent of the signers list
        // (the contract has no signers yet).
        expect(screen.getByTestId('add-signer-card')).toBeInTheDocument();

        const signerSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(signerSearch, 'Mü');
        await user.click(await screen.findByRole('option', {name: /Anna Müller/}, {timeout: 3000}));

        // The address is prefilled and therefore the default delivery; exactly
        // one available role is preselected.
        expect(screen.getByTestId('signer-email')).toHaveValue('anna@example.test');
        expect(screen.getByTestId('signer-delivery-email')).toBeChecked();
        expect(screen.getByTestId('signer-role-Model')).toBeChecked();
        const addButton = screen.getByTestId('add-signer-button');
        expect(addButton).toBeEnabled();

        await user.click(addButton);

        await waitFor(() => expect(mocks.addContractSigner).toHaveBeenCalledWith(
            CONTRACT_ID,
            {
                customer_id: 'customer-anna',
                roles: ['Model'],
                delivery: 'email',
                email: 'anna@example.test',
            },
        ));
        expect(await screen.findByTestId('signer-sign-link'))
            .toHaveValue('https://portal.example/contracts/sign/sign-token-123');
        expect(screen.getByText(/Die Einladung wurde per E-Mail eingereiht/)).toBeInTheDocument();
        await waitFor(() => expect(mocks.mutateList).toHaveBeenCalled());
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Unterzeichner wurde hinzugefügt; die Einladung wurde per E-Mail eingereiht.',
        );
        // The signer row shows the stored delivery channel as a badge.
        expect(await screen.findByTestId('signer-delivery-signer-1')).toHaveTextContent('E-Mail');
    });

    it('lets an explicit link choice win over the prefilled address', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        mocks.addContractSigner.mockResolvedValue({
            success: true,
            signer: {
                id: 'signer-1',
                contract_id: CONTRACT_ID,
                name: 'Anna Müller',
                email: 'anna@example.test',
                delivery: 'link',
                roles: ['Model'],
                status: 'invited',
                signed_at: null,
                created_at: '2026-01-02T00:00:00Z',
            },
            sign_link: 'https://portal.example/contracts/sign/sign-token-123',
            delivery: 'link',
            mail_sent: false,
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        const signerSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(signerSearch, 'Anna');
        await user.click(await screen.findByRole('option', {name: /Anna Müller/}, {timeout: 3000}));

        // Default follows the address, then the explicit click overrides it.
        expect(screen.getByTestId('signer-delivery-email')).toBeChecked();
        await user.click(screen.getByTestId('signer-delivery-link'));
        expect(screen.getByTestId('signer-delivery-link')).toBeChecked();

        await user.click(screen.getByTestId('add-signer-button'));

        await waitFor(() => expect(mocks.addContractSigner).toHaveBeenCalledWith(
            CONTRACT_ID,
            {
                customer_id: 'customer-anna',
                roles: ['Model'],
                delivery: 'link',
                email: 'anna@example.test',
            },
        ));
        expect(await screen.findByText(/Es wird keine E-Mail versendet/)).toBeInTheDocument();
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Unterzeichner wurde hinzugefügt; der Link wird nur angezeigt.',
        );
    });

    it('does not claim a queued invitation for a draft contract', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        mocks.addContractSigner.mockResolvedValue({
            success: true,
            signer: {
                ...invitedSigner,
                email: 'anna@example.test',
                delivery: 'email',
                roles: ['Model'],
            },
            sign_link: 'https://portal.example/contracts/sign/sign-token-123',
            delivery: 'email',
            // The backend stores the choice but defers the mail until the
            // contract is opened.
            mail_sent: false,
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        const signerSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(signerSearch, 'Anna M');
        await user.click(await screen.findByRole('option', {name: /Anna Müller/}, {timeout: 3000}));

        await user.click(screen.getByTestId('add-signer-button'));

        await waitFor(() => expect(mocks.addContractSigner).toHaveBeenCalled());
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Unterzeichner wurde hinzugefügt; die Einladung wird erst nach dem Öffnen des Vertrags versendet.',
        );
        expect(screen.getByText(/Der Vertrag ist noch ein Entwurf/)).toBeInTheDocument();
        expect(screen.queryByText(/Die Einladung wurde per E-Mail eingereiht/)).not.toBeInTheDocument();
    });

    it('defaults to link without an address and disables e-mail delivery until one is entered', async () => {
        const user = userEvent.setup();
        // A distinct name keeps SWR's module-global cache from serving the
        // addressed fixture of the earlier tests under the same query key.
        const annaWithoutEmail: Customer = {
            ...anna,
            id: 'customer-anna-without-email',
            name: 'Bea Ohne Mail',
            email: null,
        };
        installCustomerFetch([annaWithoutEmail]);
        mocks.addContractSigner.mockResolvedValue({
            success: true,
            signer: {
                id: 'signer-1',
                contract_id: CONTRACT_ID,
                name: 'Anna Müller',
                email: 'nachgereicht@example.test',
                delivery: 'email',
                roles: ['Model'],
                status: 'invited',
                signed_at: null,
                created_at: '2026-01-02T00:00:00Z',
            },
            sign_link: 'https://portal.example/contracts/sign/sign-token-123',
            delivery: 'email',
            mail_sent: true,
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        const signerSearch = within(screen.getByTestId('signer-customer-search')).getByRole('combobox');
        await user.type(signerSearch, 'Bea');
        await user.click(await screen.findByRole('option', {name: /Bea Ohne Mail/}, {timeout: 3000}));

        // No address → link default, and the e-mail option cannot be submitted
        // until an address exists.
        expect(screen.getByTestId('signer-email')).toHaveValue('');
        expect(screen.getByTestId('signer-delivery-link')).toBeChecked();
        await user.click(screen.getByTestId('signer-delivery-email'));
        expect(screen.getByTestId('signer-email-required')).toBeInTheDocument();
        expect(screen.getByTestId('add-signer-button')).toBeDisabled();

        await user.type(screen.getByTestId('signer-email'), 'nachgereicht@example.test');
        expect(screen.queryByTestId('signer-email-required')).not.toBeInTheDocument();
        expect(screen.getByTestId('add-signer-button')).toBeEnabled();

        await user.click(screen.getByTestId('add-signer-button'));

        await waitFor(() => expect(mocks.addContractSigner).toHaveBeenCalledWith(
            CONTRACT_ID,
            {
                customer_id: 'customer-anna-without-email',
                roles: ['Model'],
                delivery: 'email',
                email: 'nachgereicht@example.test',
            },
        ));
    });

    it('replaces the role selection when multiple roles are disabled', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        mocks.contracts = [{...draftContract, available_roles: ['Model', 'Fotograf']}];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByTestId('signer-role-Model'));
        expect(screen.getByTestId('signer-role-Model')).toBeChecked();
        await user.click(screen.getByTestId('signer-role-Fotograf'));
        expect(screen.getByTestId('signer-role-Fotograf')).toBeChecked();
        expect(screen.getByTestId('signer-role-Model')).not.toBeChecked();
    });

    it('adds the logged-in staff user with one click and shows the returned link', async () => {
        const user = userEvent.setup();
        installCustomerFetch([anna]);
        mocks.addSelfContractSigner.mockResolvedValue({
            success: true,
            signer: {...invitedSigner, roles: ['Fotograf']},
            sign_link: 'https://portal.example/contracts/sign/self-token-123',
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByTestId('add-self-signer-button'));

        // The endpoint gets only the contract id: the server resolves the role.
        await waitFor(() => expect(mocks.addSelfContractSigner).toHaveBeenCalledWith(CONTRACT_ID));
        expect(mocks.addSelfContractSigner).toHaveBeenCalledTimes(1);
        expect(await screen.findByTestId('signer-sign-link'))
            .toHaveValue('https://portal.example/contracts/sign/self-token-123');
        await waitFor(() => expect(mocks.fetchContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(mocks.mutateList).toHaveBeenCalled());
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Du wurdest als Unterzeichner hinzugefügt.');
    });

    it('loads an existing signer personal link from the row action', async () => {
        const user = userEvent.setup();
        installCustomerFetch([]);
        mocks.contracts = [{...draftContract, signers: [invitedSigner, signedSigner]}];
        mocks.fetchContract.mockResolvedValue(mocks.contracts[0]);
        mocks.getContractSignerLink.mockResolvedValue({
            success: true,
            signer_id: invitedSigner.id,
            sign_link: 'https://portal.example/contracts/sign/personal-token-1',
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        // A signed party no longer needs a link.
        expect(screen.queryByTestId(`signer-link-${signedSigner.id}`)).not.toBeInTheDocument();

        await user.click(screen.getByTestId(`signer-link-${invitedSigner.id}`));

        await waitFor(() => expect(mocks.getContractSignerLink).toHaveBeenCalledWith(CONTRACT_ID, invitedSigner.id));
        expect(await screen.findByTestId('signer-personal-link'))
            .toHaveValue('https://portal.example/contracts/sign/personal-token-1');
        expect(screen.getByText('Persönlicher Link für Anna Müller')).toBeInTheDocument();
    });
});
