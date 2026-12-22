import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import PhotographerProductionBoard from '../photographer/PhotographerProductionBoard';

vi.mock('../../logic/useProductionBoard', () => ({
    useProductionBoard: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

const { showToast } = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast, confirm: vi.fn().mockResolvedValue(true) }),
}));

vi.mock('../components/KanbanBoard', () => ({
    default: ({ title, columns, items, renderCard, beforeColumns }: {
        title: string;
        columns: Array<{ status: string; label: string }>;
        items: Array<{ id: string; status: string }>;
        renderCard: (item: { id: string; status: string }) => React.ReactNode;
        beforeColumns?: React.ReactNode;
    }) => (
        <div>
            <h1>{title}</h1>
            {beforeColumns}
            {columns.map(c => <div key={c.status}>{c.label}</div>)}
            {items.map(item => <div key={item.id} data-testid="job-card">{renderCard(item)}</div>)}
        </div>
    ),
}));

import { useProductionBoard } from '../../logic/useProductionBoard';
import { usePermissions } from '../../logic/usePermissions';

const owner = { id: 'u1', name: 'Florian' };
const job = {
    id: 'j1',
    status: 'importiert',
    position: 0,
    owner,
    assignee: null,
    created_at: '2026-08-02T10:00:00Z',
    other_track_status: null,
    events: [],
    name: 'Hochzeit Sommer',
    lightroom_catalog: null,
    lightroom_catalog_is_mine: false,
    total_count: 0,
    selected_count: 0,
    target_gallery_id: null,
};

function jobWith(overrides: Record<string, unknown>) {
    return { ...job, ...overrides };
}

