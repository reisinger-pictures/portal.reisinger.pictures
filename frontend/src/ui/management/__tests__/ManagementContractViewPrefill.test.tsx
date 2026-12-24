import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const OTHER_CONTRACT_ID = '03a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const DRAFT_ID = '02a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const activeContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'active',
    // Legacy snapshot keeps the close action enabled without a customer party.
    billing_details: {name: 'Rechnung', email: 'rechnung@example.com'},
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 1, price: 10000}],
    discounts: [],
    total: 10000,
    terms_html: '<p>Hallo</p>',
    available_roles: ['Model'],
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
    mutateList: vi.fn(),
    fetchActionDraft: vi.fn(),
    completeActionDraft: vi.fn(),
    confirm: vi.fn(async () => true),
    showToast: vi.fn(),
}));

vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, fetchActionDraft: mocks.fetchActionDraft, completeActionDraft: mocks.completeActionDraft};
});
vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        closeContract: mocks.closeContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));

function LocationProbe() {
    const {search} = useLocation();
    return <output data-testid="location-search">{search}</output>;
}

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<><ManagementContractView /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView prefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [activeContract];
        mocks.confirm.mockResolvedValue(true);
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.fetchActionDraft.mockResolvedValue({
            draft: {
                id: DRAFT_ID,
                action: 'contract_close',
                status: 'sent',
                summary: 'Vertrag schließen',
                created_at: '2026-01-01T00:00:00Z',
                created_by: 'user-1',
                sent_at: null,
                payload: {contract_id: CONTRACT_ID},
            },
            confirmation_url: `/admin-contracts?closeDraft=${DRAFT_ID}`,
        });
        mocks.completeActionDraft.mockResolvedValue({});
        mocks.closeContract.mockResolvedValue({success: true, contract: {...activeContract, status: 'closed'}});
    });

    it('opens the listed contract from ?contract in the existing editor', async () => {
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByDisplayValue('Fotoshooting')).toBeInTheDocument();
        expect(mocks.fetchActionDraft).not.toHaveBeenCalled();
    });

    it('closes the prefilled contract and then completes the close draft once', async () => {
        const user = userEvent.setup();
        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        // An active target is never completed automatically.
        expect(mocks.completeActionDraft).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));

        await waitFor(() => expect(mocks.closeContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledWith(DRAFT_ID));
        expect(mocks.closeContract.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.completeActionDraft.mock.invocationCallOrder[0]);
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
        expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1);
    });

    it('completes only the contract named by the close draft', async () => {
        const user = userEvent.setup();
        const target = {...activeContract, contract_number: 'RF-2026-0001'};
        const other = {...activeContract, id: OTHER_CONTRACT_ID, contract_number: 'RF-2026-0002'};
        mocks.contracts = [target, other];
        mocks.closeContract.mockImplementation(async (id: string) => ({
            success: true,
            contract: {...(id === CONTRACT_ID ? target : other), status: 'closed' as const},
        }));
        // #531: editing a different contract is a separate deep link, not a
        // row inside the close-draft editor.
        const otherView = renderAt(`/admin-contracts?contract=${OTHER_CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('contract-number')).toHaveTextContent('RF-2026-0002');

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));
        await waitFor(() => expect(mocks.closeContract).toHaveBeenCalledWith(OTHER_CONTRACT_ID));
        expect(mocks.completeActionDraft).not.toHaveBeenCalled();
        otherView.unmount();

        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.getByTestId('contract-number')).toHaveTextContent('RF-2026-0001');

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledWith(DRAFT_ID));
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
    });

    it('keeps the deep link and allows a retry when draft completion fails', async () => {
        const user = userEvent.setup();
        mocks.completeActionDraft
            .mockRejectedValueOnce(Object.assign(new Error('Serverfehler'), {status: 500}))
            .mockResolvedValueOnce({});
        // Keep the editor actionable so the second attempt can be made here.
        mocks.closeContract.mockImplementation(async (id: string) => ({
            success: true, contract: {...activeContract, id},
        }));
        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1));
        expect(screen.getByTestId('location-search')).toHaveTextContent(`?closeDraft=${DRAFT_ID}`);
        expect(mocks.showToast).toHaveBeenCalledWith(
            'error',
            expect.stringContaining('Der Aktions-Entwurf konnte nicht abgeschlossen werden.'),
        );

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
    });

    it('does not complete a close draft when the target contract is already closed', async () => {
        mocks.contracts = [{...activeContract, status: 'closed' as const}];

        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);

        expect(await screen.findByTestId('close-draft-confirmation'))
            .toHaveTextContent('Der Vertrag ist bereits geschlossen');
        expect(mocks.completeActionDraft).not.toHaveBeenCalled();
        expect(mocks.closeContract).not.toHaveBeenCalled();
        expect(screen.getByTestId('location-search')).toHaveTextContent(`?closeDraft=${DRAFT_ID}`);
    });

    it('completes the draft only after the explicit confirmation is clicked', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...activeContract, status: 'closed' as const}];

        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        const notice = await screen.findByTestId('close-draft-confirmation');
        await user.click(within(notice).getByRole('button', {name: 'Entwurf als ausgeführt markieren'}));

        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledWith(DRAFT_ID));
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
        expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1);
        expect(screen.queryByTestId('close-draft-confirmation')).not.toBeInTheDocument();
    });

    it('keeps the parameter and allows a retry when the explicit confirmation fails', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...activeContract, status: 'closed' as const}];
        mocks.completeActionDraft
            .mockRejectedValueOnce(Object.assign(new Error('Serverfehler'), {status: 500}))
            .mockResolvedValueOnce({});

        renderAt(`/admin-contracts?closeDraft=${DRAFT_ID}`);
        const notice = await screen.findByTestId('close-draft-confirmation');
        await user.click(within(notice).getByRole('button', {name: 'Entwurf als ausgeführt markieren'}));

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith(
            'error',
            expect.stringContaining('Der Aktions-Entwurf konnte nicht abgeschlossen werden.'),
        ));
        expect(screen.getByTestId('location-search')).toHaveTextContent(`?closeDraft=${DRAFT_ID}`);
        expect(screen.getByTestId('close-draft-confirmation')).toBeInTheDocument();

        await user.click(within(screen.getByTestId('close-draft-confirmation'))
            .getByRole('button', {name: 'Entwurf als ausgeführt markieren'}));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
    });

    it('shows a German alert for an unknown contract without rewriting the URL', async () => {
        mocks.contracts = [];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByRole('alert')).toHaveTextContent('Der angegebene Vertrag wurde nicht gefunden.');
        expect(screen.getByTestId('location-search')).toHaveTextContent(`?contract=${CONTRACT_ID}`);
    });
});
