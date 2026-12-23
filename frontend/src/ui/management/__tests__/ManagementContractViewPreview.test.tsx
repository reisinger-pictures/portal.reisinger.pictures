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
    available_roles: ['Fotograf', 'Kunde'],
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
    updateContract: vi.fn(),
    mutateList: vi.fn(),
    showToast: vi.fn(),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContracts: () => ({contracts: mocks.contracts, isLoading: false, error: undefined, mutate: mocks.mutateList}),
        updateContract: mocks.updateContract,
    };
});
vi.mock('../../../logic/usePermissions', () => ({usePermissions: () => ({isSuperAdmin: true})}));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({confirm: vi.fn(async () => true), showToast: mocks.showToast}),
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

function fakePreviewTab() {
    return {location: {href: ''}, close: vi.fn()};
}

describe('ManagementContractView preview (#517)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contracts = [{...draftContract}];
        mocks.updateContract.mockResolvedValue({...draftContract});
        mocks.mutateList.mockResolvedValue(undefined);
    });

    it('saves the draft before opening the preview tab', async () => {
        const user = userEvent.setup();
        const tab = fakePreviewTab();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);

        try {
            renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
            const button = await screen.findByTestId('contract-preview');
            await user.click(button);

            // Saving happens even though the editor was not dirty.
            await waitFor(() => expect(mocks.updateContract).toHaveBeenCalledWith(CONTRACT_ID, expect.any(Object)));
            await waitFor(() => expect(tab.location.href).toBe(`/admin-contracts/preview/${CONTRACT_ID}`));
            expect(openSpy).toHaveBeenCalledWith('', '_blank');
        } finally {
            openSpy.mockRestore();
        }
    });

    it('closes the tab and shows the error when saving fails', async () => {
        const user = userEvent.setup();
        const tab = fakePreviewTab();
        const openSpy = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
        mocks.updateContract.mockRejectedValue(new Error('Speichern fehlgeschlagen'));

        try {
            renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
            await user.click(await screen.findByTestId('contract-preview'));

            await waitFor(() => expect(tab.close).toHaveBeenCalledOnce());
            expect(mocks.showToast).toHaveBeenCalledWith('error', 'Speichern fehlgeschlagen');
            expect(tab.location.href).toBe('');
        } finally {
            openSpy.mockRestore();
        }
    });

    it('offers no preview for a template', async () => {
        mocks.contracts = [{...draftContract, type: 'template'}];

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
        expect(screen.queryByTestId('contract-preview')).not.toBeInTheDocument();
    });
});
