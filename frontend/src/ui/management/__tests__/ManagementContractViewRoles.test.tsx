import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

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
    identity_document_required: false,
    join_token: null,
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
};

const mocks = vi.hoisted(() => ({
    contracts: [] as Contract[],
    createContract: vi.fn(),
    updateContract: vi.fn(),
    openContract: vi.fn(),
    mutateList: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        createContract: mocks.createContract,
        updateContract: mocks.updateContract,
        openContract: mocks.openContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<ManagementContractView />} />
                <Route path="/admin-contracts/new" element={<ManagementContractView />} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView roles (#508)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [];
        mocks.createContract.mockResolvedValue(draftContract);
        mocks.updateContract.mockResolvedValue(draftContract);
        mocks.openContract.mockResolvedValue({
            success: true,
            join_link: 'https://portal.example/contracts/join/join-token',
            contract: {...draftContract, status: 'active'},
        });
        mocks.mutateList.mockResolvedValue(undefined);
    });

    it('renders no role editor, no signer role checkboxes and no role-required message', async () => {
        const user = userEvent.setup();
        mocks.contracts = [draftContract];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.queryByText('Rollen (verfügbar für Unterzeichner)')).not.toBeInTheDocument();
        expect(screen.queryByPlaceholderText('z.B. Fotograf, Model, Agentur')).not.toBeInTheDocument();
        expect(screen.queryByText(/Mindestens eine Rolle ist erforderlich/)).not.toBeInTheDocument();
        expect(screen.queryByTestId('signer-role-Model')).not.toBeInTheDocument();
        expect(screen.queryByText('Mehrere Rollen pro Unterzeichner erlauben')).not.toBeInTheDocument();

        // #531: the editor shows no role columns or legacy role values.
        expect(screen.queryByRole('columnheader', {name: 'Rollen'})).not.toBeInTheDocument();
        expect(screen.queryByText('Model')).not.toBeInTheDocument();

        // Saving never sends role fields.
        await user.click(screen.getByRole('button', {name: /Entwurf speichern/}));
        await waitFor(() => expect(mocks.updateContract).toHaveBeenCalled());
        const payload = mocks.updateContract.mock.calls[0][1] as Record<string, unknown>;
        expect(payload.available_roles).toBeUndefined();
        expect(payload.allow_multiple_roles_per_signer).toBeUndefined();
    });

    it('creates a contract without a role list', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts/new');

        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(mocks.createContract).toHaveBeenCalled());
        const payload = mocks.createContract.mock.calls[0][0] as Record<string, unknown>;
        expect(payload.available_roles).toBeUndefined();
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Vertrag wurde erstellt.');
    });

    it('opens the contract for signing without a role gate', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...draftContract, available_roles: []}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /Vertrag jetzt unterzeichnen/}));

        await waitFor(() => expect(mocks.openContract).toHaveBeenCalledWith(CONTRACT_ID));
        expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('Du unterschreibst dabei selbst als Fotograf'),
        }));
        expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('Einladungen an die Kunden mit E-Mail-Zustellung werden versendet'),
        }));
    });

    // VT-19: opening a contract must not be mouse-only — the list row carries
    // real links (focusable, keyboard-operable) with accessible names.
    // VT-05: the touch-first admin actions are 44px targets.
    it('opens a contract via a real keyboard-operable link with a 44px target (VT-19/VT-05)', async () => {
        const user = userEvent.setup();
        mocks.contracts = [draftContract];

        renderAt('/admin-contracts');

        const newContractLink = screen.getByRole('link', {name: /Neuer Vertrag/});
        expect(newContractLink).toHaveClass('min-h-11');

        // #531: the overview row carries an accessible edit link with a 44px target.
        const openLink = await screen.findByRole('link', {name: `Vertrag bearbeiten: Ohne Titel`});
        expect(openLink).toHaveClass('min-h-11', 'min-w-11');
        await user.click(openLink);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
    });
});
