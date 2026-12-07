import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import ManagementOrgDetailView from '../management/ManagementOrgDetailView';

const { showToast, confirm, generateCollectiveInvoice, prefill } = vi.hoisted(() => ({
    showToast: vi.fn(),
    confirm: vi.fn(),
    generateCollectiveInvoice: vi.fn(),
    prefill: {
        invite: {
            draft: null as { id: string; action: string; payload: Record<string, unknown> } | null,
            payload: {} as Record<string, unknown>,
            error: null as Error | null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        },
        invoice: {
            draft: null as { id: string; action: string; payload: Record<string, unknown> } | null,
            payload: {} as Record<string, unknown>,
            error: null as Error | null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        },
    },
}));

vi.mock('react-router-dom', () => ({
    useParams: () => ({ id: 'org-1' }),
    useNavigate: () => vi.fn(),
}));
vi.mock('../../logic/useOrgs', async importOriginal => ({
    ...(await importOriginal<typeof import('../../logic/useOrgs')>()),
    useOrgs: vi.fn(),
}));
vi.mock('../../logic/useUsers', async importOriginal => ({
    ...(await importOriginal<typeof import('../../logic/useUsers')>()),
    useUsers: vi.fn(),
}));
vi.mock('../../logic/useGalleries', async importOriginal => ({
    ...(await importOriginal<typeof import('../../logic/useGalleries')>()),
    useProtectedGalleries: vi.fn(),
}));
vi.mock('../../logic/usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../../logic/useActionDraftPrefill', () => ({
    useActionDraftPrefill: (param: string) =>
        param === 'collectiveInvoiceDraft' ? prefill.invoice : prefill.invite,
}));
vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast, confirm, hasUnsavedChanges: false, setUnsavedChanges: vi.fn() }),
}));
vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../components/ModalDialogShell', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../../api', async importOriginal => ({
    ...(await importOriginal<typeof import('../../api')>()),
    apiMutate: vi.fn(),
}));

import { useOrgs, type Org } from '../../logic/useOrgs';
import { useUsers } from '../../logic/useUsers';
import { useProtectedGalleries } from '../../logic/useGalleries';
import { usePermissions } from '../../logic/usePermissions';

const DRAFT_ID = '01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff';

const org: Org = {
    id: 'org-1',
    name: 'Testorganisation',
    domain: null,
    invoice_frequency: 'monthly',
    open_delivery_notes_count: 3,
    users: [],
    gallery_groups: [],
    default_role_info: null,
};

function draft(payload: Record<string, unknown>, action = 'collective_invoice') {
    return {
        id: DRAFT_ID,
        action,
        status: 'draft',
        summary: 'Sammelrechnung',
        created_at: '2026-01-01T10:00:00Z',
        created_by: 'user-1',
        sent_at: null,
        payload,
    };
}

function renderView() {
    return renderWithProviders(<ManagementOrgDetailView />);
}

describe('ManagementOrgDetailView collective invoice prefill', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        prefill.invite.draft = null;
        prefill.invite.payload = {};
        prefill.invite.error = null;
        prefill.invite.isLoading = false;
        prefill.invite.completeDraft = vi.fn().mockResolvedValue(true);
        prefill.invite.clearParam = vi.fn();
        prefill.invoice.draft = null;
        prefill.invoice.payload = {};
        prefill.invoice.error = null;
        prefill.invoice.isLoading = false;
        prefill.invoice.completeDraft = vi.fn().mockResolvedValue(true);
        prefill.invoice.clearParam = vi.fn();
        confirm.mockResolvedValue(true);
        generateCollectiveInvoice.mockResolvedValue({ invoice_number: 'P-1', processed_orders: 2 });
        vi.mocked(useOrgs).mockReturnValue({
            org,
            isLoading: false,
            updateOrg: vi.fn(),
            deleteOrg: vi.fn(),
            syncUsers: vi.fn(),
            syncGroups: vi.fn(),
            generateCollectiveInvoice,
        } as never);
        vi.mocked(useUsers).mockReturnValue({ users: [], roles: [] } as never);
        vi.mocked(useProtectedGalleries).mockReturnValue({
            tree: { groups: [], root_galleries: [] },
        } as never);
        vi.mocked(usePermissions).mockReturnValue({
            isAdmin: true,
            isSuperAdmin: false,
            isOrgAdmin: false,
            orgScope: null,
        } as never);
    });

    it('shows subject and body from a matching draft and completes it after confirmed generation', async () => {
        prefill.invoice.draft = draft({
            org_id: 'org-1',
            subject: 'Sammelrechnung Mai',
            body: '<p>Bitte Beträge prüfen.</p>',
        });
        prefill.invoice.payload = prefill.invoice.draft.payload as Record<string, unknown>;

        renderView();

        const panel = screen.getByTestId('collective-invoice-prefill');
        expect(panel).toHaveTextContent('Sammelrechnung Mai');
        expect(panel).toHaveTextContent('Bitte Beträge prüfen.');

        fireEvent.click(screen.getByRole('button', { name: 'Sammelrechnung erstellen' }));

        await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            message: expect.stringContaining('Sammelrechnung Mai'),
        })));
        expect(confirm.mock.calls[0][0].message).toContain('Bitte Beträge prüfen.');
        await waitFor(() => expect(generateCollectiveInvoice).toHaveBeenCalledWith('org-1'));
        expect(prefill.invoice.completeDraft).toHaveBeenCalledOnce();
    });

    it('reports a draft for another org without prefilling or consuming the link', () => {
        prefill.invoice.draft = draft({ org_id: 'org-other', subject: 'Fremd' });
        prefill.invoice.payload = prefill.invoice.draft.payload as Record<string, unknown>;

        renderView();

        expect(screen.getByRole('alert')).toHaveTextContent('Sammelrechnungs-Entwurf');
        expect(screen.queryByTestId('collective-invoice-prefill')).not.toBeInTheDocument();
        expect(prefill.invoice.clearParam).not.toHaveBeenCalled();
    });

    it('keeps the draft and the link when generation fails and shows the error', async () => {
        generateCollectiveInvoice.mockRejectedValueOnce(new Error('Server lehnt die Sammelrechnung ab'));
        prefill.invoice.draft = draft({ org_id: 'org-1', subject: 'Sammelrechnung Mai', body: '<p>Bitte prüfen.</p>' });
        prefill.invoice.payload = prefill.invoice.draft.payload as Record<string, unknown>;

        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Sammelrechnung erstellen' }));

        await waitFor(() => expect(showToast).toHaveBeenCalledWith(
            'error', expect.stringContaining('Server lehnt die Sammelrechnung ab'),
        ));
        expect(prefill.invoice.completeDraft).not.toHaveBeenCalled();
        expect(prefill.invoice.clearParam).not.toHaveBeenCalled();
        expect(screen.getByTestId('collective-invoice-prefill')).toHaveTextContent('Sammelrechnung Mai');
    });

    it('does not complete the draft when the confirmation is dismissed', async () => {
        prefill.invoice.draft = draft({ org_id: 'org-1', subject: 'Sammelrechnung Mai' });
        prefill.invoice.payload = prefill.invoice.draft.payload as Record<string, unknown>;
        confirm.mockResolvedValueOnce(false);

        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Sammelrechnung erstellen' }));

        await waitFor(() => expect(confirm).toHaveBeenCalledOnce());
        expect(generateCollectiveInvoice).not.toHaveBeenCalled();
        expect(prefill.invoice.completeDraft).not.toHaveBeenCalled();
    });
});
