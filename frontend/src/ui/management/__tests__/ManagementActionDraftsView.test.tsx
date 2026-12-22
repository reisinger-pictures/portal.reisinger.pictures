import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import type { ActionDraft } from '../../../api';
import { renderWithProviders } from '../../../test-setup';
import ManagementActionDraftsView from '../ManagementActionDraftsView';
import { useActionDrafts } from '../../../logic/useActionDrafts';
import { usePermissions } from '../../../logic/usePermissions';

vi.mock('../../../logic/usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../../../logic/useActionDrafts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../../logic/useActionDrafts')>();
    return { ...actual, useActionDrafts: vi.fn() };
});
vi.mock('../../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../../components/UIContext', () => ({ useUI: () => ({ showToast: vi.fn() }) }));

const draft: ActionDraft = {
    id: 'draft-1',
    action: 'quote',
    status: 'draft',
    summary: 'Angebot 42 an kunde@example.de',
    created_at: '2026-01-02T10:00:00Z',
    created_by: 'user-1',
    created_by_label: 'Ada Admin',
    sent_at: null,
};
const sentDraft: ActionDraft = {
    ...draft,
    id: 'draft-2',
    action: 'collective_invoice',
    summary: 'Sammelrechnung 7',
    status: 'sent',
    sent_at: '2026-01-03T10:00:00Z',
};
const cancelledDraft: ActionDraft = {
    ...draft,
    id: 'draft-3',
    summary: 'Angebot 43 verworfen',
    status: 'cancelled',
    sent_at: null,
};

const actions = {
    reload: vi.fn(),
    loadDraft: vi.fn(async (id: string) => ({ ...draft, id, payload: { order_id: 7 } })),
    createDraft: vi.fn(async () => draft),
    updateDraft: vi.fn(async () => {}),
    deleteDraft: vi.fn(async () => {}),
};

function mockDrafts(rows: ActionDraft[], error: unknown = undefined) {
    vi.mocked(useActionDrafts).mockReturnValue({
        drafts: rows,
        error,
        isLoading: false,
        ...actions,
    } as never);
}

function renderView() {
    return renderWithProviders(<MemoryRouter><ManagementActionDraftsView /></MemoryRouter>);
}

