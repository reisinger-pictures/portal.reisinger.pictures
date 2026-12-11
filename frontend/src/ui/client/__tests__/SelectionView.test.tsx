import {act, fireEvent, screen, waitFor} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import type {ReactNode} from 'react';
import type {AuthMeUser} from '../../../api';
import type {useGallery} from '../../../logic/useGallery';
import {useAuth} from '../../../logic/useAuth';
import {useUI} from '../../components/UIContext';
import {renderWithProviders} from '../../../test-setup';
import {apiMutate} from '../../../api';
import SelectionView from '../SelectionView';

type PhotoSwipeInit = (lightbox: unknown) => void;

const photoSwipeState = vi.hoisted(() => ({
    onInit: null as PhotoSwipeInit | null,
}));

vi.mock('../../../logic/usePhotoSwipe', () => ({
    usePhotoSwipe: (options: {onInit?: PhotoSwipeInit}) => {
        photoSwipeState.onInit = options.onInit ?? null;
    },
}));

vi.mock('../../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../components/UIContext', () => ({
    useUI: vi.fn(),
}));

vi.mock('../../../api', () => ({
    apiMutate: vi.fn(),
}));

vi.mock('../../components/PageLayout', () => ({
    default: ({children}: {children: ReactNode}) => <main>{children}</main>,
}));

vi.mock('../../components/GalleryHeader', () => ({
    default: () => <header>Galleries</header>,
}));

vi.mock('../components/ResponsiveImage', () => ({
    default: ({alt}: {alt: string}) => <img src="/photo.jpg" alt={alt}/>,
}));

vi.mock('../components/GridPhotoActions', () => ({
    default: ({photo, ratePhoto}: {
        photo: {id: string};
        ratePhoto: (photoId: string, rating: number, comment: string) => Promise<boolean>;
    }) => (
        <button type="button" onClick={() => ratePhoto(photo.id, 5, 'Great!')}>
            Bewertung 5
        </button>
    ),
}));

vi.mock('../components/SelectionFilterBar', () => ({
    // Props-honoring stub (KK-12): the empty-filter state can only be reached
    // through the real filter state transition.
    default: ({setRatingFilter}: {setRatingFilter: (filter: string) => void}) => (
        <div>
            <button type="button" onClick={() => setRatingFilter('5')}>Stub-Filter 5 Sterne</button>
            <button type="button" onClick={() => setRatingFilter('all')}>Stub-Filter alle</button>
        </div>
    ),
}));

vi.mock('../components/NotificationsOptIn', () => ({
    default: () => null,
}));

const authenticatedUser: AuthMeUser = {
    id: 'user-1',
    guest_id: null,
    name: 'Test User',
    email: 'user@example.com',
    billing_name: null,
    billing_company: null,
    billing_street: null,
    billing_zip: null,
    billing_city: null,
    brand: null,
    is_cross_brand: false,
    is_super_admin: false,
    is_admin: false,
    is_photographer: false,
    is_org_admin: false,
    is_power_user: false,
    is_pending: false,
    can_edit_metadata: false,
    can_purchase_upgrades: false,
    roles: [],
    transient_galleries: [],
    transient_meta_galleries: [],
    photographer_gallery_groups: [],
};

const ratePhoto = vi.fn<(photoId: string, rating: number, comment?: string) => Promise<void>>().mockResolvedValue(undefined);
const showToast = vi.fn();
const confirm = vi.fn<(options: unknown) => Promise<boolean>>();

const galleryData: ReturnType<typeof useGallery> = {
    gallery: {
        id: 'gallery-1',
        name: 'Selection Gallery',
        slug: 'selection-gallery',
        full_path: 'selection-gallery',
        type: 'selection',
        is_live: false,
        is_public: true,
    },
    canManage: false,
    photos: [{
        id: 'photo-1',
        gallery_id: 'gallery-1',
        filename: 'photo.jpg',
        lr_uuid: 'uuid-1',
        width: 800,
        height: 600,
        url: '/photo.jpg',
        thumb_url: '/photo-thumb.jpg',
        title: 'Photo',
        rating: 0,
        comment: '',
    }],
    downloadsCount: 0,
    notified_count: 0,
    totalPhotos: 1,
    isLoading: false,
    isError: undefined,
    ratePhoto,
    size: 1,
    setSize: vi.fn(),
    isReachingEnd: true,
    wantsNotifications: false,
    breadcrumbs: [],
    toggleOptIn: vi.fn(),
    mutate: vi.fn(),
};

interface FakeLightbox {
    on: (eventName: string, listener: () => void) => void;
    pswp: {
        isOpen: boolean;
        currSlide: {data: {element: HTMLElement}};
        next: () => void;
    };
}

function createLightbox(element: HTMLElement) {
    const listeners = new Map<string, Set<() => void>>();
    const lightbox: FakeLightbox = {
        on: (eventName, listener) => {
            const eventListeners = listeners.get(eventName) ?? new Set<() => void>();
            eventListeners.add(listener);
            listeners.set(eventName, eventListeners);
        },
        pswp: {
            isOpen: true,
            currSlide: {data: {element}},
            next: vi.fn(),
        },
    };

    return {
        lightbox,
        emit: (eventName: string) => {
            listeners.get(eventName)?.forEach((listener) => listener());
        },
    };
}

