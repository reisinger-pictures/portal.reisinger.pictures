import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../../../test-setup';
import userEvent from '@testing-library/user-event';
import AIBatchEditModal from '../AIBatchEditModal';
import { ModalConfirmContext } from '../../../components/ModalConfirmContext';

vi.mock('../../../../logic/useAI', () => ({
    useAI: vi.fn(),
}));

vi.mock('../../../../logic/usePhoto', () => ({
    usePhoto: vi.fn(),
}));

vi.mock('../../../components/UIContext', () => ({
    useUI: vi.fn(),
}));

import { useAI } from '../../../../logic/useAI';
import { usePhoto } from '../../../../logic/usePhoto';
import { useUI } from '../../../components/UIContext';

const mockPhotos = [
    { id: 'p1', gallery_id: 'g1', filename: 'p1.jpg', lr_uuid: 'uuid-p1', width: 100, height: 100, rating: 0, comment: '', title: '', description: '', keywords: '', location: '', city: '', state: '', country: '', iso_country: '', thumb_url: '/thumb1.jpg', url: '/full1.jpg' },
    { id: 'p2', gallery_id: 'g1', filename: 'p2.jpg', lr_uuid: 'uuid-p2', width: 100, height: 100, rating: 0, comment: '', title: '', description: '', keywords: '', location: '', city: '', state: '', country: '', iso_country: '', thumb_url: '/thumb2.jpg', url: '/full2.jpg' },
    { id: 'p3', gallery_id: 'g1', filename: 'p3.jpg', lr_uuid: 'uuid-p3', width: 100, height: 100, rating: 0, comment: '', title: '', description: '', keywords: '', location: '', city: '', state: '', country: '', iso_country: '', thumb_url: '/thumb3.jpg', url: '/full3.jpg' },
];

function setupMocks(overrides: Record<string, unknown> = {}) {
    const mockGenerateMetadata = vi.fn();
    const mockUpdateMetadata = vi.fn();
    const showToast = vi.fn();

    vi.mocked(useAI).mockReturnValue({
        isAvailable: true,
        mode: 'server',
        modelId: 'gpt-4o',
        generateMetadata: mockGenerateMetadata,
        generateMetadataFromText: vi.fn(),
        updateBaseUrl: vi.fn(),
        ...overrides,
    });

    vi.mocked(usePhoto).mockReturnValue({
        updateMetadata: mockUpdateMetadata,
        getVersions: vi.fn(),
        revertMetadata: vi.fn(),
        deletePhoto: vi.fn(),
    });

    vi.mocked(useUI).mockReturnValue({ showToast, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() });

    return { mockGenerateMetadata, mockUpdateMetadata, showToast };
}

