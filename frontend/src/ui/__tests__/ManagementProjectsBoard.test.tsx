import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import userEvent from '@testing-library/user-event';
import ManagementProjectsBoard from '../management/ManagementProjectsBoard';

vi.mock('../../logic/useProjectsBoard', () => ({
    useProjectsBoard: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../components/UIContext', () => ({
    useUI: vi.fn(),
}));

const { projectPdfFileUploadMock, projectPdfCb, pdfDropState } = vi.hoisted(() => ({
    projectPdfFileUploadMock: vi.fn(),
    projectPdfCb: { current: null as ((data: never) => void) | null },
    pdfDropState: { isDragging: false, isExtracting: false },
}));

vi.mock('../../logic/useProjectPdfDrop', () => ({
    useProjectPdfDrop: (cb: (data: never) => void) => {
        projectPdfCb.current = cb;
        return {
            isDragging: pdfDropState.isDragging,
            isExtracting: pdfDropState.isExtracting,
            handleDragOver: vi.fn(),
            handleDragLeave: vi.fn(),
            handleDrop: vi.fn(),
            handleFileUpload: projectPdfFileUploadMock,
        };
    },
}));

// PB-09: render cards inside their column (via renderColumnHeader) instead of
// flat — a wrong column placement must now fail a test.
vi.mock('../components/KanbanBoard', () => ({
    default: ({ title, columns, items, renderCard, renderColumnHeader }: {
        title: string;
        columns: Array<{ status: string; label: string }>;
        items: Array<{ id: string; status: string }>;
        renderCard: (item: never) => React.ReactNode;
        renderColumnHeader?: (status: string, label: string) => React.ReactNode;
    }) => (
        <div>
            <h1>{title}</h1>
            {columns.map(c => (
                <div key={c.status} data-testid={`column-${c.status}`}>
                    {renderColumnHeader?.(c.status, c.label)}
                    {items.filter(item => item.status === c.status).map(item => (
                        <div key={item.id} data-testid="project-card">{renderCard(item as never)}</div>
                    ))}
                </div>
            ))}
        </div>
    ),
}));

vi.mock('../management/components/ProjectModal', () => ({
    default: ({ isOpen, defaultStatus, editing, initial }: {
        isOpen: boolean;
        defaultStatus?: string;
        editing?: { id: string } | null;
        initial?: { name?: string };
    }) => (isOpen ? (
        <div data-testid="project-modal">
            <span>status:{defaultStatus}</span>
            <span>editing:{editing?.id ?? 'neu'}</span>
            <span>name:{initial?.name ?? ''}</span>
        </div>
    ) : null),
}));

import { useProjectsBoard } from '../../logic/useProjectsBoard';
import { usePermissions } from '../../logic/usePermissions';
import { useUI } from '../components/UIContext';

const owner = { id: 'u1', name: 'Florian' };
const unlinkedProject = {
    id: 'p1',
    status: 'anfrage',
    position: 0,
    owner,
    assignee: null,
    created_at: '2026-08-02T10:00:00Z',
    name: 'Muster GmbH',
    email: '',
    phone: null,
    package: null,
    price_cents: 0,
    payment_status: 'open',
    other_track_status: null,
    events: [],
    notes: null,
};
const handedOffProject = {
    ...unlinkedProject,
    id: 'p2',
    position: 1,
    name: 'Beispiel AG',
    other_track_status: 'nicht_importiert',
};

function setupMocks(overrides: Record<string, unknown> = {}) {
    const handoff = vi.fn().mockResolvedValue(undefined);
    const move = vi.fn().mockResolvedValue(undefined);
    const remove = vi.fn().mockResolvedValue(undefined);
    const showToast = vi.fn();
    const confirm = vi.fn().mockResolvedValue(true);

    vi.mocked(usePermissions).mockReturnValue({
        canAccessProjectsBoard: true,
        isSuperAdmin: true,
    } as never);

    vi.mocked(useProjectsBoard).mockReturnValue({
        projects: [unlinkedProject, handedOffProject],
        isLoading: false,
        error: undefined,
        mutate: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        move,
        remove,
        handoff,
        ...overrides,
    });

    vi.mocked(useUI).mockReturnValue({
        showToast,
        confirm,
        hasUnsavedChanges: false,
        setUnsavedChanges: vi.fn(),
    });

    return { handoff, move, remove, showToast, confirm };
}

