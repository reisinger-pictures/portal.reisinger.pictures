import {screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {MemoryRouter, Route, Routes, useLocation} from 'react-router-dom';
import {renderWithProviders} from '../../../test-setup';
import ManagementContractView from '../ManagementContractView';
import {CONTRACT_LIST_KEY, type Contract, type ContractSigner} from '../../../logic/useContractManagement';

const CONTRACT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const EMAIL_SIGNER_ID = 'a1a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const SIGNED_SIGNER_ID = 'b1a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';
const LINK_SIGNER_ID = 'c1a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

function signerFixture(overrides: Partial<ContractSigner> & {id: string}): ContractSigner {
    return {
        contract_id: CONTRACT_ID,
        name: 'Unterzeichner',
        email: null,
        delivery: 'email',
        status: 'invited',
        signed_at: null,
        created_at: '2026-01-01T00:00:00Z',
        ...overrides,
    };
}

const emailSigner = signerFixture({
    id: EMAIL_SIGNER_ID,
    name: 'Anna Müller',
    email: 'anna@example.test',
    delivery: 'email',
});
const signedSigner = signerFixture({
    id: SIGNED_SIGNER_ID,
    name: 'Bernd Schmidt',
    email: 'bernd@example.test',
    delivery: 'email',
    status: 'signed',
    signed_at: '2026-01-02T00:00:00Z',
});
const linkSigner = signerFixture({
    id: LINK_SIGNER_ID,
    name: 'Clara Frisch',
    email: null,
    delivery: 'link',
});

const baseContract: Contract = {
    id: CONTRACT_ID,
    type: 'contract',
    status: 'active',
    title: 'Herbstshooting 2026',
    contract_number: 'RF-2026-0001',
    customer_names: ['Anna Müller', 'Bernd Schmidt'],
    can_reopen: true,
    billing_details: null,
    items: [{type: 'item', description: 'Fotoshooting', notes: '', qty: 2, price: 10000}],
    discounts: [{type: 'discount_fixed', description: 'Rabatt', notes: '', price: 500}],
    total: 19500,
    terms_html: '<p>Allgemeine Vertragsbedingungen</p>',
    identity_document_required: false,
    join_token: null,
    closes_at: null,
    template_id: null,
    expires_at: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    signers: [emailSigner, signedSigner, linkSigner],
};

const mocks = vi.hoisted(() => ({
    contract: null as Contract | null,
    contracts: [] as Contract[],
    mutateContract: vi.fn(),
    mutateList: vi.fn(),
    globalMutate: vi.fn(async (
        _key: unknown,
        _updater?: (current: Contract[] | undefined) => Contract[] | undefined,
        _options?: unknown,
    ) => undefined),
    getContractSignerLink: vi.fn(),
    resendContractSignerInvitation: vi.fn(),
    reopenContract: vi.fn(),
    apiDownload: vi.fn(),
    openPdfPreview: vi.fn(),
    showToast: vi.fn(),
    confirm: vi.fn(async () => true),
}));

vi.mock('../../../logic/useContractManagement', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useContractManagement')>();
    return {
        ...actual,
        useContract: () => ({
            contract: mocks.contract,
            error: undefined,
            isLoading: false,
            mutate: mocks.mutateContract,
        }),
        useContracts: () => ({
            contracts: mocks.contracts,
            error: undefined,
            isLoading: false,
            mutate: mocks.mutateList,
        }),
        getContractSignerLink: mocks.getContractSignerLink,
        resendContractSignerInvitation: mocks.resendContractSignerInvitation,
        reopenContract: mocks.reopenContract,
    };
});
vi.mock('swr', async (importOriginal) => {
    const actual = await importOriginal<typeof import('swr')>();
    return {...actual, mutate: mocks.globalMutate};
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

function renderDetail() {
    return renderWithProviders(
        <MemoryRouter initialEntries={[`/admin-contracts/view/${CONTRACT_ID}`]}>
            <Routes>
                <Route path="/admin-contracts/view/:contractId" element={<><ManagementContractView /><LocationProbe /></>} />
                <Route path="/admin-contracts" element={<><ManagementContractView /><LocationProbe /></>} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementContractDetailView (#531)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.contract = baseContract;
        mocks.contracts = [baseContract];
        mocks.confirm.mockResolvedValue(true);
        mocks.mutateContract.mockResolvedValue(undefined);
        mocks.mutateList.mockResolvedValue(undefined);
        mocks.globalMutate.mockImplementation(async (
            _key: unknown,
            updater?: (current: Contract[] | undefined) => Contract[] | undefined,
            _options?: unknown,
        ) => {
            if (typeof updater === 'function') {
                mocks.contracts = updater(mocks.contracts) ?? [];
            }
        });
        mocks.getContractSignerLink.mockResolvedValue({
            success: true,
            sign_link: `https://portal.example/contracts/sign/${EMAIL_SIGNER_ID}`,
        });
        mocks.resendContractSignerInvitation.mockResolvedValue({success: true});
        mocks.reopenContract.mockResolvedValue({
            success: true,
            contract: {...baseContract, status: 'draft', can_reopen: false},
        });
        mocks.apiDownload.mockResolvedValue({
            blob: new Blob(['%PDF-1.4'], {type: 'application/pdf'}),
            filename: 'Vertrag.pdf',
        });
    });

    it('renders terms, positions, signature status and a back link read-only', () => {
        renderDetail();

        expect(screen.getByTestId('contract-detail-view')).toBeInTheDocument();
        expect(screen.getByRole('heading', {name: 'Herbstshooting 2026'})).toBeInTheDocument();
        expect(screen.getByTestId('detail-contract-terms')).toHaveTextContent('Allgemeine Vertragsbedingungen');
        expect(screen.getByText('Fotoshooting')).toBeInTheDocument();
        expect(screen.getByText('Rabatt')).toBeInTheDocument();
        expect(screen.getByTestId('detail-contract-total')).toHaveTextContent('195,00 €');
        expect(screen.getByTestId(`detail-signer-${EMAIL_SIGNER_ID}`)).toHaveTextContent('Eingeladen');
        expect(screen.getByTestId(`detail-signer-${SIGNED_SIGNER_ID}`)).toHaveTextContent('Unterschrieben');
        expect(screen.getByTestId('back-to-overview')).toHaveAttribute('href', '/admin-contracts');
        expect(screen.queryByTestId('contract-title-input')).not.toBeInTheDocument();
        expect(screen.getByRole('button', {name: 'Link für Anna Müller anzeigen'})).toBeInTheDocument();
        for (const header of screen.getAllByRole('columnheader')) {
            expect(header).toHaveAttribute('scope', 'col');
        }
        for (const table of screen.getAllByRole('table')) {
            expect(table).toHaveClass('min-w-max');
        }
        expect(screen.getAllByText('Seitlich wischen für weitere Spalten.')).toHaveLength(2);
    });

    it('loads the personal signer link and shows a copyable status panel', async () => {
        const user = userEvent.setup();
        renderDetail();
        await user.click(screen.getByTestId(`detail-signer-link-${EMAIL_SIGNER_ID}`));

        await waitFor(() => expect(mocks.getContractSignerLink).toHaveBeenCalledWith(
            CONTRACT_ID,
            EMAIL_SIGNER_ID,
        ));
        const linkInput = await screen.findByTestId('detail-personal-link');
        expect(linkInput).toHaveValue(`https://portal.example/contracts/sign/${EMAIL_SIGNER_ID}`);
        expect(screen.getByTestId('detail-link-panel')).toHaveAttribute('role', 'status');

        const copyButton = screen.getByRole('button', {name: 'Kopieren'});
        expect(copyButton).toHaveClass('min-h-11');
        await user.click(copyButton);
        expect(await navigator.clipboard.readText()).toBe(`https://portal.example/contracts/sign/${EMAIL_SIGNER_ID}`);
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Link wurde kopiert.');
    });

    it('hides the PDF preview for cancelled contracts', () => {
        mocks.contract = {...baseContract, status: 'cancelled'};
        renderDetail();

        expect(screen.queryByTestId('detail-pdf-preview')).not.toBeInTheDocument();
        expect(screen.queryByTestId('detail-contract-download')).not.toBeInTheDocument();
    });

    it('offers "Erneut senden" only for active unsigned e-mail parties and resends the invitation', async () => {
        const user = userEvent.setup();
        renderDetail();

        expect(screen.getByTestId(`detail-signer-resend-${EMAIL_SIGNER_ID}`)).toBeInTheDocument();
        expect(screen.queryByTestId(`detail-signer-resend-${SIGNED_SIGNER_ID}`)).not.toBeInTheDocument();
        expect(screen.queryByTestId(`detail-signer-resend-${LINK_SIGNER_ID}`)).not.toBeInTheDocument();

        await user.click(screen.getByTestId(`detail-signer-resend-${EMAIL_SIGNER_ID}`));

        await waitFor(() => expect(mocks.resendContractSignerInvitation).toHaveBeenCalledWith(
            CONTRACT_ID,
            EMAIL_SIGNER_ID,
        ));
        expect(mocks.showToast).toHaveBeenCalledWith('success', 'Einladung wurde erneut per E-Mail an Anna Müller eingereiht.');
    });

    it('previews and downloads the PDF via the management endpoints', async () => {
        const user = userEvent.setup();
        const blob = new Blob(['%PDF-1.4'], {type: 'application/pdf'});
        mocks.apiDownload.mockResolvedValue({blob, filename: 'Vertrag.pdf'});
        const previewWindow = {location: {href: ''}, close: vi.fn()} as unknown as Window;
        vi.spyOn(window, 'open').mockReturnValue(previewWindow);
        const createObjectURL = vi.fn(() => 'blob:detail-contract');
        const revokeObjectURL = vi.fn();
        vi.stubGlobal('URL', Object.assign(URL, {createObjectURL, revokeObjectURL}));
        const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

        try {
            // Download is only offered for closed contracts.
            mocks.contract = {...baseContract, status: 'closed'};
            renderDetail();

            await user.click(screen.getByTestId('detail-pdf-preview'));
            await waitFor(() => expect(mocks.apiDownload).toHaveBeenCalledWith(
                `/api/management/contracts/${CONTRACT_ID}/preview-pdf`,
            ));
            expect(mocks.openPdfPreview).toHaveBeenCalledWith(blob, previewWindow);

            await user.click(screen.getByTestId('detail-contract-download'));
            await waitFor(() => expect(mocks.apiDownload).toHaveBeenCalledWith(
                `/api/management/contracts/${CONTRACT_ID}/download`,
            ));
            expect(anchorClick).toHaveBeenCalled();
        } finally {
            anchorClick.mockRestore();
            vi.restoreAllMocks();
            vi.unstubAllGlobals();
        }
    });

    it('reopens after confirmation, replaces the closed list entry and navigates to the editor', async () => {
        const user = userEvent.setup();
        const closedContract: Contract = {...baseContract, status: 'closed', can_reopen: true};
        const reopenedContract: Contract = {...baseContract, status: 'draft', can_reopen: false};
        mocks.contract = closedContract;
        mocks.contracts = [closedContract];
        mocks.reopenContract.mockResolvedValue({success: true, contract: reopenedContract});
        renderDetail();

        await user.click(screen.getByTestId('detail-reopen-button'));

        await waitFor(() => expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
            confirmText: 'Wieder öffnen',
        })));
        await waitFor(() => expect(mocks.reopenContract).toHaveBeenCalledWith(CONTRACT_ID));
        await waitFor(() => expect(mocks.mutateContract).toHaveBeenCalled());
        expect(mocks.globalMutate).toHaveBeenCalledWith(
            CONTRACT_LIST_KEY,
            expect.any(Function),
            {revalidate: false},
        );
        expect(mocks.contracts).toEqual([reopenedContract]);
        expect(screen.getByTestId('location')).toHaveTextContent(`/admin-contracts?contract=${CONTRACT_ID}`);
    });

    it('prefills the editor with the draft contract after reopening from the detail view', async () => {
        const user = userEvent.setup();
        const closedContract: Contract = {...baseContract, status: 'closed', can_reopen: true};
        const reopenedContract: Contract = {
            ...baseContract,
            status: 'draft',
            can_reopen: false,
            title: 'Wieder geöffnet',
        };
        mocks.contract = closedContract;
        mocks.contracts = [closedContract];
        mocks.reopenContract.mockResolvedValue({success: true, contract: reopenedContract});
        renderDetail();

        await user.click(screen.getByTestId('detail-reopen-button'));

        await waitFor(() => expect(screen.getByTestId('location'))
            .toHaveTextContent(`/admin-contracts?contract=${CONTRACT_ID}`));
        expect(await screen.findByTestId('contract-title-input')).toHaveValue('Wieder geöffnet');
        expect(screen.getByRole('button', {name: 'Entwurf speichern'})).toBeInTheDocument();
        expect(screen.queryByTestId('detail-reopen-button')).not.toBeInTheDocument();
    });
});