describe('AIBatchEditModal', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('no network')));
    });

    it('renders modal with 3 photos, all rows visible', () => {
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        expect(screen.getByText('KI Beschriftung')).toBeInTheDocument();
        expect(screen.getByText('Alle generieren (leere)')).toBeInTheDocument();
        expect(screen.getAllByLabelText(/Titel für /)).toHaveLength(3);
        expect(screen.getByLabelText('Titel für p3.jpg')).toBeInTheDocument();
    });

    it('KI Generieren button disabled when !isAvailable', () => {
        setupMocks({ isAvailable: false });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const buttons = screen.getAllByText('KI Generieren');
        buttons.forEach(btn => expect(btn).toBeDisabled());
    });

    it('badge shows "Nicht verfügbar" when mode=unavailable', () => {
        setupMocks({ mode: 'unavailable', isAvailable: false });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        expect(screen.getByText('Nicht verfügbar')).toBeInTheDocument();
        expect(screen.getByText('Nicht verfügbar')).toHaveClass('badge-error');
        expect(screen.queryByText(/Server:/)).not.toBeInTheDocument();
    });

    it('badge shows "Server: gpt-4o" when mode=server', () => {
        setupMocks({ mode: 'server', modelId: 'gpt-4o' });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        expect(screen.getByText(/Server: gpt-4o/)).toBeInTheDocument();
        expect(screen.getByText(/Server: gpt-4o/)).toHaveTextContent('Server: gpt-4o');
        expect(screen.queryByText('Nicht verfügbar')).not.toBeInTheDocument();
    });

    it('click KI Generieren on one row with empty context fills fields', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadata } = setupMocks();
        mockGenerateMetadata.mockResolvedValue({
            title: 'AI Title',
            description: 'AI Description',
            keywords: 'kw1, kw2',
            location: 'Vienna',
            detected_city: 'Vienna',
        });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const generateButtons = screen.getAllByText('KI Generieren');
        await user.click(generateButtons[0]);

        await vi.waitFor(() => {
            expect(mockGenerateMetadata).toHaveBeenCalledWith('p1', '', '', expect.any(AbortSignal), undefined);
        });

        // FS-20(a): the generated values actually land in the row's fields —
        // a generate that called the API but dropped the result must fail.
        await vi.waitFor(() => {
            expect(screen.getByLabelText('Titel für p1.jpg')).toHaveValue('AI Title');
        });
        expect(screen.getByLabelText('Beschreibung für p1.jpg')).toHaveValue('AI Description');
        expect(screen.getByLabelText('Keywords für p1.jpg')).toHaveValue('kw1, kw2');
        expect(screen.getByLabelText('Ort/Gebäude für p1.jpg')).toHaveValue('Vienna');
        expect(screen.getByLabelText('Stadt für p1.jpg')).toHaveValue('Vienna');
    });

    it('click KI Generieren with global+specific context passes correct parameters', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadata } = setupMocks();
        mockGenerateMetadata.mockResolvedValue({
            title: 'AI Title',
            description: 'AI Description',
            keywords: 'kw1, kw2',
            location: 'Vienna',
            detected_city: 'Vienna',
        });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const contextInput = screen.getByPlaceholderText(/z\.B\. Sommerfest/i);
        await user.type(contextInput, 'Global Context');

        const specificInputs = screen.getAllByPlaceholderText(/Spezifischer Bild-Kontext/i);
        await user.type(specificInputs[0], 'Specific Context');

        const generateButtons = screen.getAllByText('KI Generieren');
        await user.click(generateButtons[0]);

        await vi.waitFor(() => {
            expect(mockGenerateMetadata).toHaveBeenCalledWith('p1', 'Global Context', 'Specific Context', expect.any(AbortSignal), undefined);
        });
    });

    it('text input for specific context is editable per row', async () => {
        const user = userEvent.setup();
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const specificInputs = screen.getAllByPlaceholderText(/Spezifischer Bild-Kontext/i);
        await user.type(specificInputs[0], 'Row-specific context');

        expect(specificInputs[0]).toHaveValue('Row-specific context');
    });

    it('Alle generieren (leere) calls generate for empty rows', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadata } = setupMocks();
        mockGenerateMetadata.mockResolvedValue({
            title: 'AI Title',
            description: 'AI Description',
            keywords: 'kw1, kw2',
            location: 'Vienna',
            detected_city: 'Vienna',
        });

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        await user.click(screen.getByText('Alle generieren (leere)'));

        await vi.waitFor(() => {
            expect(mockGenerateMetadata).toHaveBeenCalledTimes(3);
        });

        // All batch calls share one stable session id (prompt-cache routing).
        const sessionIds = mockGenerateMetadata.mock.calls.map(call => call[4]);
        expect(sessionIds[0]).toEqual(expect.any(String));
        expect(sessionIds[1]).toBe(sessionIds[0]);
        expect(sessionIds[2]).toBe(sessionIds[0]);
    });

    it('Speichern saves metadata and shows success toast', async () => {
        const user = userEvent.setup();
        const { mockUpdateMetadata, showToast } = setupMocks();
        mockUpdateMetadata.mockResolvedValue(undefined);
        const onMetadataSaved = vi.fn().mockResolvedValue(undefined);

        renderWithProviders(
            <AIBatchEditModal
                isOpen={true}
                onClose={vi.fn()}
                onMetadataSaved={onMetadataSaved}
                photos={mockPhotos}
                galleryId="g1"
            />,
        );

        const saveButtons = screen.getAllByText('Speichern');
        await user.click(saveButtons[0]);

        // handleSave writes one row at a time and the test clicks the first
        // row's button, so exactly one call is correct. What the bare
        // toHaveBeenCalled() never checked is WHICH row and with what payload —
        // saving p2 or p3, or saving p1 with another row's fields, both passed.
        await vi.waitFor(() => {
            expect(mockUpdateMetadata).toHaveBeenCalledTimes(1);
        });
        // FS-20(b): the full row payload — dropping keywords/location/city/
        // state/country/iso_country from the save must fail, not pass on a
        // title/description subset.
        expect(mockUpdateMetadata).toHaveBeenCalledWith('p1', {
            title: '',
            description: '',
            keywords: '',
            location: '',
            city: '',
            state: '',
            country: '',
            iso_country: '',
        });

        expect(showToast).toHaveBeenCalledWith('success', 'Gespeichert!');
        expect(onMetadataSaved).toHaveBeenCalledTimes(1);
    });

    it('error toast shown when generateMetadata throws', async () => {
        const user = userEvent.setup();
        const { mockGenerateMetadata, showToast } = setupMocks();
        mockGenerateMetadata.mockRejectedValue(new Error('AI Error'));

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const generateButtons = screen.getAllByText('KI Generieren');
        await user.click(generateButtons[0]);

        await vi.waitFor(() => {
            expect(showToast).toHaveBeenCalledWith('error', expect.stringContaining('Fehler'));
        });
    });

    // The migration onto the shell's bounded layout. The context card and the
    // rows used to share one hand-rolled `h-90vh` box with an inner scroll list;
    // now the shell bounds the box and the head sits outside its scroll region.
    // This pins that wiring: dropping `bodyHead` would take the global-context
    // input into the scroll region with the rows, and the tests above — which
    // only read values and click buttons — would not notice.
    it('keeps the context head out of the scroll region and bounds the box at 90vh', () => {
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        expect(box).toHaveClass('max-h-90vh', 'flex', 'flex-col');

        const scroller = box.querySelector('.overflow-y-auto') as HTMLElement;
        expect(scroller).not.toBeNull();
        // The control that changes the batch stays outside the region the rows
        // scroll in; the rows themselves are inside it.
        expect(scroller).not.toContainElement(screen.getByPlaceholderText(/z\.B\. Sommerfest/i));
        expect(scroller).toContainElement(screen.getAllByPlaceholderText(/Spezifischer Bild-Kontext/i)[0]);
    });

    // #224: a dialog full of short fields must not use the viewport width.
    it('sizes the box to the content instead of 7xl', () => {
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const box = screen.getByRole('dialog').firstElementChild as HTMLElement;
        expect(box).toHaveClass('max-w-4xl');
        expect(box).not.toHaveClass('max-w-7xl');
    });

    it('gives context and description more width than title/keywords and Ort/Stadt', () => {
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const context = screen.getAllByPlaceholderText('Spezifischer Bild-Kontext')[0];
        const title = screen.getAllByPlaceholderText('Titel')[0];
        const description = screen.getAllByPlaceholderText('Beschreibung')[0];
        const city = screen.getAllByPlaceholderText('Stadt')[0];
        const grid = context.parentElement as HTMLElement;

        // One four-column rhythm keeps the row readable at md; the wide fields
        // span it while Ort/Stadt share only half of it.
        expect(grid).toHaveClass('md:grid-cols-4');
        expect(context).toHaveClass('md:col-span-4');
        expect(title.parentElement).toHaveClass('md:col-span-2');
        expect(description).toHaveClass('md:col-span-4');
        expect(city.parentElement).toHaveClass('md:col-span-2');
    });

    it('shows the disabled-save reason next to the save button when the title is too long', async () => {
        const user = userEvent.setup();
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        const saveButton = screen.getAllByRole('button', {name: 'Speichern'})[0];
        expect(saveButton).toBeEnabled();
        expect(screen.queryByText('Titel > 120 Zeichen')).not.toBeInTheDocument();

        const titleInput = screen.getAllByPlaceholderText('Titel')[0];
        await user.type(titleInput, 'x'.repeat(121));

        const reason = screen.getByText('Titel > 120 Zeichen');
        expect(reason).toBeVisible();
        expect(saveButton).toBeDisabled();
        // The reason sits in the button column, not only in the field counter.
        expect(reason.parentElement).toContainElement(saveButton);
        expect(screen.getAllByText('Titel > 120 Zeichen')).toHaveLength(1);
    });

    // FS-05: global context and every per-row field carry a programmatic label
    // naming its photo, so identical placeholders per row are distinguishable.
    it('labels the global context and all per-row fields (FS-05)', () => {
        setupMocks();

        renderWithProviders(<AIBatchEditModal isOpen={true} onClose={vi.fn()} photos={mockPhotos} galleryId="g1" />);

        expect(screen.getByLabelText('Globaler Kontext (Für alle Bilder)')).toBeInTheDocument();
        expect(screen.getByLabelText('Spezifischer Bild-Kontext für p1.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Titel für p1.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Titel für p2.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Keywords für p1.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Beschreibung für p3.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Ort/Gebäude für p1.jpg')).toBeInTheDocument();
        expect(screen.getByLabelText('Stadt für p2.jpg')).toBeInTheDocument();
        for (const file of ['p1.jpg', 'p2.jpg', 'p3.jpg']) {
            for (const prefix of ['Spezifischer Bild-Kontext für', 'Titel für', 'Keywords für', 'Beschreibung für', 'Ort/Gebäude für', 'Stadt für']) {
                expect(screen.getByLabelText(`${prefix} ${file}`)).toBeInTheDocument();
            }
        }
        expect(screen.getAllByLabelText(/Titel für /)).toHaveLength(3);
        expect(screen.getByLabelText('Globaler Kontext (Für alle Bilder)')).toHaveAttribute('id', 'ai-batch-global-context');
        expect(screen.getByLabelText('Titel für p1.jpg')).toHaveValue('');
        expect(screen.getByLabelText('Beschreibung für p1.jpg')).toHaveValue('');
    });

    // FS-11: closing with unsaved (generated/edited) rows asks first; cancelling
    // the discard confirmation keeps the rows and does not close.
    it('asks before discarding dirty rows and keeps them on cancel (FS-11)', async () => {
        const user = userEvent.setup();
        setupMocks();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);

        renderWithProviders(
            <ModalConfirmContext.Provider value={{ confirm }}>
                <AIBatchEditModal isOpen={true} onClose={onClose} photos={mockPhotos} galleryId="g1" />
            </ModalConfirmContext.Provider>,
        );

        const titleInput = screen.getByLabelText('Titel für p1.jpg');
        await user.type(titleInput, 'Neuer Titel');

        await user.click(screen.getByRole('button', { name: 'Schließen' }));

        await vi.waitFor(() => {
            expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
                title: 'Ungespeicherte Änderungen',
                confirmText: 'Verwerfen',
            }));
        });
        expect(onClose).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Titel für p1.jpg')).toHaveValue('Neuer Titel');
    });

    it('closes immediately without asking when no row is dirty (FS-11)', async () => {
        const user = userEvent.setup();
        setupMocks();
        const onClose = vi.fn();
        const confirm = vi.fn().mockResolvedValue(false);

        renderWithProviders(
            <ModalConfirmContext.Provider value={{ confirm }}>
                <AIBatchEditModal isOpen={true} onClose={onClose} photos={mockPhotos} galleryId="g1" />
            </ModalConfirmContext.Provider>,
        );

        await user.click(screen.getByRole('button', { name: 'Schließen' }));

        expect(onClose).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
    });

    // FS-11: "Alle speichern" saves exactly the dirty rows with the per-row
    // payload, and afterwards the dialog is clean again (no discard prompt).
    it('Alle speichern saves only dirty rows and clears the dirty state (FS-11)', async () => {
        const user = userEvent.setup();
        const { mockUpdateMetadata, showToast } = setupMocks();
        mockUpdateMetadata.mockResolvedValue(undefined);
        const onClose = vi.fn();
        const onMetadataSaved = vi.fn().mockResolvedValue(undefined);
        const confirm = vi.fn().mockResolvedValue(false);

        renderWithProviders(
            <ModalConfirmContext.Provider value={{ confirm }}>
                <AIBatchEditModal
                    isOpen={true}
                    onClose={onClose}
                    onMetadataSaved={onMetadataSaved}
                    photos={mockPhotos}
                    galleryId="g1"
                />
            </ModalConfirmContext.Provider>,
        );

        const saveAll = screen.getByRole('button', { name: /Alle speichern/ });
        expect(saveAll).toBeDisabled();

        await user.type(screen.getByLabelText('Titel für p1.jpg'), 'Titel eins');
        await user.type(screen.getByLabelText('Titel für p2.jpg'), 'Titel zwei');
        expect(saveAll).toBeEnabled();

        await user.click(saveAll);

        await vi.waitFor(() => {
            expect(mockUpdateMetadata).toHaveBeenCalledTimes(2);
        });
        expect(mockUpdateMetadata).toHaveBeenCalledWith('p1', expect.objectContaining({ title: 'Titel eins' }));
        expect(mockUpdateMetadata).toHaveBeenCalledWith('p2', expect.objectContaining({ title: 'Titel zwei' }));
        expect(mockUpdateMetadata).not.toHaveBeenCalledWith('p3', expect.anything());
        expect(showToast).toHaveBeenCalledWith('success', 'Alle Bilder gespeichert.');
        expect(onMetadataSaved).toHaveBeenCalledTimes(1);
        expect(saveAll).toBeDisabled();

        await user.click(screen.getByRole('button', { name: 'Schließen' }));
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(confirm).not.toHaveBeenCalled();
    });
});
