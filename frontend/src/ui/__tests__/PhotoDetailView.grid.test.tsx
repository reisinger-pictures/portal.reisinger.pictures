import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
const photoMocks = vi.hoisted(() => ({
    updateMetadata: vi.fn(async () => ({})),
    deletePhoto: vi.fn(async () => ({})),
    showToast: vi.fn(),
    mutate: vi.fn(async () => undefined),
}));

vi.mock('react-router-dom', () => ({
    useParams: () => ({ id: 'p1' }),
    useNavigate: () => routerMocks.navigate,
    // FS-02: breadcrumbs are real links now; render the href so tests can
    // assert the target instead of a click handler.
    Link: ({ to, children, ...props }: { to: string; children: React.ReactNode }) => (
        <a href={to} {...props}>{children}</a>
    ),
}));

vi.mock('swr', () => ({ default: vi.fn() }));
vi.mock('../../api', () => ({ fetcher: vi.fn() }));
vi.mock('../../logic/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('../../logic/usePermissions', () => ({ usePermissions: vi.fn() }));
vi.mock('../../logic/usePhoto', () => ({ usePhoto: vi.fn() }));

vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast: photoMocks.showToast, confirm: vi.fn(async () => true) }),
}));
vi.mock('../logic/useAI', () => ({
    useAI: () => ({ isAvailable: false, generateMetadata: vi.fn() }),
}));
vi.mock('../logic/useLicensingMode', () => ({
    useLicensingModeStatus: () => ({ isLoading: false, mode: 'single_licensing' }),
}));

// FS-18: the layout/editor shells stay pass-through (they are not this
// view's contract), but the image and error mocks now render the props the
// view passes — alt text, src/srcSet and the loading strategy were invisible
// to the old null mocks, so a dropped alt or a lazy LCP image stayed green.
vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/IptcMetadataEditor', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/ResponsiveImage', () => ({
    default: ({ src, srcSet, alt, loading }: { src?: string; srcSet?: string; alt?: string; loading?: 'lazy' | 'eager' }) => (
        <img src={src} srcSet={srcSet} alt={alt} loading={loading} data-testid="photo-main-image" />
    ),
}));
vi.mock('../components/PhotoHistoryModal', () => ({ default: () => null }));
vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => <div role="alert">{message}</div>,
}));
vi.mock('../client/components/LicenseSelectorCard', () => ({
    default: () => <div data-testid="license-selector-marker" />,
}));
vi.mock('../client/components/VolumeLicensingCard', () => ({ default: () => null }));

import useSWR from 'swr';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';
import { usePhoto } from '../../logic/usePhoto';
import PhotoDetailView from '../PhotoDetailView';

function setPhotoContext(
    breadcrumbs: unknown[],
    overrides: {
        photo?: Record<string, unknown>;
        downloads_count?: number;
        previous_photo_id?: string | null;
        next_photo_id?: string | null;
    } = {},
) {
    vi.mocked(useSWR).mockReturnValue({
        data: {
            photo: {
                id: 'p1',
                gallery_id: 'g1',
                url: '/photos/p1.jpg',
                title: 'Foto',
                gallery: { type: 'portfolio', allow_client_metadata_edit: false },
                ...overrides.photo,
            },
            breadcrumbs,
            downloads_count: overrides.downloads_count ?? 0,
            previous_photo_id: overrides.previous_photo_id ?? null,
            next_photo_id: overrides.next_photo_id ?? null,
        },
        error: undefined,
        isLoading: false,
        mutate: photoMocks.mutate,
    } as never);
}

