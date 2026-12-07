import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const DRAFT_ID = '02a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const activeContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'active',
    billing_details: null,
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

        await user.click(screen.getByRole('button', {name: /Vertrag schließen/i}));

        await waitFor(() => expect(mocks.closeContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(mocks.completeActionDraft).toHaveBeenCalledWith(DRAFT_ID));
        expect(mocks.closeContract.mock.invocationCallOrder[0])
            .toBeLessThan(mocks.completeActionDraft.mock.invocationCallOrder[0]);
        await waitFor(() => expect(screen.getByTestId('location-search')).toBeEmptyDOMElement());
        expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1);
    });

    it('shows a German alert for an unknown contract without rewriting the URL', async () => {
        mocks.contracts = [];
        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByRole('alert')).toHaveTextContent('Der angegebene Vertrag wurde nicht gefunden.');
        expect(screen.getByTestId('location-search')).toHaveTextContent(`?contract=${CONTRACT_ID}`);
    });
});
