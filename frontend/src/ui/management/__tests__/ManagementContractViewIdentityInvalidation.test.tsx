import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import {
    fetchContract,
    invalidateContractIdentity,
    type Contract,
    type ContractSigner,
} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const DEADLINE = '2026-12-10T10:00:00+00:00';

function signer(id: string, name: string, invalidated = false): ContractSigner {
    return {
        id,
        contract_id: CONTRACT_ID,
        name,
        email: `${id}@example.com`,
        roles: ['Model'],
        status: invalidated ? 'joined' : 'signed',
        signed_at: invalidated ? null : '2026-12-08T10:00:00+00:00',
        created_at: '2026-12-07T10:00:00+00:00',
        identity_document_status: invalidated ? 'verified' : 'verified',
        identity_document_valid: !invalidated,
        identity_document_invalidated_at: invalidated ? '2026-12-08T11:00:00+00:00' : null,
    };
}

function activeContract(signers: ContractSigner[]): Contract {
    return {
        id: CONTRACT_ID,
        type: 'contract',
        status: 'active',
        billing_details: null,
        items: [],
        discounts: [],
        total: 0,
        terms_html: '<p>Vertrag</p>',
        available_roles: ['Model'],
        allow_multiple_roles_per_signer: false,
        identity_document_required: true,
        join_token: 'join-token',
        closes_at: null,
        resign_deadline_at: null,
        template_id: null,
        expires_at: null,
        created_at: '2026-12-01T00:00:00Z',
        updated_at: '2026-12-08T00:00:00Z',
        signers,
        // Server read model (#509): final only with a customer party and every
        // party signed; the fixture mirrors exactly that rule.
        is_fully_signed: signers.length > 0 && signers.every(candidate => candidate.status === 'signed'),
    };
}

const mocks = vi.hoisted(() => ({
    contracts: [] as Contract[],
    isAdmin: true,
    isSuperAdmin: false,
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async importOriginal => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: vi.fn()}),
        fetchContract: vi.fn(),
        invalidateContractIdentity: vi.fn(),
    };
});
vi.mock('../../../logic/usePermissions', () => ({
    usePermissions: () => ({isAdmin: mocks.isAdmin, isSuperAdmin: mocks.isSuperAdmin}),
}));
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

