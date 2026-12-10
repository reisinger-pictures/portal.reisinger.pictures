import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));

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
    useUI: () => ({ showToast: vi.fn(), confirm: vi.fn(async () => true) }),
}));
vi.mock('../logic/useAI', () => ({
    useAI: () => ({ isAvailable: false, generateMetadata: vi.fn() }),
}));
vi.mock('../logic/useLicensingMode', () => ({
    useLicensingModeStatus: () => ({ isLoading: false, mode: 'single_licensing' }),
}));

// Everything below the action row is irrelevant to the grid contract: render
// the slots as pass-through nodes so the button under test reaches the DOM.
vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/IptcMetadataEditor', () => ({
    default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));
vi.mock('../components/ResponsiveImage', () => ({ default: () => <img alt="" /> }));
vi.mock('../components/PhotoHistoryModal', () => ({ default: () => null }));
vi.mock('../components/ErrorMessage', () => ({ default: () => null }));
vi.mock('../client/components/LicenseSelectorCard', () => ({ default: () => null }));
vi.mock('../client/components/VolumeLicensingCard', () => ({ default: () => null }));

import useSWR from 'swr';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';
import { usePhoto } from '../../logic/usePhoto';
import PhotoDetailView from '../PhotoDetailView';

function setPhotoContext(breadcrumbs: unknown[]) {
    vi.mocked(useSWR).mockReturnValue({
        data: {
            photo: {
                id: 'p1',
                gallery_id: 'g1',
                url: '/photos/p1.jpg',
                title: 'Foto',
                gallery: { type: 'portfolio', allow_client_metadata_edit: false },
            },
            breadcrumbs,
            downloads_count: 0,
        },
        error: undefined,
        isLoading: false,
        mutate: vi.fn(),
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
            updateMetadata: vi.fn(),
            deletePhoto: vi.fn(),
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
    });
});