describe('ManagementActionDraftsView (action drafts)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(usePermissions).mockReturnValue({ isAdmin: true } as never);
        mockDrafts([draft, sentDraft]);
    });

    it('renders German action labels, summary, status, creator, excerpt and deep links', () => {
        renderView();
        const main = within(screen.getByRole('main'));
        expect(main.getByRole('heading', { name: 'Aktions-Entwürfe' })).toBeInTheDocument();
        expect(main.getAllByTestId('action-draft-row')).toHaveLength(2);
        const row = within(main.getAllByTestId('action-draft-row')[0]);
        expect(row.getByText('Angebot')).toBeInTheDocument();
        expect(row.getByTestId('action-draft-summary-link')).toHaveTextContent('Angebot 42 an kunde@example.de');
        expect(row.getByText('Noch nicht ausgeführt')).toBeInTheDocument();
        expect(row.getByText('Ada Admin')).toBeInTheDocument();
        expect(row.getByTestId('action-draft-excerpt')).toHaveTextContent('Angebot 42 an kunde@example.de');
        expect(row.getByTestId('action-draft-summary-link')).toHaveAttribute('href', '/aktionen/draft-1');
        expect(row.getByTestId('action-draft-open-link')).toHaveAttribute('href', '/aktionen/draft-1');
        expect(within(main.getAllByTestId('action-draft-row')[1]).getByText('Sammelrechnung')).toBeInTheDocument();
        expect(main.queryByRole('button', { name: /senden/i })).not.toBeInTheDocument();
    });

    it('truncates a long excerpt and renders no raw markup', () => {
        const html = `<p>${'x'.repeat(130)} <script>alert(1)</script></p>`;
        mockDrafts([{ ...draft, payload_excerpt: html }]);
        renderView();
        const cell = within(screen.getByTestId('action-draft-row')).getByTestId('action-draft-excerpt');
        expect(cell.textContent).toHaveLength(122);
        expect(cell.textContent?.endsWith(' …')).toBe(true);
        expect(cell.querySelector('script')).toBeNull();
    });

    it('creates an action draft', async () => {
        const user = userEvent.setup();
        renderView();
        await user.click(screen.getByRole('button', { name: 'Entwurf erstellen' }));
        const dialog = within(screen.getByTestId('action-draft-create-dialog'));
        expect(dialog.queryByRole('button', { name: /senden/i })).not.toBeInTheDocument();
        await user.selectOptions(dialog.getByLabelText('Aktion'), 'invite');
        await user.type(dialog.getByLabelText('Zusammenfassung'), 'Neue Einladung');
        fireEvent.change(dialog.getByLabelText('Vorbefüllte Angaben'), {
            target: { value: '{"gallery_id":"g-1"}' },
        });
        await user.click(dialog.getByRole('button', { name: 'Als Entwurf speichern' }));
        await waitFor(() => expect(actions.createDraft).toHaveBeenCalledWith({
            action: 'invite', summary: 'Neue Einladung', payload: { gallery_id: 'g-1' },
        }));
    });

    it('edits the payload', async () => {
        const user = userEvent.setup();
        renderView();
        const row = within(screen.getAllByTestId('action-draft-row')[0]);
        await user.click(row.getByRole('button', { name: 'Aktions-Entwurf Angebot 42 an kunde@example.de bearbeiten' }));
        await waitFor(() => expect(screen.getByTestId('action-draft-edit-dialog')).toBeInTheDocument());
        const dialog = within(screen.getByTestId('action-draft-edit-dialog'));
        expect(dialog.getByText('Angebot')).toBeInTheDocument();
        await user.clear(dialog.getByLabelText('Zusammenfassung'));
        await user.type(dialog.getByLabelText('Zusammenfassung'), 'Angebot 43');
        fireEvent.change(dialog.getByLabelText('Vorbefüllte Angaben'), {
            target: { value: '{"order_id":8}' },
        });
        await user.click(dialog.getByRole('button', { name: 'Als Entwurf speichern' }));
        await waitFor(() => expect(actions.updateDraft).toHaveBeenCalledWith('draft-1', {
            summary: 'Angebot 43', payload: { order_id: 8 },
        }));
    });

    it('moves an action draft to trash only after confirmation', async () => {
        const user = userEvent.setup();
        renderView();
        const row = within(screen.getAllByTestId('action-draft-row')[0]);
        await user.click(row.getByRole('button', { name: 'Aktions-Entwurf Angebot 42 an kunde@example.de in den Papierkorb verschieben' }));
        expect(actions.deleteDraft).not.toHaveBeenCalled();
        const dialog = within(screen.getByTestId('action-draft-delete-dialog'));
        expect(dialog.getByText(/kann dort wiederhergestellt werden/)).toBeInTheDocument();
        await user.click(dialog.getByRole('button', { name: 'In Papierkorb verschieben' }));
        await waitFor(() => expect(actions.deleteDraft).toHaveBeenCalledWith(draft.id));
    });

    it('keeps cancelled rows read-only apart from the detail link', () => {
        mockDrafts([cancelledDraft]);
        renderView();
        const row = within(screen.getByTestId('action-draft-row'));
        expect(row.getAllByText('Abgebrochen')).toHaveLength(2);
        expect(row.getByTestId('action-draft-cancelled-hint')).toHaveTextContent('Abgebrochen');
        expect(row.getByTestId('action-draft-open-link')).toBeInTheDocument();
        expect(row.queryByRole('button', { name: /löschen/i })).not.toBeInTheDocument();
        expect(row.queryByRole('button', { name: /bearbeiten/i })).not.toBeInTheDocument();
    });

    it('keeps executed rows read-only apart from the detail link', () => {
        mockDrafts([sentDraft]);
        renderView();
        const row = within(screen.getByTestId('action-draft-row'));
        expect(row.getByText('Bereits ausgeführt')).toBeInTheDocument();
        expect(row.getByTestId('action-draft-open-link')).toBeInTheDocument();
        expect(row.queryByRole('button', { name: /löschen/i })).not.toBeInTheDocument();
        expect(row.queryByRole('button', { name: /bearbeiten/i })).not.toBeInTheDocument();
    });

    it('shows a useful empty state with a create action', async () => {
        mockDrafts([]);
        const user = userEvent.setup();
        renderView();

        const main = within(screen.getByRole('main'));
        expect(main.getByText('Bereite eine fachliche Aktion vor, ohne sie bereits auszuführen.')).toBeInTheDocument();
        expect(main.queryByTestId('action-draft-create-dialog')).not.toBeInTheDocument();
        await user.click(main.getAllByRole('button', { name: 'Entwurf erstellen' })[1]);
        expect(main.getByTestId('action-draft-create-dialog')).toBeInTheDocument();
    });

    it('offers retry when the draft list fails to load', async () => {
        mockDrafts([], new Error('network'));
        const user = userEvent.setup();
        renderView();

        const main = within(screen.getByRole('main'));
        await user.click(main.getByRole('button', { name: 'Erneut versuchen' }));
        expect(actions.reload).toHaveBeenCalledOnce();
    });

    it('associates invalid summary and JSON errors with their fields', async () => {
        const user = userEvent.setup();
        renderView();
        await user.click(screen.getByRole('button', { name: 'Entwurf erstellen' }));
        const dialog = within(screen.getByTestId('action-draft-create-dialog'));
        await user.clear(dialog.getByLabelText('Zusammenfassung'));
        fireEvent.change(dialog.getByLabelText('Vorbefüllte Angaben'), { target: { value: '[]' } });
        await user.click(dialog.getByRole('button', { name: 'Als Entwurf speichern' }));

        const summary = dialog.getByLabelText('Zusammenfassung');
        const payload = dialog.getByLabelText('Vorbefüllte Angaben');
        expect(summary).toHaveAttribute('aria-invalid', 'true');
        expect(payload).toHaveAttribute('aria-invalid', 'true');
        expect(dialog.getByText('Bitte gib eine Zusammenfassung ein.')).toHaveAttribute('role', 'alert');
        expect(dialog.getByText('Bitte gib ein gültiges JSON-Objekt ein.')).toHaveAttribute('role', 'alert');
        expect(summary.getAttribute('aria-describedby')).toBeTruthy();
        expect(payload.getAttribute('aria-describedby')).toBeTruthy();
    });
});
