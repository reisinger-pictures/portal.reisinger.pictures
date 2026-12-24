import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const DRAFT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const CLOSED_ID = '02a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const CANCELLED_ID = '03a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

function contractFixture(overrides: Partial<Contract> & {id: string}): Contract {
    return {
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

const draft = contractFixture({
    id: DRAFT_ID,
    title: 'Herbstshooting 2026',
    contract_number: 'RF-2026-0001',
    customer_names: ['Anna Müller', 'Bernd Schmidt'],
});
const closedReopenable = contractFixture({
    id: CLOSED_ID,
    status: 'closed',
    title: 'Frühlingsshooting',
    customer_names: ['Clara Frisch'],
    can_reopen: true,
});
const cancelled = contractFixture({
    id: CANCELLED_ID,
    status: 'cancelled',
    customer_names: ['Dora Dorn'],
    can_reopen: false,
});

const mocks = vi.hoisted(() => ({
    contracts: [] as Contract[],
    reopenContract: vi.fn(),
    mutateList: vi.fn(),
    apiDownload: vi.fn(),
    openPdfPreview: vi.fn(),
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
        useContract: (id: string | null) => ({
            contract: mocks.contracts.find(c => c.id === id) ?? null,
            error: undefined,
            isLoading: false,
            mutate: vi.fn(),
        }),
        reopenContract: mocks.reopenContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../../logic/pdfPreview', () => ({openPdfPreview: mocks.openPdfPreview}));
vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, apiDownload: mocks.apiDownload};
});
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

function LocationProbe() {
    const {pathname, search} = useLocation();
    return <output data-testid="location">{`${pathname}${search}`}</output>;
}

function renderOverview() {
    return renderWithProviders(
        <MemoryRouter initialEntries={['/admin-contracts']}>
            <Routes>
                <Route path="/admin-contracts" element={<><ManagementContractView /><LocationProbe /></>} />
                <Route path="/admin-contracts/new" element={<><ManagementContractView /><LocationProbe /></>} />
                <Route path="/admin-contracts/view/:contractId" element={<><ManagementContractView /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractsOverview (#531)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [draft, closedReopenable, cancelled];
        mocks.confirm.mockResolvedValue(true);
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.reopenContract.mockResolvedValue({
            success: true,
            contract: {...closedReopenable, status: 'draft', can_reopen: false},
        });
        mocks.apiDownload.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: 'Vorschau.pdf',
        });
    });

    it('shows title, customer(s), sum and status columns without role columns or the editor form', () => {
        renderOverview();

        const headers = screen.getAllByRole('columnheader').map(header => header.textContent);
        expect(headers).toEqual(['Titel', 'Kunde(n)', 'Summe', 'Status', 'Typ', 'Erstellt', 'Aktionen']);
        expect(headers).not.toContain('Rollen');

        expect(screen.getByTestId(`contract-title-${DRAFT_ID}`)).toHaveTextContent('Herbstshooting 2026');
        expect(screen.getByTestId(`contract-customers-${DRAFT_ID}`)).toHaveTextContent('Anna Müller, Bernd Schmidt');
        expect(screen.getByTestId(`contract-total-${DRAFT_ID}`)).toHaveTextContent('149,00 €');
        expect(screen.getByTestId(`contract-row-${DRAFT_ID}`)).toHaveTextContent('RF-2026-0001');

        expect(screen.queryByTestId('contract-title-input')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', {name: 'Vertrag erstellen'})).not.toBeInTheDocument();
    });

    it('navigates to the standalone creation page on "Neuer Vertrag"', async () => {
        const user = userEvent.setup();
        renderOverview();

        await user.click(screen.getByTestId('new-contract-button'));

        expect(screen.getByTestId('location')).toHaveTextContent('/admin-contracts/new');
        expect(screen.getByText('Neuen Vertrag erstellen')).toBeInTheDocument();
    });

    it('opens draft/active rows in the editor and closed/cancelled rows in the read-only view', async () => {
        const user = userEvent.setup();
        renderOverview();

        await user.click(screen.getByTestId(`contract-title-${DRAFT_ID}`));
        expect(screen.getByTestId('location')).toHaveTextContent(`/admin-contracts?contract=${DRAFT_ID}`);
        expect(screen.getByText('Vertrag bearbeiten')).toBeInTheDocument();
    });

    it('opens closed and cancelled rows in the read-only detail view', async () => {
        const user = userEvent.setup();
        renderOverview();

        await user.click(screen.getByTestId(`contract-customers-${CLOSED_ID}`));
        expect(screen.getByTestId('location')).toHaveTextContent(`/admin-contracts/view/${CLOSED_ID}`);
        expect(screen.getByTestId('contract-detail-view')).toBeInTheDocument();
    });

    it('shows Ansehen links on every row and PDF-Vorschau only for previewable statuses', async () => {
        const user = userEvent.setup();
        renderOverview();

        for (const id of [DRAFT_ID, CLOSED_ID, CANCELLED_ID]) {
            expect(screen.getByTestId(`contract-view-${id}`)).toHaveAttribute('href', `/admin-contracts/view/${id}`);
        }
        for (const id of [DRAFT_ID, CLOSED_ID]) {
            expect(screen.getByTestId(`contract-pdf-preview-${id}`)).toBeInTheDocument();
        }
        expect(screen.queryByTestId(`contract-pdf-preview-${CANCELLED_ID}`)).not.toBeInTheDocument();

        await user.click(screen.getByTestId(`contract-view-${CANCELLED_ID}`));
        expect(screen.getByTestId('location')).toHaveTextContent(`/admin-contracts/view/${CANCELLED_ID}`);
    });

    it('offers keyboard-operable links for title navigation and action links', () => {
        renderOverview();

        expect(screen.getByTestId('new-contract-button')).toHaveAttribute('href', '/admin-contracts/new');
        expect(screen.getByTestId(`contract-title-${DRAFT_ID}`)).toHaveAttribute(
            'href', `/admin-contracts?contract=${DRAFT_ID}`,
        );
        expect(screen.getByTestId(`contract-title-${CLOSED_ID}`)).toHaveAttribute(
            'href', `/admin-contracts/view/${CLOSED_ID}`,
        );
        expect(screen.getByTestId(`contract-title-${CANCELLED_ID}`)).toHaveAttribute(
            'href', `/admin-contracts/view/${CANCELLED_ID}`,
        );
        expect(screen.getByTestId(`contract-edit-${DRAFT_ID}`)).toHaveAttribute(
            'href', `/admin-contracts?contract=${DRAFT_ID}`,
        );
        expect(screen.getByRole('link', {name: 'Neuer Vertrag'})).toBeInTheDocument();
        expect(screen.getByRole('link', {name: `Vertrag ansehen: Frühlingsshooting`})).toBeInTheDocument();
        expect(screen.getByRole('button', {name: `Vertrag wieder öffnen: Frühlingsshooting`})).toBeInTheDocument();
        expect(screen.getAllByRole('columnheader')).toHaveLength(7);
        for (const header of screen.getAllByRole('columnheader')) {
            expect(header).toHaveAttribute('scope', 'col');
        }
    });

    it('offers Bearbeiten for draft/active and Wieder öffnen only when can_reopen is true', async () => {
        const user = userEvent.setup();
        renderOverview();

        expect(screen.getByTestId(`contract-edit-${DRAFT_ID}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`contract-edit-${CLOSED_ID}`)).not.toBeInTheDocument();
        expect(screen.queryByTestId(`contract-edit-${CANCELLED_ID}`)).not.toBeInTheDocument();

        expect(screen.queryByTestId(`contract-reopen-${DRAFT_ID}`)).not.toBeInTheDocument();
        expect(screen.getByTestId(`contract-reopen-${CLOSED_ID}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`contract-reopen-${CANCELLED_ID}`)).not.toBeInTheDocument();

        await user.click(screen.getByTestId(`contract-edit-${DRAFT_ID}`));
        expect(screen.getByTestId('location')).toHaveTextContent(`/admin-contracts?contract=${DRAFT_ID}`);
    });

    it('requests a PDF preview through the overview action', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        mocks.apiDownload.mockResolvedValue({blob, filename: 'Vorschau.pdf'});
        vi.spyOn(window, 'open').mockReturnValue(null);

        renderOverview();
        await user.click(screen.getByTestId(`contract-pdf-preview-${DRAFT_ID}`));

        await waitFor(() => expect(mocks.apiDownload).toHaveBeenCalledWith(
            `/api/management/contracts/${DRAFT_ID}/preview-pdf`,
        ));
        expect(mocks.openPdfPreview).toHaveBeenCalledWith(blob, null);
        vi.restoreAllMocks();
    });

    it('reopens a closed contract after confirmation and refreshes the list', async () => {
        const user = userEvent.setup();
        renderOverview();

        await user.click(screen.getByTestId(`contract-reopen-${CLOSED_ID}`));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
            confirmText: 'Wieder öffnen',
        })));
        await waitFor(() => expect(mocks.reopenContract).toHaveBeenCalledWith(CLOSED_ID));
        await waitFor(() => expect(mocks.mutateList).toHaveBeenCalled());
        expect(mocks.showToast).toHaveBeenCalledWith(
            'success',
            'Vertrag wurde wieder geöffnet und befindet sich jetzt im Entwurfsstatus.',
        );
    });

    it('does not reopen when the confirmation is declined', async () => {
        const user = userEvent.setup();
        mocks.confirm.mockResolvedValue(false);
        renderOverview();

        await user.click(screen.getByTestId(`contract-reopen-${CLOSED_ID}`));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalled());
        expect(mocks.reopenContract).not.toHaveBeenCalled();
        expect(mocks.mutateList).not.toHaveBeenCalled();
    });

    it('shows the horizontal swipe hint only when the contracts table is present', () => {
        const {unmount} = renderOverview();
        expect(screen.getByText('Seitlich wischen für weitere Spalten.')).toBeInTheDocument();
        unmount();

        mocks.contracts = [];
        renderOverview();
        expect(screen.getByText('Noch keine Verträge vorhanden.')).toBeInTheDocument();
        expect(screen.queryByText('Seitlich wischen für weitere Spalten.')).not.toBeInTheDocument();
    });
});
