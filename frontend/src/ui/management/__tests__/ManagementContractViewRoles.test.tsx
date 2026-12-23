import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const ROLES_REQUIRED_MESSAGE =
    'Mindestens eine Rolle ist erforderlich. Bitte füge mindestens eine Rolle hinzu, bevor du speicherst oder den Vertrag zur Unterschrift öffnest.';
const EMPTY_ROLES_HINT =
    'Keine Rollen definiert. Mindestens eine Rolle muss definiert sein, bevor der Vertrag gespeichert und zur Unterschrift geöffnet werden kann.';
const ROLES_HINT =
    'Unterzeichner wählen beim Beitritt eine der definierten Rollen. Ohne definierte Rolle kann niemand beitreten.';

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
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView roles (VT-01)', () => {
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

    // The admin wording must mirror the public join behaviour pinned in
    // ContractJoinView.test.tsx: joining requires choosing a role from
    // `available_roles`, so a role-less contract can never be joined.
    it('describes the role requirement in both the empty and the non-empty branch', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));

        expect(screen.getByText(EMPTY_ROLES_HINT)).toBeInTheDocument();
        expect(screen.getByText(ROLES_HINT)).toBeInTheDocument();
        expect(screen.queryByText(/ohne Rollenzuweisung beitreten/)).not.toBeInTheDocument();

        await user.type(screen.getByPlaceholderText('z.B. Fotograf, Model, Agentur'), 'Model');
        await user.click(screen.getByRole('button', {name: /Hinzufügen/}));

        expect(screen.queryByText(EMPTY_ROLES_HINT)).not.toBeInTheDocument();
        expect(screen.getByText(ROLES_HINT)).toBeInTheDocument();
        expect(screen.queryByText(/ohne Rollenzuweisung beitreten/)).not.toBeInTheDocument();
    });

    it('blocks creating a contract without roles with a German message', async () => {
        const user = userEvent.setup();
        renderAt('/admin-contracts');

        await user.click(screen.getByRole('button', {name: /Neuer Vertrag/}));
        await user.click(screen.getByRole('button', {name: /Vertrag erstellen/}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', ROLES_REQUIRED_MESSAGE));
        expect(mocks.createContract).not.toHaveBeenCalled();
    });

    it('blocks opening the contract for signing without roles before any confirmation or API call', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...draftContract, available_roles: []}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /Vertrag jetzt unterzeichnen/}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', ROLES_REQUIRED_MESSAGE));
        expect(mocks.confirm).not.toHaveBeenCalled();
        expect(mocks.openContract).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', {name: /Entwurf speichern/}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledTimes(2));
        expect(mocks.updateContract).not.toHaveBeenCalled();
    });

    // VT-19: opening a contract must not be mouse-only — the list row carries
    // a real button (focusable, keyboard-operable) with an accessible name.
    // VT-05: the touch-first admin actions are 44px targets.
    it('opens a contract via a real keyboard-operable button with a 44px target (VT-19/VT-05)', async () => {
        const user = userEvent.setup();
        mocks.contracts = [draftContract];

        renderAt('/admin-contracts');

        const newContractButton = screen.getByRole('button', {name: /Neuer Vertrag/});
        expect(newContractButton).toHaveClass('min-h-11');

        const openButton = await screen.findByRole('button', {name: 'Vertrag öffnen'});
        expect(openButton).toHaveClass('min-h-11');
        await user.click(openButton);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
    });

    it('opens the contract for signing when a role is defined', async () => {
        const user = userEvent.setup();
        mocks.contracts = [draftContract];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /Vertrag jetzt unterzeichnen/}));

        await waitFor(() => expect(mocks.openContract).toHaveBeenCalledWith(CONTRACT_ID));
    });
});