describe('PhotographerProductionBoard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: true,
            isSuperAdmin: false,
        } as never);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [job],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject: vi.fn(),
        } as never);
    });

    it('renders the production board title', () => {
        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText('Bildbearbeitung')).toBeInTheDocument();
    });

    it('renders the Nicht importiert, Importiert, Culling, Bearbeitung, Exportiert and Abgebrochen columns', () => {
        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText('Nicht importiert', { selector: 'div' })).toBeInTheDocument();
        expect(screen.getByText('Importiert', { selector: 'div' })).toBeInTheDocument();
        expect(screen.getByText('Culling', { selector: 'div' })).toBeInTheDocument();
        expect(screen.getByText('Bearbeitung', { selector: 'div' })).toBeInTheDocument();
        expect(screen.getByText('Exportiert', { selector: 'div' })).toBeInTheDocument();
        expect(screen.getByText('Abgebrochen', { selector: 'div' })).toBeInTheDocument();
        expect(screen.queryByText('Veröffentlicht', { selector: 'div' })).not.toBeInTheDocument();
    });

    it('renders a job card when data is present', () => {
        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText('Hochzeit Sommer')).toBeInTheDocument();
    });

    it('renders the shared name on the photo card', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ name: 'Gemeinsamer Auftragsname' })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText('Gemeinsamer Auftragsname')).toBeInTheDocument();
        expect(screen.queryByText('Hochzeit Sommer')).not.toBeInTheDocument();
    });

    it('does not invent a photo name from the retired title column', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ name: null, title: 'Legacy Auftrag' })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.queryByText('Legacy Auftrag')).not.toBeInTheDocument();
    });

    it('shows the catalog name when it belongs to the viewer', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ lightroom_catalog: '2026-08', lightroom_catalog_is_mine: true })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText('2026-08')).toBeInTheDocument();
        expect(screen.getByText('2026-08').closest('.badge')).not.toBeNull();
    });

    it('hides the catalog name for foreign catalogs', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ lightroom_catalog: 'Fremder Katalog', lightroom_catalog_is_mine: false })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.queryByText('Fremder Katalog')).not.toBeInTheDocument();
    });

    it('shows the catalog name to super admins even for foreign catalogs', () => {
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: true,
            isSuperAdmin: true,
        } as never);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ lightroom_catalog: 'Fremder Katalog', lightroom_catalog_is_mine: false })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        const badgeContent = screen.getByText('Fremder Katalog');
        expect(badgeContent.closest('.badge')).not.toBeNull();
    });

    it('shows a spinner while loading', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: undefined,
            isLoading: true,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);
        renderWithProviders(<PhotographerProductionBoard />);
        expect(document.querySelector('.loading-spinner')).toBeInTheDocument();
    });

    it('blocks access without permission', () => {
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: false,
        } as never);
        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.getByText(/Kein Zugriff/i)).toBeInTheDocument();
        expect(screen.queryByText('Bildbearbeitung')).not.toBeInTheDocument();
    });

    it('renders the Lightroom catalog as a badge when it belongs to the viewer', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ lightroom_catalog: '2026-08', lightroom_catalog_is_mine: true })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);

        const badgeContent = screen.getByText('2026-08');
        expect(badgeContent.closest('.badge')).not.toBeNull();
    });

    // PJ-09: the destructive card action carries a name that includes the job.
    it('names the delete action after the job and removes it after confirmation', async () => {
        const user = userEvent.setup();
        const remove = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [job],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove,
            handoffToProject: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        const deleteButton = screen.getByRole('button', {name: 'Auftrag Hochzeit Sommer löschen'});
        // PJ-07: the icon-only action is a 44px touch target.
        expect(deleteButton).toHaveClass('min-h-11', 'min-w-11');
        await user.click(deleteButton);
        expect(remove).toHaveBeenCalledWith('j1');
    });

    // PJ-08: on a phone the six columns stack, so the jump bar names each
    // column with its count and scrolls to it.
    it('renders a column jump bar with counts that scrolls to the column', async () => {
        const user = userEvent.setup();
        const target = document.createElement('div');
        target.id = 'kanban-column-exportiert';
        const scrollIntoView = vi.fn();
        target.scrollIntoView = scrollIntoView;
        document.body.appendChild(target);

        renderWithProviders(<PhotographerProductionBoard />);

        const bar = screen.getByRole('group', {name: 'Zu Spalte springen'});
        expect(bar).toBeInTheDocument();
        const chip = screen.getByRole('button', {name: /Exportiert/});
        expect(chip).toHaveClass('min-h-11');

        await user.click(chip);
        expect(scrollIntoView).toHaveBeenCalledWith({behavior: 'smooth', block: 'start'});

        target.remove();
    });

    it('counts the jobs per column in the jump bar', () => {
        renderWithProviders(<PhotographerProductionBoard />);
        const importiertChip = screen.getByRole('button', {name: /^Importiert/});
        expect(importiertChip).toHaveTextContent('1');
        const abgebrochenChip = screen.getByRole('button', {name: /^Abgebrochen/});
        expect(abgebrochenChip).toHaveTextContent('0');
    });

    it('renders a status select on each job card and moves the job to the selected column', async () => {
        const user = userEvent.setup();
        const move = vi.fn().mockResolvedValue(undefined);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [job],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move,
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);

        const selects = screen.getAllByLabelText(/Status für Auftrag .* ändern/);
        expect(selects).toHaveLength(1);

        await user.selectOptions(selects[0], 'exportiert');

        expect(move).toHaveBeenCalledWith('j1', 'exportiert', 0);
    });

    it('renders the note preview with the full note as tooltip', () => {
        const notes = 'Dringend: Raw-Dateien sichern';
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ notes })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);

        const notePreview = screen.getByText(notes);
        expect(notePreview).toHaveClass('tooltip');
        expect(notePreview).toHaveAttribute('data-tip', notes);
    });

    it('renders the assignee as a badge with priority over the owner', () => {
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ assignee: { id: 'u9', name: 'Sarah' } })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);

        const badgeContent = screen.getByText('Sarah');
        expect(badgeContent.closest('.badge')).not.toBeNull();
        expect(screen.queryByText('Florian')).not.toBeInTheDocument();
    });

    it('offers the reverse handoff to a super admin and calls the hook', async () => {
        const user = userEvent.setup();
        const handoffToProject = vi.fn().mockResolvedValue(undefined);
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: true,
            isSuperAdmin: true,
        } as never);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [job],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject,
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        await user.click(screen.getByRole('button', { name: 'In Projekt übernehmen' }));

        expect(handoffToProject).toHaveBeenCalledWith('j1');
        expect(showToast).toHaveBeenCalledWith('success', 'In Projekt übernommen');
    });

    it('hides the reverse handoff for non-super-admins and for items with a project track', () => {
        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.queryByRole('button', { name: 'In Projekt übernehmen' })).not.toBeInTheDocument();

        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: true,
            isSuperAdmin: true,
        } as never);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [jobWith({ other_track_status: 'anfrage' })],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject: vi.fn(),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        expect(screen.queryByRole('button', { name: 'In Projekt übernehmen' })).not.toBeInTheDocument();
        expect(screen.getAllByText('Übernommen')).toHaveLength(1);
    });

    it('shows an error toast when the reverse handoff fails', async () => {
        const user = userEvent.setup();
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProductionBoard: true,
            isSuperAdmin: true,
        } as never);
        vi.mocked(useProductionBoard).mockReturnValue({
            photoJobs: [job],
            isLoading: false,
            error: undefined,
            create: vi.fn(),
            update: vi.fn(),
            move: vi.fn(),
            remove: vi.fn(),
            handoffToProject: vi.fn().mockRejectedValue(new Error('Netzwerkfehler')),
        } as never);

        renderWithProviders(<PhotographerProductionBoard />);
        await user.click(screen.getByRole('button', { name: 'In Projekt übernehmen' }));

        expect(showToast).toHaveBeenCalledWith('error', 'Netzwerkfehler');
    });
});