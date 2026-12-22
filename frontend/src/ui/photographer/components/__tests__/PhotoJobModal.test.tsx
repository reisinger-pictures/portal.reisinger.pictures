import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import userEvent from '@testing-library/user-event';
import PhotoJobModal from '../PhotoJobModal';
import type { PhotoJob } from '../../../../logic/useProductionBoard';

vi.mock('../../../../logic/useUsers', () => ({
    useUsers: vi.fn(),
}));

vi.mock('../../../../logic/useGalleries', () => ({
    useProtectedGalleries: vi.fn(),
}));

vi.mock('../../../../logic/useLightroomCatalogs', () => ({
    useLightroomCatalogs: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import { useUsers } from '../../../../logic/useUsers';
import { useProtectedGalleries } from '../../../../logic/useGalleries';
import { useLightroomCatalogs } from '../../../../logic/useLightroomCatalogs';
import { useUI } from '../../../components/UIContext';

const catalogs = [
    { id: 'c1', name: '2026-08', position: 0 },
    { id: 'c2', name: '2026-07', position: 1 },
];

const statusOptions = [
    { value: 'importiert', label: 'Importiert' },
    { value: 'culling', label: 'Culling' },
    { value: 'bearbeitung', label: 'Bearbeitung' },
    { value: 'exportiert', label: 'Exportiert' },
    { value: 'abgebrochen', label: 'Abgebrochen' },
];

const editingPhotoJob: PhotoJob = {
    id: 'j1',
    status: 'exportiert',
    position: 2,
    owner: { id: 'o1', name: 'Owner' },
    assignee: null,
    created_at: '2026-01-01T00:00:00.000Z',
    other_track_status: null,
    events: [],
    name: 'Hochzeit Sommer',
    lightroom_catalog: null,
    lightroom_catalog_is_mine: false,
    total_count: 0,
    selected_count: 0,
    target_gallery_id: null,
    notes: null,
};

function setupMocks(overrides: Record<string, unknown> = {}) {
    const showToast = vi.fn();
    vi.mocked(useUsers).mockReturnValue({ users: [], roles: [], createUser: vi.fn(), updateUser: vi.fn(), deleteUser: vi.fn() });
    vi.mocked(useProtectedGalleries).mockReturnValue({
        tree: { root_galleries: [], groups: [] },
        isLoading: false,
        isError: undefined,
        mutate: vi.fn(),
        createGroup: vi.fn(),
        createGallery: vi.fn(),
        deleteGallery: vi.fn(),
        updateGroup: vi.fn(),
        deleteGroup: vi.fn(),
        updateGallery: vi.fn(),
    });
    vi.mocked(useLightroomCatalogs).mockReturnValue({
        lightroomCatalogs: catalogs,
        isLoading: false,
        error: undefined,
        create: vi.fn(),
        update: vi.fn(),
        remove: vi.fn(),
        ...overrides,
    });
    vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });
    return { showToast };
}

function getCatalogSelect() {
    const formControl = screen.getByText('Lightroom-Katalog').closest('.form-control') as HTMLElement;
    return within(formControl).getByRole('combobox');
}

function getStatusSelect() {
    const formControl = screen.getByText('Status').closest('.form-control') as HTMLElement;
    return within(formControl).getByRole('combobox') as HTMLSelectElement;
}

describe('PhotoJobModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        setupMocks();
    });

    it('renders catalog options in the Lightroom-Katalog select', () => {
        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={[{ value: 'importiert', label: 'Importiert' }]}
                onSave={vi.fn()}
            />,
        );

        const select = getCatalogSelect();
        expect(within(select).getByRole('option', { name: 'Kein Katalog' })).toBeInTheDocument();
        expect(within(select).getByRole('option', { name: '2026-08' })).toBeInTheDocument();
        expect(within(select).getByRole('option', { name: '2026-07' })).toBeInTheDocument();
        expect(within(select).getAllByRole('option')).toHaveLength(3);
        expect(select).toHaveValue('');
    });

    it('renders only the empty option and a visible error when the catalogs request errors', () => {
        setupMocks({ error: new Error('Kaputt'), lightroomCatalogs: undefined });

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={[{ value: 'importiert', label: 'Importiert' }]}
                onSave={vi.fn()}
            />,
        );

        const select = getCatalogSelect();
        expect(within(select).getAllByRole('option')).toHaveLength(1);
        expect(within(select).getByRole('option', { name: 'Kein Katalog' })).toBeInTheDocument();
        // PJ-03: the failure is no longer silent.
        expect(screen.getByText(/Kataloge konnten nicht geladen werden/)).toBeInTheDocument();
    });

    // PJ-03 regression: with a failed catalog list the stored catalog had no
    // `<option>`, the select fell back to "Kein Katalog" and the next save
    // wrote that emptiness back. The stored value now stays selectable.
    it('keeps the stored catalog selectable when the list fails', () => {
        setupMocks({ error: new Error('Kaputt'), lightroomCatalogs: undefined });

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                editing={{ ...editingPhotoJob, lightroom_catalog: '2026-08' }}
                onSave={vi.fn()}
            />,
        );

        const select = getCatalogSelect() as HTMLSelectElement;
        expect(select.value).toBe('2026-08');
        expect(within(select).getByRole('option', { name: '2026-08' })).toBeInTheDocument();
    });

    it('keeps a stored catalog selectable that is absent from a loaded list', () => {
        setupMocks();

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                editing={{ ...editingPhotoJob, lightroom_catalog: 'Gelöschter Katalog' }}
                onSave={vi.fn()}
            />,
        );

        const select = getCatalogSelect() as HTMLSelectElement;
        expect(select.value).toBe('Gelöschter Katalog');
    });

    // PJ-03 for the target gallery: a job whose gallery is not in the tree
    // (unreadable or failed list) keeps that id selectable.
    it('keeps a stored target gallery selectable and shows the gallery load error', () => {
        vi.mocked(useProtectedGalleries).mockReturnValue({
            tree: undefined,
            isLoading: false,
            isError: new Error('Kaputt'),
            mutate: vi.fn(),
        } as never);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                editing={{ ...editingPhotoJob, target_gallery_id: 'g-123' }}
                onSave={vi.fn()}
            />,
        );

        const select = screen.getByLabelText('Ziel-Galerie') as HTMLSelectElement;
        expect(select.value).toBe('g-123');
        expect(screen.getByText(/Galerien konnten nicht geladen werden/)).toBeInTheDocument();
    });

    // PJ-06: every field is associated with its label.
    it('associates all fields with their labels', () => {
        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                onSave={vi.fn()}
            />,
        );

        for (const label of ['Titel', 'Lightroom-Katalog', 'Ziel-Galerie', 'Bilder gesamt', 'Bilder selektiert', 'Zuständig', 'Status', 'Notiz']) {
            const field = screen.getByLabelText(label);
            expect(field).toBeInTheDocument();
            expect(field).toBeEnabled();
        }
    });

    it('submits the selected catalog name as lightroom_catalog', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={[{ value: 'importiert', label: 'Importiert' }]}
                onSave={onSave}
            />,
        );

        const titleInput = screen.getByText('Titel').closest('.form-control')!.querySelector('input')!;
        await user.type(titleInput, 'Hochzeit Sommer');

        await user.selectOptions(getCatalogSelect(), '2026-08');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ lightroom_catalog: '2026-08' }));
    });

    it('submits the notes textarea as notes', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={[{ value: 'importiert', label: 'Importiert' }]}
                onSave={onSave}
            />,
        );

        const titleInput = screen.getByText('Titel').closest('.form-control')!.querySelector('input')!;
        await user.type(titleInput, 'Hochzeit Sommer');

        const notesTextarea = screen.getByText('Notiz').closest('.form-control')!.querySelector('textarea')!;
        await user.type(notesTextarea, 'Wichtige Notiz für die Bearbeitung');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: 'Wichtige Notiz für die Bearbeitung' }));
    });

    it('submits notes as null when left empty', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={[{ value: 'importiert', label: 'Importiert' }]}
                onSave={onSave}
            />,
        );

        const titleInput = screen.getByText('Titel').closest('.form-control')!.querySelector('input')!;
        await user.type(titleInput, 'Hochzeit Sommer');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ notes: null }));
    });

    it('submits the defaultStatus when creating a new photo job', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="culling"
                statusOptions={statusOptions}
                onSave={onSave}
            />,
        );

        await waitFor(() => {
            expect(getStatusSelect().value).toBe('culling');
        });

        const titleInput = screen.getByText('Titel').closest('.form-control')!.querySelector('input')!;
        await user.type(titleInput, 'Hochzeit Sommer');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ status: 'culling' }));
    });

    it('submits the editing status when editing a photo job', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="culling"
                statusOptions={statusOptions}
                editing={editingPhotoJob}
                onSave={onSave}
            />,
        );

        await waitFor(() => {
            expect(getStatusSelect().value).toBe('exportiert');
        });

        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ status: 'exportiert' }));
    });

    it('resets the status to the new defaultStatus when reopened for a different column', async () => {
        const user = userEvent.setup();
        const onSave = vi.fn().mockResolvedValue(undefined);

        const { rerender } = renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="culling"
                statusOptions={statusOptions}
                onSave={onSave}
            />,
        );

        await waitFor(() => {
            expect(getStatusSelect().value).toBe('culling');
        });

        rerender(
            <PhotoJobModal
                isOpen={false}
                onClose={vi.fn()}
                defaultStatus="culling"
                statusOptions={statusOptions}
                onSave={onSave}
            />,
        );

        expect(screen.queryByRole('button', { name: 'Speichern' })).not.toBeInTheDocument();

        rerender(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="bearbeitung"
                statusOptions={statusOptions}
                onSave={onSave}
            />,
        );

        await waitFor(() => {
            expect(getStatusSelect().value).toBe('bearbeitung');
        });

        const titleInput = screen.getByText('Titel').closest('.form-control')!.querySelector('input')!;
        await user.type(titleInput, 'Hochzeit Sommer');
        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ status: 'bearbeitung' }));
    });

    it('shows the chronik with German track name, transitions, user and timestamp while editing', () => {
        renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                editing={{
                    ...editingPhotoJob,
                    events: [
                        { id: 7, track: 'photo', from_status: 'nicht_importiert', to_status: 'importiert', user_name: 'E2E Fotograf', created_at: '2026-01-01T08:15:00Z' },
                        { id: 8, track: 'photo', from_status: 'importiert', to_status: 'exportiert', user_name: 'E2E Fotograf', created_at: '2026-01-03T09:45:00Z' },
                    ],
                }}
                onSave={vi.fn()}
            />,
        );

        const chronik = screen.getByTestId('workflow-event-history');
        expect(within(chronik).getByText('Chronik')).toBeInTheDocument();
        expect(within(chronik).getAllByText('Bildbearbeitung')).toHaveLength(2);
        expect(within(chronik).getByText('Nicht importiert → Importiert')).toBeInTheDocument();
        expect(within(chronik).getByText('Importiert → Exportiert')).toBeInTheDocument();
        expect(within(chronik).getAllByText('E2E Fotograf')).toHaveLength(2);
        expect(within(chronik).getByText('03.01.2026 09:45')).toBeInTheDocument();
    });

    it('does not show a chronik when creating or when there are no events', () => {
        const { rerender } = renderWithProviders(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                onSave={vi.fn()}
            />,
        );
        expect(screen.queryByTestId('workflow-event-history')).not.toBeInTheDocument();

        rerender(
            <PhotoJobModal
                isOpen
                onClose={vi.fn()}
                defaultStatus="importiert"
                statusOptions={statusOptions}
                editing={editingPhotoJob}
                onSave={vi.fn()}
            />,
        );
        expect(screen.queryByTestId('workflow-event-history')).not.toBeInTheDocument();
    });
});