describe('ManagementContractView identity invalidation', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.isAdmin = true;
        mocks.isSuperAdmin = true;
        mocks.showToast.mockReset();
        vi.mocked(fetchContract).mockResolvedValue(activeContract([
            signer('signer-1', 'Anna Müller', true),
            signer('signer-2', 'Bernd Schmidt'),
        ]));
        vi.mocked(invalidateContractIdentity).mockResolvedValue({
            success: true,
            resign_deadline_at: DEADLINE,
            document_ids: [7],
            restart: false,
        });
    });

    // VT-10: an already invalidated document cannot be invalidated again —
    // the UI says so instead of offering a button that must fail.
    it('shows the document status and the re-sign deadline without a repeat invalidation offer (VT-10)', async () => {
        mocks.contracts = [activeContract([signer('signer-1', 'Anna Müller', true)])];
        mocks.contracts[0].resign_deadline_at = DEADLINE;

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getAllByTestId('identity-status')[0]).toHaveTextContent('Für ungültig erklärt');
        expect(screen.getByText(new Date(DEADLINE).toLocaleString('de-DE'))).toBeInTheDocument();
        expect(screen.getByTestId('identity-invalidate-unavailable')).toHaveTextContent('Bereits für ungültig erklärt');
        expect(screen.queryByTestId('identity-invalidate-button')).not.toBeInTheDocument();
    });

    it('explains instead of offering invalidation when no valid document exists (VT-10)', async () => {
        const noDocument: ContractSigner = {
            ...signer('signer-3', 'Clara Frisch'),
            identity_document_valid: false,
            identity_document_status: 'none',
        };
        mocks.contracts = [activeContract([noDocument])];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('identity-status')).toHaveTextContent('Kein gültiger Nachweis');
        expect(screen.getByTestId('identity-invalidate-unavailable')).toHaveTextContent('Kein gültiges Ausweisdokument vorhanden');
        expect(screen.queryByTestId('identity-invalidate-button')).not.toBeInTheDocument();
    });

    it('shows the re-sign deadline only on the invalidated signer row', async () => {
        mocks.contracts = [activeContract([
            signer('signer-1', 'Anna Müller', true),
            signer('signer-2', 'Bernd Schmidt'),
        ])];
        mocks.contracts[0].resign_deadline_at = DEADLINE;

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getAllByText(new Date(DEADLINE).toLocaleString('de-DE'))).toHaveLength(1);
    });

    it('does not expose the contract view to a non-super-admin', async () => {
        // ManagementContractView itself is gated to super admins; the
        // invalidation action inherits that gate and the server stays
        // authoritative for admin/super-admin rights.
        mocks.isAdmin = true;
        mocks.isSuperAdmin = false;
        mocks.contracts = [activeContract([signer('signer-1', 'Anna Müller', true)])];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Keine Berechtigung.')).toBeInTheDocument();
        expect(screen.queryByTestId('identity-invalidate-button')).not.toBeInTheDocument();
    });

    it('invalidates through the dialog and refreshes the signer status', async () => {
        const user = userEvent.setup();
        mocks.contracts = [activeContract([
            signer('signer-1', 'Anna Müller'),
            signer('signer-2', 'Bernd Schmidt'),
        ])];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        await screen.findByText('Vertrag bearbeiten');
        await user.click(screen.getAllByTestId('identity-invalidate-button')[0]);
        await user.selectOptions(screen.getByTestId('identity-invalidation-reason'), 'document_incorrect');
        await user.type(screen.getByTestId('identity-invalidation-text'), 'Der Name auf dem Ausweis ist falsch.');
        await user.click(screen.getByTestId('identity-invalidation-confirm'));

        await waitFor(() => expect(invalidateContractIdentity).toHaveBeenCalledWith(CONTRACT_ID, 'signer-1', {
            reason_code: 'document_incorrect',
            reason_text: 'Der Name auf dem Ausweis ist falsch.',
            restart: false,
        }));
        await waitFor(() => expect(fetchContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(screen.getAllByTestId('identity-status')[0]).toHaveTextContent('Für ungültig erklärt'));
        expect(mocks.showToast).not.toHaveBeenCalledWith('error', expect.anything());
    });

    // An active contract stays editable until every party signed. Saving a
    // content change with existing signatures invalidates them, so the editor
    // warns first; once every party signed the contract is final.
    it('warns before an edit invalidates signatures and blocks the final edit', async () => {
        mocks.contracts = [activeContract([
            signer('signer-1', 'Anna Müller'),
            signer('signer-2', 'Bernd Schmidt', true),
        ])];
        const mixed = renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        const warning = screen.getByTestId('contract-edit-invalidation-warning');
        expect(warning).toHaveAttribute('role', 'status');
        expect(warning).toHaveTextContent('Dieser Vertrag hat bereits Unterschriften. Beim Speichern werden diese ungültig und alle Parteien müssen die neue Fassung erneut unterschreiben.');
        expect(screen.getByRole('button', {name: /Änderungen speichern/})).toBeEnabled();
        expect(screen.queryByTestId('contract-final-hint')).not.toBeInTheDocument();
        mixed.unmount();

        mocks.contracts = [activeContract([
            signer('signer-1', 'Anna Müller'),
            signer('signer-2', 'Bernd Schmidt'),
        ])];
        const final = renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        expect(screen.getByTestId('contract-final-hint'))
            .toHaveTextContent('Alle Parteien haben unterschrieben – der Vertrag ist endgültig.');
        expect(screen.getByRole('button', {name: /Änderungen speichern/})).toBeDisabled();
        expect(screen.queryByTestId('contract-edit-invalidation-warning')).not.toBeInTheDocument();
        final.unmount();

        // Without signers nothing is final: saving stays possible.
        mocks.contracts = [activeContract([])];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByRole('button', {name: /Änderungen speichern/})).toBeEnabled();
        expect(screen.queryByTestId('contract-final-hint')).not.toBeInTheDocument();
    });

    // VT-16: on phones the signer table scrolls horizontally, so the action
    // column must stay pinned and visible and a scroll hint must be present
    // (in addition to the main-list hint).
    it('pins the signer action column and shows a mobile scroll hint (VT-16)', async () => {
        mocks.contracts = [activeContract([signer('signer-1', 'Anna Müller')])];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        const actionCells = screen.getAllByTestId('signer-action-cell');
        expect(actionCells).toHaveLength(1);
        expect(actionCells[0]).toHaveClass('sticky', 'right-0');
        // Main contract list hint + signer-table hint.
        expect(screen.getAllByText('Seitlich wischen für weitere Spalten.').length).toBeGreaterThanOrEqual(2);
    });
});