function initializeKeyboardHandlers() {
    expect(photoSwipeState.onInit).not.toBeNull();
    const element = screen.getByRole('link', {name: 'Photo'});
    const {lightbox, emit} = createLightbox(element);

    act(() => photoSwipeState.onInit?.(lightbox));
    act(() => emit('beforeOpen'));

    return {lightbox, emit};
}

describe('SelectionView rating regressions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        ratePhoto.mockResolvedValue(undefined);
        photoSwipeState.onInit = null;
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: false,
            isError: undefined,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        vi.mocked(useUI).mockReturnValue({
            showToast,
            confirm,
            hasUnsavedChanges: false,
            setUnsavedChanges: vi.fn(),
        });
    });

    it('does not issue a rating request when a guest presses a number key', () => {
        renderWithProviders(<SelectionView galleryData={galleryData}/>);
        const {emit} = initializeKeyboardHandlers();

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', {key: '5', bubbles: true}));
        });

        expect(ratePhoto).not.toHaveBeenCalled();
        expect(screen.queryByRole('button', {name: 'Bewertung 5'})).not.toBeInTheDocument();
        act(() => emit('close'));
    });

    it('keeps the keyboard rating flow for an authenticated client', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: authenticatedUser,
            isLoading: false,
            isError: undefined,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        renderWithProviders(<SelectionView galleryData={galleryData}/>);
        const {lightbox, emit} = initializeKeyboardHandlers();

        act(() => {
            document.dispatchEvent(new KeyboardEvent('keydown', {key: '5', bubbles: true}));
        });

        expect(ratePhoto).toHaveBeenCalledWith('photo-1', 5, '');
        expect(lightbox.pswp.next).toHaveBeenCalledOnce();
        act(() => emit('close'));
    });

    it('surfaces a non-401 rating error in the global toast', async () => {
        vi.mocked(useAuth).mockReturnValue({
            user: authenticatedUser,
            isLoading: false,
            isError: undefined,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        ratePhoto.mockRejectedValueOnce(new Error('Rating service unavailable'));

        renderWithProviders(<SelectionView galleryData={galleryData}/>);

        screen.getByRole('button', {name: 'Bewertung 5'}).click();

        await waitFor(() => {
            expect(showToast).toHaveBeenCalledWith('error', 'Rating service unavailable');
        });
    });

    // KK-12: progress counter, empty-filter state with reset, and the
    // finished state that stays disabled after a successful submit.
    it('shows rating progress, an empty-filter reset and the finished state', async () => {
        vi.mocked(useAuth).mockReturnValue({
            user: authenticatedUser,
            isLoading: false,
            isError: undefined,
            login: vi.fn(),
            register: vi.fn(),
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        confirm.mockResolvedValue(true);
        vi.mocked(apiMutate).mockResolvedValue({} as never);

        const first = renderWithProviders(<SelectionView galleryData={{
            ...galleryData,
            totalPhotos: 3,
            photos: [
                {...galleryData.photos[0], id: 'a', rating: 5},
                {...galleryData.photos[0], id: 'b', rating: 3},
                {...galleryData.photos[0], id: 'c', rating: 0},
            ],
        }}/>);

        // Progress over the loaded photos (5★ and 3★ count, 0★ does not).
        expect(screen.getByTestId('selection-progress')).toHaveTextContent('2 von 3 bewertet');

        // Finish: confirm → POST → button stays done and disabled.
        screen.getByRole('button', {name: /Auswahl abschließen/}).click();
        await waitFor(() => {
            expect(apiMutate).toHaveBeenCalledWith('/api/galleries/gallery-1/finish-rating', 'POST');
        });
        await waitFor(() => {
            expect(screen.getByRole('button', {name: /Auswahl wurde übermittelt/})).toBeDisabled();
        });
        first.rerender(<SelectionView galleryData={{
            ...galleryData,
            gallery: {
                ...galleryData.gallery!,
                id: 'gallery-2',
                slug: 'selection-gallery-2',
                full_path: 'selection-gallery-2',
                name: 'Another Selection Gallery',
            },
        }}/>);
        expect(screen.getByRole('button', {name: 'Auswahl abschließen'})).toBeEnabled();
        first.unmount();

        // Empty filter result is a state with a way back, not a blank page:
        // no photo carries 5 stars here, so the 5-star filter matches none.
        renderWithProviders(<SelectionView galleryData={{
            ...galleryData,
            totalPhotos: 2,
            photos: [
                {...galleryData.photos[0], id: 'x', rating: 3},
                {...galleryData.photos[0], id: 'y', rating: 0},
            ],
        }}/>);
        fireEvent.click(screen.getByRole('button', {name: 'Stub-Filter 5 Sterne'}));
        expect(screen.getByText('Keine Bilder für diesen Filter.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', {name: 'Alle anzeigen'}));
        expect(screen.queryByText('Keine Bilder für diesen Filter.')).not.toBeInTheDocument();
    });
});