describe('ManagementProjectsBoard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        pdfDropState.isDragging = false;
        pdfDropState.isExtracting = false;
        setupMocks();
    });

    it('renders the Veröffentlicht, Abgeschlossen and Storniert columns', () => {
        renderWithProviders(<ManagementProjectsBoard />);
        expect(screen.getByTestId('column-veröffentlicht')).toBeInTheDocument();
        expect(screen.getByTestId('column-abgeschlossen')).toBeInTheDocument();
        expect(screen.getByTestId('column-storniert')).toBeInTheDocument();
        // PB-09: both fixture projects sit in their own column, not flat.
        expect(screen.getByTestId('column-anfrage')).toHaveTextContent('Muster GmbH');
        expect(screen.getByTestId('column-angebot')).not.toHaveTextContent('Muster GmbH');
    });

    it('renders a handoff button for super admins when the project is not linked', () => {
        renderWithProviders(<ManagementProjectsBoard />);
        expect(screen.getByText('In Bildbearbeitung übernehmen')).toBeInTheDocument();
        expect(screen.getAllByRole('button', { name: /in Bildbearbeitung übernehmen/i })).toHaveLength(1);
        expect(screen.getByRole('button', { name: /in Bildbearbeitung übernehmen/i })).toBeEnabled();
    });

    // #400: der Angebots-Drop braucht einen sichtbaren, beschrifteten
    // Einstieg (44 px) — er füttert dieselbe Extraktion wie der Drop.
    it('offers a visible 44px offer-PDF button that feeds the picker handler into the extraction', () => {
        renderWithProviders(<ManagementProjectsBoard />);

        const button = screen.getByTestId('projects-board-offer-upload');
        expect(button).toBeVisible();
        expect(button).toHaveTextContent('Angebot importieren (.pdf)');
        expect(button.className).toContain('min-h-11');
        // PB-01: the picker input stays keyboard-focusable (sr-only, never
        // display:none) so the visible button is reachable without a mouse.
        expect(button.className).toContain('focus-within:ring-2');
        const input = screen.getByTestId('projects-board-offer-file');
        expect(input).toHaveClass('sr-only');
        expect(input).not.toHaveClass('hidden');

        const file = new File(['%PDF-1.4'], 'angebot.pdf', {type: 'application/pdf'});
        fireEvent.change(screen.getByTestId('projects-board-offer-file'), {target: {files: [file]}});

        expect(projectPdfFileUploadMock).toHaveBeenCalledTimes(1);
    });

    it('renders the Übernommen badge when other_track_status is set', () => {
        renderWithProviders(<ManagementProjectsBoard />);
        expect(screen.getByText('Übernommen')).toBeInTheDocument();
        expect(screen.getByText('Übernommen').closest('.badge')).not.toBeNull();
    });

    it('calls handoff and shows a success toast when the handoff button is clicked', async () => {
        const user = userEvent.setup();
        const { handoff, showToast } = setupMocks();

        renderWithProviders(<ManagementProjectsBoard />);
        await user.click(screen.getByText('In Bildbearbeitung übernehmen'));

        expect(handoff).toHaveBeenCalledWith('p1');
        expect(showToast).toHaveBeenCalledWith('success', expect.stringContaining('übernommen'));
    });

    it('does not render the handoff button for non-super admins', () => {
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProjectsBoard: true,
            isSuperAdmin: false,
        } as never);

        renderWithProviders(<ManagementProjectsBoard />);
        expect(screen.queryByText('In Bildbearbeitung übernehmen')).not.toBeInTheDocument();
    });

    it('renders the note preview with the full note as tooltip', () => {
        const notes = 'Wichtige interne Notiz für das Projekt';
        setupMocks({ projects: [{ ...unlinkedProject, notes }] });

        renderWithProviders(<ManagementProjectsBoard />);

        const notePreview = screen.getByText(notes);
        expect(notePreview).toBeInTheDocument();
        expect(notePreview).toHaveClass('tooltip');
        expect(notePreview).toHaveAttribute('data-tip', notes);
    });

    it('renders the assignee as a badge with priority over the owner', () => {
        setupMocks({
            projects: [{ ...unlinkedProject, assignee: { id: 'u9', name: 'Sarah' } }],
        });

        renderWithProviders(<ManagementProjectsBoard />);

        const badgeContent = screen.getByText('Sarah');
        expect(badgeContent.closest('.badge')).not.toBeNull();
        expect(screen.queryByText('Florian')).not.toBeInTheDocument();
    });

    it('renders the shared name on the project card', () => {
        setupMocks({ projects: [{ ...unlinkedProject, name: 'Gemeinsamer Projektname' }] });

        renderWithProviders(<ManagementProjectsBoard />);

        expect(screen.getByText('Gemeinsamer Projektname')).toBeInTheDocument();
        expect(screen.queryByText('Muster GmbH')).not.toBeInTheDocument();
    });

    it('does not invent a project name from the retired client_name column', () => {
        setupMocks({ projects: [{ ...unlinkedProject, name: null, client_name: 'Legacy Kunde' }] });

        renderWithProviders(<ManagementProjectsBoard />);

        expect(screen.queryByText('Legacy Kunde')).not.toBeInTheDocument();
    });

    it('renders a status select on each card and moves the project to the selected column', async () => {
        const user = userEvent.setup();
        const { move } = setupMocks();

        renderWithProviders(<ManagementProjectsBoard />);

        const selects = screen.getAllByLabelText('Status ändern');
        expect(selects).toHaveLength(2);

        await user.selectOptions(selects[0], 'bezahlt');

        expect(move).toHaveBeenCalledWith('p1', 'bezahlt', 0);
    });

    it('falls back to the owner name inside the assignee badge', () => {
        renderWithProviders(<ManagementProjectsBoard />);

        const badges = screen.getAllByText('Florian');
        expect(badges.length).toBeGreaterThan(0);
        for (const badge of badges) {
            expect(badge.closest('.badge')).not.toBeNull();
        }
    });

    // PB-09: gates and states that previously had no board-level test.
    it('shows a spinner while loading and no cards', () => {
        setupMocks({ projects: undefined, isLoading: true });
        const { container } = renderWithProviders(<ManagementProjectsBoard />);

        expect(container.querySelector('.loading-spinner')).not.toBeNull();
        expect(screen.queryByTestId('project-card')).not.toBeInTheDocument();
    });

    it('shows the error state when loading fails', () => {
        setupMocks({ projects: undefined, error: new Error('network') });
        renderWithProviders(<ManagementProjectsBoard />);

        expect(screen.getByText('Fehler beim Laden der Projekte.')).toBeInTheDocument();
        expect(screen.queryByTestId('project-card')).not.toBeInTheDocument();
    });

    it('blocks the board without projects-board access', () => {
        vi.mocked(usePermissions).mockReturnValue({
            canAccessProjectsBoard: false,
            isSuperAdmin: true,
        } as never);
        renderWithProviders(<ManagementProjectsBoard />);

        expect(screen.getByText('Kein Zugriff auf dieses Board.')).toBeInTheDocument();
        expect(screen.queryByTestId('project-card')).not.toBeInTheDocument();
    });

    it('does not delete when the confirmation is declined', async () => {
        const user = userEvent.setup();
        const { confirm, remove } = setupMocks();
        confirm.mockResolvedValue(false);

        renderWithProviders(<ManagementProjectsBoard />);
        await user.click(screen.getByRole('button', { name: 'Projekt Muster GmbH löschen' }));

        expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
            title: 'Projekt löschen?',
            confirmColor: 'error',
        }));
        expect(remove).not.toHaveBeenCalled();
    });

    it('deletes after confirmation via the named delete button (PB-04/PB-05)', async () => {
        const user = userEvent.setup();
        const { remove, showToast } = setupMocks();

        renderWithProviders(<ManagementProjectsBoard />);
        const button = screen.getByRole('button', { name: 'Projekt Muster GmbH löschen' });
        expect(button).toHaveClass('min-h-11');
        await user.click(button);

        expect(remove).toHaveBeenCalledWith('p1');
        expect(showToast).toHaveBeenCalledWith('success', expect.stringContaining('gelöscht'));
    });

    it('opens a new-project modal with the column status via its + button', async () => {
        const user = userEvent.setup();
        renderWithProviders(<ManagementProjectsBoard />);

        const button = screen.getByRole('button', { name: 'Neues Projekt in Angebot' });
        expect(button).toHaveClass('min-h-11');
        await user.click(button);

        expect(screen.getByTestId('project-modal')).toHaveTextContent('status:angebot');
        expect(screen.getByTestId('project-modal')).toHaveTextContent('editing:neu');
    });

    // PB-03: keyboard reorder within the column (adjacent positions).
    it('moves a project down/up within its column by keyboard buttons', async () => {
        const user = userEvent.setup();
        const { move } = setupMocks();

        renderWithProviders(<ManagementProjectsBoard />);

        const down = screen.getByRole('button', { name: 'Projekt Muster GmbH nach unten' });
        const upFirst = screen.getByRole('button', { name: 'Projekt Muster GmbH nach oben' });
        expect(upFirst).toBeDisabled();
        expect(down).toHaveClass('min-h-11');
        await user.click(down);
        expect(move).toHaveBeenCalledWith('p1', 'anfrage', 1);

        await user.click(screen.getByRole('button', { name: 'Projekt Beispiel AG nach oben' }));
        expect(move).toHaveBeenCalledWith('p2', 'anfrage', 0);
        expect(screen.getByRole('button', { name: 'Projekt Beispiel AG nach unten' })).toBeDisabled();
    });

    // PB-08: a PDF import opens the prefilled form in the Angebot column.
    it('opens the PDF-prefilled form in the Angebot column', () => {
        setupMocks();
        renderWithProviders(<ManagementProjectsBoard />);

        act(() => {
            (projectPdfCb.current as ((data: unknown) => void) | null)?.({
                customer_name: 'Import GmbH',
                customer_email: 'import@example.test',
            });
        });

        expect(screen.getByTestId('project-modal')).toHaveTextContent('status:angebot');
        expect(screen.getByTestId('project-modal')).toHaveTextContent('name:Import GmbH');
    });

    // PB-07: extraction spinner is announced, drag overlay needs a Files drag.
    it('announces extraction with visible status text', () => {
        pdfDropState.isExtracting = true;
        setupMocks();
        renderWithProviders(<ManagementProjectsBoard />);

        expect(screen.getByRole('status')).toHaveTextContent('Angebot wird gelesen');
        pdfDropState.isExtracting = false;
    });

    it('shows the drop overlay only for a Files drag, not an internal drag', () => {
        pdfDropState.isDragging = true;
        setupMocks();
        const { container } = renderWithProviders(<ManagementProjectsBoard />);
        const root = container.querySelector('.relative') as HTMLElement;

        fireEvent.dragEnter(root, { dataTransfer: { types: ['text/plain'] } });
        expect(screen.queryByText('Angebot hier ablegen')).not.toBeInTheDocument();

        fireEvent.dragEnter(root, { dataTransfer: { types: ['Files'] } });
        expect(screen.getByText('Angebot hier ablegen')).toBeInTheDocument();

        // Counter: entering a child raises it to 2; leaving the child (back
        // to 1) must not hide the overlay, leaving the board (0) does.
        fireEvent.dragEnter(root, { dataTransfer: { types: ['Files'] } });
        fireEvent.dragLeave(root, { dataTransfer: { types: ['Files'] } });
        expect(screen.getByText('Angebot hier ablegen')).toBeInTheDocument();
        fireEvent.dragLeave(root, { dataTransfer: { types: ['Files'] } });
        expect(screen.queryByText('Angebot hier ablegen')).not.toBeInTheDocument();
        pdfDropState.isDragging = false;
    });
});
