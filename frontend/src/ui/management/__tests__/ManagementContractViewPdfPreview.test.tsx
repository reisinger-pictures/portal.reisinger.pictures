import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import type {Contract} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const baseContract: Contract = {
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
                <Route path="/admin-contracts/new" element={<ManagementContractView />} />
            </Routes>
        </MemoryRouter>,
    );
}

function stubPreviewWindow() {
    const previewLocation = {href: ''};
    const close = vi.fn();
    const previewWindow = {location: previewLocation, close} as unknown as Window;
    const open = vi.spyOn(window, 'open').mockImplementation(() => previewWindow);
    return {open, previewLocation, close};
}

describe('ManagementContractView preview', () => {
    beforeEach(() => {
        mocks.contracts = [];
        mocks.apiDownload.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: `Vorschau-Vertrag_${CONTRACT_ID}.pdf`,
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.clearAllMocks();
    });

    it.each(['draft', 'active', 'closed'] as const)(
        'shows the preview button for a saved %s contract',
        async (status) => {
            mocks.contracts = [{...baseContract, status}];

            renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);

            expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();
            const button = screen.getByTestId('contract-pdf-preview');
            expect(button).toHaveTextContent('PDF-Vorschau');
            expect(button).toHaveClass('min-h-11');
            expect(button).toBeEnabled();
        },
    );

    it('offers no preview for an unsaved new contract', () => {
        renderAt('/admin-contracts/new');

        expect(screen.getByText('Neuen Vertrag erstellen')).toBeInTheDocument();
        expect(screen.queryByTestId('contract-pdf-preview')).not.toBeInTheDocument();
    });

    it('requests the side-effect-free preview endpoint synchronously after opening a tab and displays the PDF blob', async () => {
        const user = userEvent.setup();
        mocks.contracts = [baseContract];
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        let resolveDownload!: (value: {blob: Blob; filename: string}) => void;
        mocks.apiDownload.mockImplementation(() => new Promise((resolve) => {
            resolveDownload = resolve;
        }));
        const createObjectURL = vi.fn(() => 'blob:contract-pdf-preview');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
        const {open, previewLocation, close} = stubPreviewWindow();

        try {
            renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
            expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

            const button = screen.getByTestId('contract-pdf-preview');
            await user.click(button);

            // The popup must be opened in the click handler, before the awaited request.
            expect(open).toHaveBeenCalledWith('', '_blank');
            expect(mocks.apiDownload).toHaveBeenCalledWith(`/api/management/contracts/${CONTRACT_ID}/preview-pdf`);
            expect(button).toBeDisabled();
            expect(button.querySelector('.loading-spinner')).toBeInTheDocument();

            resolveDownload({blob, filename: `Vorschau-Vertrag_${CONTRACT_ID}.pdf`});

            await waitFor(() => expect(previewLocation.href).toBe('blob:contract-pdf-preview'));
            expect(createObjectURL).toHaveBeenCalledWith(blob);
            expect(revokeObjectURL).not.toHaveBeenCalled();
            expect(close).not.toHaveBeenCalled();
            expect(anchorClick).not.toHaveBeenCalled();
            expect(mocks.showToast).not.toHaveBeenCalled();
            expect(button).toBeEnabled();
        } finally {
            anchorClick.mockRestore();
        }
    });

    it('closes the preview tab and shows an error toast when the preview fails', async () => {
        const user = userEvent.setup();
        mocks.contracts = [{...baseContract, status: 'closed'}];
        const createObjectURL = vi.fn(() => 'blob:contract-pdf-preview');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const {previewLocation, close} = stubPreviewWindow();
        mocks.apiDownload.mockRejectedValueOnce(new Error('Vorschau nicht verfügbar.'));

        renderAt(`/admin-contracts?contract=${CONTRACT_ID}`);
        expect(await screen.findByText('Vertrag bearbeiten')).toBeInTheDocument();

        const button = screen.getByTestId('contract-pdf-preview');
        await user.click(button);

        await waitFor(() => expect(mocks.showToast).toHaveBeenCalledWith('error', 'Vorschau nicht verfügbar.'));
        expect(close).toHaveBeenCalledOnce();
        expect(previewLocation.href).toBe('');
        expect(createObjectURL).not.toHaveBeenCalled();
        expect(button).toBeEnabled();
    });
});
