import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const baseContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'closed',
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
    apiDownload: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: vi.fn()}),
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: mocks.confirm, showToast: mocks.showToast}),
}));
vi.mock('../../../api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../api')>();
    return {...actual, apiDownload: mocks.apiDownload};
});

function renderAt(path: string) {
    return renderWithProviders(
        <MemoryRouter initialEntries={[path]}>
            <Routes>
                <Route path="/admin-contracts" element={<ManagementContractView />} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractView download (#509)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [];
        mocks.apiDownload.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: 'Vertrag.pdf',
        });
    });

    it('downloads a closed contract through the management endpoint', async () => {
        const user = userEvent.setup();
        mocks.contracts = [baseContract];
        vi.stubGlobal('URL', Object.assign(URL, {
            createObjectURL: vi.fn(() => 'blob:management-contract'),
            revokeObjectURL: vi.fn(),
        }));
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        try {
            renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

            expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

            const button = screen.getByTestId('contract-download');
            expect(button).toHaveClass('min-h-11');
            await user.click(button);

            await waitFor(() => expect(mocks.apiDownload).toHaveBeenCalledWith(
                `/api/management/contracts/${CONTRACT_ID}/download`,
            ));
            expect(anchorClick).toHaveBeenCalledOnce();
        } finally {
            anchorClick.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('offers no download while the contract is still active', async () => {
        mocks.contracts = [{...baseContract, status: 'active'}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.queryByTestId('contract-download')).not.toBeInTheDocument();
    });
});