describe('PhotoDetailView action grid', () => {
    beforeEach(() => {
        routerMocks.navigate.mockClear();
        // Deep-link entry: no in-app history unless a test sets idx > 0.
        window.history.pushState({ idx: 0 }, '');
        setPhotoContext([]);
        vi.mocked(useAuth).mockReturnValue({
            user: { my_galleries: [], photographer_galleries: [], transient_meta_galleries: [] },
        } as never);
        vi.mocked(usePermissions).mockReturnValue({
            isSuperAdmin: true,
            isAdmin: false,
            isPhotographer: false,
            canEditMetadata: false,
        } as never);
        vi.mocked(usePhoto).mockReturnValue({
            updateMetadata: photoMocks.updateMetadata,
            deletePhoto: photoMocks.deletePhoto,
        } as never);
    });

    it('lets form-actions size the delete button instead of conflicting width utilities (#307)', () => {
        renderWithProviders(<PhotoDetailView />);

        const button = screen.getByRole('button', { name: 'Bild löschen' });
        expect(button.parentElement).toHaveClass('form-actions');
        // `sm:w-auto` overrode `form-actions > * { width: 100% }` from 40rem on;
        // the grid contract supplies the width, so neither utility belongs here.
        expect(button).not.toHaveClass('w-full');
        expect(button).not.toHaveClass('sm:w-auto');
    });

    // FS-02: breadcrumbs/back must be keyboard- and SR-reachable real targets.
    it('renders breadcrumbs as links with hrefs and names the back target (deep-link fallback to the gallery)', async () => {
        const user = userEvent.setup();
        setPhotoContext([{ type: 'gallery', name: 'Sommerfest', full_path: 'brand/sommerfest' }]);

        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByRole('link', { name: 'Dashboard' })).toHaveAttribute('href', '/');
        expect(screen.getByRole('link', { name: 'Sommerfest' })).toHaveAttribute('href', '/brand/sommerfest');

        const back = screen.getByRole('button', { name: 'Zurück zu Sommerfest' });
        await user.click(back);
        expect(routerMocks.navigate).toHaveBeenCalledWith('/brand/sommerfest');
    });

    it('falls back to the dashboard when there is no history and no gallery breadcrumb', async () => {
        const user = userEvent.setup();

        renderWithProviders(<PhotoDetailView />);

        await user.click(screen.getByRole('button', { name: 'Zurück zum Dashboard' }));
        expect(routerMocks.navigate).toHaveBeenCalledWith('/');
    });

    it('goes back in history when an in-app previous entry exists', async () => {
        const user = userEvent.setup();
        window.history.pushState({ idx: 2 }, '');

        renderWithProviders(<PhotoDetailView />);

        await user.click(screen.getByRole('button', { name: 'Zurück zur vorherigen Seite' }));
        expect(routerMocks.navigate).toHaveBeenCalledWith(-1);
    });

    // FS-05: the AI context field carries a real (sr-only) label, not only a placeholder.
    it('labels the AI context field', () => {
        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByLabelText('Zusätzlicher Kontext für KI')).toBeInTheDocument();
        expect(screen.getByLabelText('Zusätzlicher Kontext für KI')).toHaveAttribute('id', 'photo-ai-context');
    });

    // FS-18/FS-07: the main image keeps its alt text and loads eagerly with
    // the responsive srcset — a regression to the lazy thumbnail default
    // would leave the LCP image deferred and must fail here.
    it('renders the main image with alt, srcSet and eager loading', () => {
        setPhotoContext([], { photo: { srcset: '/photos/p1-800.jpg 800w' } });
        renderWithProviders(<PhotoDetailView />);

        const img = screen.getByTestId('photo-main-image');
        expect(img).toHaveAttribute('alt', 'Foto');
        expect(img).toHaveAttribute('src', '/photos/p1.jpg');
        expect(img).toHaveAttribute('srcset', '/photos/p1-800.jpg 800w');
        expect(img).toHaveAttribute('loading', 'eager');
    });

    // FS-18: save and delete are wired to the photo hooks, not just rendered.
    it('saves metadata through the hook and confirms with a toast', async () => {
        const user = userEvent.setup();
        renderWithProviders(<PhotoDetailView />);

        await user.click(screen.getByRole('button', { name: 'Speichern' }));

        await waitFor(() => expect(photoMocks.updateMetadata).toHaveBeenCalledWith(
            'p1',
            expect.objectContaining({ title: 'Foto' }),
        ));
        await waitFor(() => expect(photoMocks.showToast).toHaveBeenCalledWith('success', 'Metadaten gespeichert'));
    });

    it('deletes through the hook after confirmation and navigates back', async () => {
        const user = userEvent.setup();
        setPhotoContext([{ type: 'gallery', name: 'Sommerfest', full_path: 'brand/sommerfest' }]);
        renderWithProviders(<PhotoDetailView />);

        await user.click(screen.getByRole('button', { name: 'Bild löschen' }));

        await waitFor(() => expect(photoMocks.deletePhoto).toHaveBeenCalledWith('p1'));
        await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalledWith('/brand/sommerfest'));
    });

    // FS-09/FS-18: loading announces itself; the error state names the next
    // step (retry / back) instead of a bare message.
    it('announces the loading state and offers retry + back on error', async () => {
        const user = userEvent.setup();
        vi.mocked(useSWR).mockReturnValue({
            data: undefined, error: new Error('nope'), isLoading: false, mutate: photoMocks.mutate,
        } as never);
        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByText(/Foto konnte nicht geladen werden/)).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Erneut versuchen' }));
        expect(photoMocks.mutate).toHaveBeenCalled();
        await user.click(screen.getByRole('button', { name: 'Zurück zum Dashboard' }));
        expect(routerMocks.navigate).toHaveBeenCalledWith('/');
    });

    it('shows a status text while loading', () => {
        vi.mocked(useSWR).mockReturnValue({
            data: undefined, error: undefined, isLoading: true, mutate: photoMocks.mutate,
        } as never);
        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByRole('status')).toHaveTextContent('Wird geladen');
    });

    // FS-15: downloads count and an existing rating are visible on the
    // detail page instead of existing only in the selection grid.
    it('shows the downloads count and the existing rating with its comment', () => {
        setPhotoContext([], {
            downloads_count: 7,
            photo: {
                rating: 4,
                comment: 'Tolles Bild',
                gallery: { type: 'selection', allow_client_metadata_edit: false },
            },
        });
        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByText('7 Downloads')).toBeInTheDocument();
        expect(screen.getByText('4 von 5 Sternen')).toBeInTheDocument();
        expect(screen.getByText('Tolles Bild')).toBeInTheDocument();
        expect(screen.getByText(/Bewertung kannst du in der Auswahl-Galerie ändern/)).toBeInTheDocument();
    });

    // FS-18: the delivery-gallery license branch renders for delivery photos.
    it('renders the license selector for delivery galleries', () => {
        setPhotoContext([], {
            photo: { gallery: { type: 'delivery', allow_client_metadata_edit: false } },
        });
        renderWithProviders(<PhotoDetailView />);

        expect(screen.getByTestId('license-selector-marker')).toBeInTheDocument();
        expect(screen.queryByText(/Auswahl-Galerie/)).not.toBeInTheDocument();
    });

    // FS-03: prev/next buttons and arrow keys step within the gallery;
    // arrow keys typed into a field never navigate away.
    it('steps to neighbouring photos via buttons and arrow keys, but not from inputs', async () => {
        const user = userEvent.setup();
        setPhotoContext([], { previous_photo_id: 'p0', next_photo_id: 'p2' });
        renderWithProviders(<PhotoDetailView />);

        await user.click(screen.getByRole('button', { name: 'Nächstes Bild' }));
        expect(routerMocks.navigate).toHaveBeenCalledWith('/photos/p2');

        routerMocks.navigate.mockClear();
        fireEvent.keyDown(document, { key: 'ArrowLeft' });
        expect(routerMocks.navigate).toHaveBeenCalledWith('/photos/p0');

        routerMocks.navigate.mockClear();
        fireEvent.keyDown(screen.getByLabelText('Zusätzlicher Kontext für KI'), { key: 'ArrowRight' });
        expect(routerMocks.navigate).not.toHaveBeenCalled();
    });
});
