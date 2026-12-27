import {StrictMode} from 'react';
import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation, useNavigate} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract, ContractSigner} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const SIGNER_ID = 'a1a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const emailSigner: ContractSigner = {
    id: SIGNER_ID,
    contract_id: CONTRACT_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    delivery: 'email',
    roles: ['Kunde'],
    party_kind: 'customer',
    status: 'invited',
    signed_at: null,
    created_at: '2026-01-01T00:00:00Z',
};

function contractFixture(overrides: Partial<Contract> = {}): Contract {
    return {
        id: CONTRACT_ID,
        type: 'contract',
        status: 'draft',
        billing_details: null,
        items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 14900}],
        discounts: [],
        total: 14900,
        terms_html: '<p>Vertragstext</p>',
        identity_document_required: false,
        join_token: null,
        closes_at: null,
        template_id: null,
        expires_at: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

const mocks = vi.hoisted(() => ({
    contracts: [] as Contract[],
    createContract: vi.fn(),
    updateContract: vi.fn(),
    reopenContract: vi.fn(),
    resendContractSignerInvitation: vi.fn(),
    openContract: vi.fn(),
    addSelfContractSigner: vi.fn(),
    fetchContract: vi.fn(),
    mutateList: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({
            contracts: mocks.contracts,
            isLoading: false,
            error: undefined,
            mutate: mocks.mutateList,
        }),
        createContract: mocks.createContract,
        updateContract: mocks.updateContract,
        reopenContract: mocks.reopenContract,
        resendContractSignerInvitation: mocks.resendContractSignerInvitation,
        openContract: mocks.openContract,
        addSelfContractSigner: mocks.addSelfContractSigner,
        fetchContract: mocks.fetchContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

function NavigationProbe() {
    const {pathname, search} = useLocation();
    const navigate = useNavigate();
    return (
        <div>
            <output data-testid="location">{`${pathname}${search}`}</output>
            <button type="button" onClick={() => navigate(`/admin-contracts?contract=${CONTRACT_ID}`)}>Open saved</button>
            <button type="button" onClick={() => navigate('/admin-contracts/new')}>Open new</button>
        </div>
    );
}

function editorRoutes(path: string) {
    return (
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<><ManagementContractView /><NavigationProbe /></>} />
                <Route path="/admin-contracts/new" element={<><ManagementContractView /><NavigationProbe /></>} />
                <Route path="/admin-contracts/view/:contractId" element={<><ManagementContractView /><NavigationProbe /></>} />
            </Routes>
        </MemoryRouter>
    );
}

function renderAt(path: string) {
    return renderWithProviders(editorRoutes(path));
}

describe('ManagementContractEditor title, reopen and resend (#531)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [];
        mocks.confirm.mockResolvedValue(true);
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.createContract.mockResolvedValue(contractFixture({title: 'Herbstshooting 2026'}));
        mocks.updateContract.mockImplementation(async (id: string, payload: {title?: string | null}) =>
            contractFixture({id, title: payload.title ?? null}));
        mocks.reopenContract.mockResolvedValue({
            success: true,
            contract: contractFixture({status: 'draft', title: 'Wieder geöffnet', can_reopen: false}),
        });
        mocks.resendContractSignerInvitation.mockResolvedValue({success: true});
        mocks.openContract.mockResolvedValue({
            success: true,
            join_link: 'https://portal.example/contracts/join/join-token',
            contract: contractFixture({status: 'active'}),
        });
        mocks.addSelfContractSigner.mockResolvedValue({
            success: true,
            signer: emailSigner,
            sign_link: 'https://portal.example/contracts/sign/self-token',
            delivery: 'link',
            mail_sent: false,
        });
        mocks.fetchContract.mockImplementation(async (id: string) => contractFixture({id, status: 'active'}));
    });

    it('includes the title in the create payload', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts/new');

        await user.type(screen.getByTestId('contract-title-input'), 'Herbstshooting 2026');
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(mocks.createContract).toHaveBeenCalledWith(
            expect.objectContaining({title: 'Herbstshooting 2026'}),
        ));
    });

    it('includes the trimmed title in the update payload', async () => {
        const user = userEvent.setup();
        mocks.contracts = [contractFixture({title: 'Alter Titel'})];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        const titleInput = await screen.findByTestId('contract-title-input');
        expect(titleInput).toHaveValue('Alter Titel');
        await user.clear(titleInput);
        await user.type(titleInput, '  Neuer Titel  ');
        await user.click(screen.getByRole('button', {name: /Entwurf speichern/}));

        await waitFor(() => expect(mocks.updateContract).toHaveBeenCalledWith(
            CONTRACT_ID,
            expect.objectContaining({title: 'Neuer Titel'}),
        ));
    });

    it('reopens a closed contract into the draft state and shows the read-only view link', async () => {
        const user = userEvent.setup();
        mocks.contracts = [contractFixture({
            status: 'closed',
            title: 'Geschlossener Vertrag',
            can_reopen: true,
            signers: [emailSigner],
        })];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByTestId('contract-reopen-button')).toBeInTheDocument();
        expect(screen.getByTestId('contract-view-link')).toHaveAttribute('href', `/admin-contracts/view/${CONTRACT_ID}`);

        await user.click(screen.getByTestId('contract-reopen-button'));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
            confirmText: 'Wieder öffnen',
        })));
        await waitFor(() => expect(mocks.reopenContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(mocks.mutateList).toHaveBeenCalled());
        expect(screen.getByTestId('contract-title-input')).toHaveValue('Wieder geöffnet');
        expect(screen.getByRole('button', {name: /Entwurf speichern/})).toBeInTheDocument();
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Vertrag wurde wieder geöffnet und befindet sich jetzt im Entwurfsstatus.',
        );
    });

    it('resends an invitation from the signer row of an active contract', async () => {
        const user = userEvent.setup();
        mocks.contracts = [contractFixture({
            status: 'active',
            signers: [emailSigner],
        })];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        const resendButton = await screen.findByTestId(`signer-resend-${SIGNER_ID}`);
        await user.click(resendButton);

        await waitFor(() => expect(mocks.resendContractSignerInvitation).toHaveBeenCalledWith(
            CONTRACT_ID,
            SIGNER_ID,
        ));
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Einladung wurde erneut per E-Mail an Anna Müller eingereiht.',
        );
    });

    it('disables the resend button while an invitation is in flight', async () => {
        const user = userEvent.setup();
        let resolveResend!: (value: {success: boolean}) => void;
        mocks.resendContractSignerInvitation.mockImplementation(() => new Promise((resolve) => {
            resolveResend = resolve;
        }));
        mocks.contracts = [contractFixture({status: 'active', signers: [emailSigner]})];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        const resendButton = await screen.findByTestId(`signer-resend-${SIGNER_ID}`);
        await user.click(resendButton);

        expect(resendButton).toBeDisabled();
        expect(mocks.resendContractSignerInvitation).toHaveBeenCalledTimes(1);
        await user.click(resendButton);
        expect(mocks.resendContractSignerInvitation).toHaveBeenCalledTimes(1);

        resolveResend({success: true});
        await waitFor(() => expect(resendButton).toBeEnabled());
    });

    it('hides resend for withdrawn and expired active contracts', async () => {
        mocks.contracts = [contractFixture({
            status: 'active',
            withdrawal: {received_at: '2026-01-02T00:00:00Z', request_count: 1},
            closes_at: '2099-01-01T00:00:00Z',
            signers: [emailSigner],
        })];
        const {unmount} = renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.queryByTestId(`signer-resend-${SIGNER_ID}`)).not.toBeInTheDocument();
        unmount();

        mocks.contracts = [contractFixture({
            status: 'active',
            expires_at: '2020-01-01T00:00:00Z',
            closes_at: '2099-01-01T00:00:00Z',
            signers: [emailSigner],
        })];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.queryByTestId(`signer-resend-${SIGNER_ID}`)).not.toBeInTheDocument();
    });

    it('navigates to the created contract URL and resets state on in-place route transitions', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts/new');

        await user.type(screen.getByTestId('contract-title-input'), 'Herbstshooting 2026');
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(screen.getByTestId('location'))
            .toHaveTextContent(`/admin-contracts?contract=${CONTRACT_ID}`));
        expect(screen.getByTestId('contract-title-input')).toHaveValue('Herbstshooting 2026');

        await user.click(screen.getByRole('button', {name: 'Open new'}));
        await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/admin-contracts/new'));
        expect(screen.getByTestId('contract-title-input')).toHaveValue('');
        expect(screen.getByRole('button', {name: /Vertrag erstellen/})).toBeInTheDocument();

        mocks.contracts = [contractFixture({title: 'Gespeicherter Titel'})];
        await user.click(screen.getByRole('button', {name: 'Open saved'}));
        await waitFor(() => expect(screen.getByTestId('location'))
            .toHaveTextContent(`/admin-contracts?contract=${CONTRACT_ID}`));
        await waitFor(() => expect(screen.getByTestId('contract-title-input')).toHaveValue('Gespeicherter Titel'));
    });

    it('presents the group link separately from personal links for known parties', async () => {
        const user = userEvent.setup();
        mocks.contracts = [contractFixture({status: 'draft', signers: []})];
        mocks.openContract.mockResolvedValueOnce({
            success: true,
            join_link: 'https://portal.example/contracts/join/join-token',
            contract: contractFixture({status: 'active', signers: [emailSigner]}),
        });
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByTestId('contract-title-input')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: 'Vertrag jetzt unterzeichnen'}));
        expect(await screen.findByRole('button', {name: 'Gruppen-Link kopieren'})).toHaveTextContent('Kopieren');
        expect(screen.getByText('Für weitere, noch nicht angelegte Parteien (Gruppe):')).toBeInTheDocument();
        expect(screen.getByTestId(`signer-link-${SIGNER_ID}`)).toBeInTheDocument();

        await user.click(screen.getByTestId('add-self-signer-button'));
        expect(await screen.findByRole('button', {name: 'Unterschrifts-Link kopieren'})).toHaveTextContent('Kopieren');

        expect(screen.queryByRole('button', {name: 'Kopieren'})).not.toBeInTheDocument();
    });

    it('does not overwrite a just-created contract when a stale list revalidates', async () => {
        const user = userEvent.setup();
        mocks.contracts = [];
        mocks.createContract.mockResolvedValue(contractFixture({title: 'Erstellter Vertrag'}));
        const view = renderAt('/admin-contracts/new');

        await user.type(screen.getByTestId('contract-title-input'), 'Erstellter Vertrag');
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));
        await waitFor(() => expect(screen.getByTestId('location'))
            .toHaveTextContent(`/admin-contracts?contract=${CONTRACT_ID}`));

        // The list from /new catches up with the created contract on revalidation.
        mocks.contracts = [contractFixture({title: 'Server-Fassung'})];
        view.rerender(editorRoutes('/admin-contracts/new'));

        expect(screen.getByTestId('contract-title-input')).toHaveValue('Erstellter Vertrag');
        await user.type(screen.getByTestId('contract-title-input'), ' – eigene Änderung');
        await waitFor(() => expect(screen.getByTestId('contract-title-input'))
            .toHaveValue('Erstellter Vertrag – eigene Änderung'));
    });

    it('opens the editor from the overview under StrictMode with an already loaded list', async () => {
        const user = userEvent.setup();
        mocks.contracts = [contractFixture({title: 'Herbstshooting 2026'})];
        renderWithProviders(<StrictMode>{editorRoutes('/admin-contracts')}</StrictMode>);

        await user.click(screen.getByTestId(`contract-edit-${CONTRACT_ID}`));
        expect(await screen.findByTestId('contract-title-input')).toHaveValue('Herbstshooting 2026');
    });
});
