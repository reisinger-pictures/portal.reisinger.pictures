import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ActionDraftDetail, ActionDraftPreview } from '../../../api';
import { renderWithProviders } from '../../../test-setup';
import ManagementActionDraftDetailView from '../ManagementActionDraftDetailView';
import { useActionDraftDetail } from '../../../logic/useActionDraftDetail';
import { usePermissions } from '../../../logic/usePermissions';

const mocks = vi.hoisted(() => ({
    completeActionDraft: vi.fn(),
    cancelActionDraft: vi.fn(),
    showToast: vi.fn(),
}));
const reloads = vi.hoisted(() => ({ detail: vi.fn(), preview: vi.fn() }));
vi.mock('../../../logic/usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../../components/UIContext', () => ({
    useUI: () => ({ showToast: mocks.showToast }),
}));
vi.mock('../../../logic/useActionDraftDetail', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useActionDraftDetail')>();
    return { ...actual, useActionDraftDetail: vi.fn() };
});
vi.mock('../../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));

const detail: ActionDraftDetail = {
    id: 'draft-1',
    action: 'gallery_mail',
    status: 'draft',
    summary: 'Galerie Sommer an kunde@example.de',
    created_at: '2026-01-02T10:00:00Z',
    created_by: 'user-1',
    created_by_label: 'Ada Admin',
    sent_at: null,
    payload: { gallery_id: 'g-1' },
};
const preview: ActionDraftPreview = {
    action: 'gallery_mail',
    summary: detail.summary,
    payload_preview: '<p>Hallo <strong>Kunde</strong></p><script>alert(1)</script>',
    confirmation_url: '/galleries/g-1?mail=1',
};

function mockDetail(
    value: ActionDraftDetail | null,
    previewValue: ActionDraftPreview | null = preview,
    error: unknown = undefined,
    previewError: unknown = undefined,
) {
    vi.mocked(useActionDraftDetail).mockReturnValue({
        draft: value,
        preview: previewValue,
        confirmationUrl: previewValue?.confirmation_url ?? '',
        detailError: error,
        previewError,
        reloadDetail: reloads.detail,
        reloadPreview: reloads.preview,
        isLoading: false,
        complete: mocks.completeActionDraft,
        cancel: mocks.cancelActionDraft,
        isMutating: false,
        mutationError: null,
    } as never);
}

function renderDetail(id = 'draft-1') {
    return renderWithProviders(
        <MemoryRouter initialEntries={[`/aktionen/${id}`]}>
            <Routes>
                <Route path="/aktionen/:id" element={<ManagementActionDraftDetailView />}/>
            </Routes>
        </MemoryRouter>,
    );
}

describe('ManagementActionDraftDetailView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.completeActionDraft.mockResolvedValue(true);
        mocks.cancelActionDraft.mockResolvedValue(true);
        vi.mocked(usePermissions).mockReturnValue({ isAdmin: true } as never);
        mockDetail(detail);
    });

    it('renders the action, summary, creator, sanitized preview and the business-action link', () => {
        renderDetail();
        const main = within(screen.getByRole('main'));
        const summary = main.getByTestId('action-draft-detail-summary');
        expect(summary).toHaveTextContent('Galerie-Mail');
        expect(summary).toHaveTextContent(detail.summary);
        expect(summary).toHaveTextContent('Ada Admin');
        expect(summary).toHaveTextContent('Noch nicht ausgeführt');
        const renderedPreview = main.getByTestId('action-draft-detail-preview');
        expect(renderedPreview).toHaveTextContent('Hallo Kunde');
        expect(renderedPreview.querySelector('script')).toBeNull();
        expect(main.getByTestId('action-draft-back-link')).toHaveAttribute('href', '/aktionen');
        const cta = main.getByTestId('action-draft-confirm-link');
        expect(cta).toHaveTextContent('Zur fachlichen Aktion');
        expect(cta).toHaveAttribute('href', '/galleries/g-1?mail=1');
        expect(screen.queryByRole('button', { name: /senden/i })).not.toBeInTheDocument();
    });

    it('keeps the draft id on the CTA so the domain UI can prefill the action', () => {
        mockDetail(detail, {
            ...preview,
            confirmation_url: '/admin-orders?draft=01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff&tab=offen',
        });
        renderDetail();
        expect(screen.getByTestId('action-draft-confirm-link')).toHaveAttribute(
            'href', '/admin-orders?draft=01a2510b-2838-7d3f-9d4d-5e0d7bcbb0ff&tab=offen',
        );
    });

    it('does not claim success when the status transition failed', async () => {
        mocks.completeActionDraft.mockResolvedValueOnce(false);
        const user = userEvent.setup();
        renderDetail();
        await user.click(screen.getByTestId('action-draft-complete'));
        const dialog = within(screen.getByTestId('action-draft-confirm-dialog'));
        await user.click(dialog.getByRole('button', { name: 'Als ausgeführt markieren' }));

        expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1);
        expect(mocks.showToast).not.toHaveBeenCalledWith('success', expect.anything());
    });

    it('records the human confirmation only after the confirmation dialog', async () => {
        const user = userEvent.setup();
        renderDetail();
        await user.click(screen.getByTestId('action-draft-complete'));

        const dialog = within(screen.getByTestId('action-draft-confirm-dialog'));
        expect(dialog.getByText(/Bestätige erst/)).toBeInTheDocument();
        expect(screen.getByRole('main')).toContainElement(screen.getByTestId('action-draft-confirm-dialog'));
        await user.click(dialog.getByRole('button', { name: 'Als ausgeführt markieren' }));
        expect(mocks.completeActionDraft).toHaveBeenCalledTimes(1);
        expect(mocks.cancelActionDraft).not.toHaveBeenCalled();
    });

    it('does nothing when the confirmation is dismissed', async () => {
        const user = userEvent.setup();
        renderDetail();
        await user.click(screen.getByTestId('action-draft-complete'));
        const dialog = within(screen.getByTestId('action-draft-confirm-dialog'));
        await user.click(dialog.getByRole('button', { name: 'Abbrechen' }));

        expect(mocks.completeActionDraft).not.toHaveBeenCalled();
    });

    it('cancels a draft only after the confirmation dialog', async () => {
        const user = userEvent.setup();
        renderDetail();
        await user.click(screen.getByTestId('action-draft-cancel'));
        const dialog = within(screen.getByTestId('action-draft-confirm-dialog'));
        expect(dialog.getByText(/Dieser Schritt kann nicht rückgängig gemacht werden/)).toBeInTheDocument();
        await user.click(dialog.getByRole('button', { name: 'Entwurf verwerfen' }));

        expect(mocks.cancelActionDraft).toHaveBeenCalledTimes(1);
        expect(mocks.completeActionDraft).not.toHaveBeenCalled();
    });

    it('shows a failed status transition without pretending it succeeded', () => {
        vi.mocked(useActionDraftDetail).mockReturnValue({
            draft: detail,
            preview,
            confirmationUrl: preview.confirmation_url,
            detailError: undefined,
            previewError: undefined,
            reloadDetail: vi.fn(),
            reloadPreview: vi.fn(),
            isLoading: false,
            complete: mocks.completeActionDraft,
            cancel: mocks.cancelActionDraft,
            isMutating: false,
            mutationError: new Error('Nur Entwürfe können als ausgeführt markiert werden.'),
        } as never);
        renderDetail();
        expect(screen.getByTestId('action-draft-mutation-error')).toHaveTextContent(
            'Nur Entwürfe können als ausgeführt markiert werden.',
        );
    });

    it('shows a hint instead of a CTA when no confirmation URL is provided', () => {
        mockDetail(detail, { ...preview, confirmation_url: '' });
        renderDetail();
        expect(screen.getByTestId('action-draft-no-action')).toHaveTextContent(/keine fachliche Aktion verknüpft/);
        expect(screen.queryByTestId('action-draft-confirm-link')).not.toBeInTheDocument();
    });

    it('marks an executed draft without offering a CTA', () => {
        mockDetail({ ...detail, status: 'sent', sent_at: '2026-01-03T10:00:00Z' });
        renderDetail();
        expect(screen.getByTestId('action-draft-executed')).toHaveTextContent(/Bereits ausgeführt/);
        expect(screen.queryByTestId('action-draft-confirm-link')).not.toBeInTheDocument();
    });

    it('marks a published draft as executed too', () => {
        mockDetail({ ...detail, status: 'published' });
        renderDetail();
        expect(screen.getByTestId('action-draft-executed')).toBeInTheDocument();
        expect(screen.queryByTestId('action-draft-action-slot')).not.toBeInTheDocument();
    });

    it('shows a cancelled draft without offering any action', () => {
        mockDetail({ ...detail, status: 'cancelled' });
        renderDetail();
        expect(screen.getByTestId('action-draft-cancelled')).toHaveTextContent(/verworfen/);
        expect(screen.queryByTestId('action-draft-action-slot')).not.toBeInTheDocument();
        expect(screen.queryByTestId('action-draft-complete')).not.toBeInTheDocument();
    });

    it('shows a German retry state for an unknown id', async () => {
        mockDetail(null, null, new Error('404'));
        const user = userEvent.setup();
        renderDetail('unknown-id');
        expect(screen.getByTestId('action-draft-unknown')).toHaveTextContent(
            'Aktions-Entwurf konnte nicht geladen werden.',
        );
        expect(screen.queryByTestId('action-draft-detail-summary')).not.toBeInTheDocument();
        expect(screen.queryByTestId('action-draft-action-slot')).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
        expect(reloads.detail).toHaveBeenCalledOnce();
    });

    it('shows a separate retryable preview error without hiding the draft', async () => {
        mockDetail(detail, preview, undefined, new Error('preview unavailable'));
        const user = userEvent.setup();
        renderDetail();

        expect(screen.getByTestId('action-draft-detail-summary')).toBeInTheDocument();
        expect(screen.queryByTestId('action-draft-unknown')).not.toBeInTheDocument();
        expect(screen.getByRole('alert')).toHaveTextContent('Die Vorschau der Angaben konnte nicht geladen werden.');
        await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
        expect(reloads.preview).toHaveBeenCalledOnce();
    });
});
