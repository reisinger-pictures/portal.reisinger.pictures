import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { useState } from 'react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import ManagementGalleryView from '../management/ManagementGalleryView';

vi.mock('../../logic/useGallery', () => ({
    useGallery: vi.fn(),
}));

vi.mock('../../logic/useGalleries', () => ({
    useProtectedGalleries: vi.fn(() => ({
        tree: { groups: [], root_galleries: [] },
        updateGallery: vi.fn(),
        deleteGallery: vi.fn(),
    })),
    flattenGroups: vi.fn(() => []),
}));

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(() => ({ brand: 'rp', features: { coupons: true, orgs: true }, config: null, logoSrc: '', portalName: 'Test', impressumUrl: '', theme: { light: 'rp-light', dark: 'rp-dark' }, primaryColor: '#1E5631', secondaryColor: '#A4B494' })),
}));

vi.mock('../../logic/usePhotoSwipe', () => ({
    usePhotoSwipe: vi.fn(),
}));

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => vi.fn(),
        useParams: () => ({ '*': 'test-gallery' }),
        useSearchParams: () => [new URLSearchParams(), vi.fn()],
    };
});

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

vi.mock('../components/ErrorMessage', () => ({
    default: ({ message }: { message: string }) => (
        <div data-testid="error-message">{message}</div>
    ),
}));

vi.mock('../components/GalleryHeader', () => ({
    default: () => <div data-testid="gallery-header" />,
}));

vi.mock('../management/components/GalleryAccessModal', () => ({
    default: () => <div data-testid="gallery-access-modal" />,
}));

const { showToastMock } = vi.hoisted(() => ({ showToastMock: vi.fn() }));

vi.mock('../components/UIContext', () => ({
    useUI: () => ({ showToast: showToastMock, confirm: vi.fn(), hasUnsavedChanges: false, setUnsavedChanges: vi.fn() }),
}));

vi.mock('../management/components/EmailComposerModal', () => ({
    default: function MockEmailComposerModal({ isOpen, initialSubject, initialBody, onSent, onClose }: {
        isOpen: boolean; initialSubject?: string; initialBody?: string; onSent?: () => void; onClose: () => void;
    }) {
        const [subject, setSubject] = useState(initialSubject ?? 'Neuigkeiten in deiner Galerie: {gallery_name}');
        const [body] = useState(initialBody ?? '<p>Hallo {user_name},</p>');
        if (!isOpen) return null;
        return (
            <div data-testid="email-composer-modal">
                <input aria-label="Betreff" value={subject} onChange={event => setSubject(event.target.value)} />
                <span data-testid="mail-subject">{subject}</span>
                <span data-testid="mail-body">{body}</span>
                <button type="button" onClick={onSent}>Senden</button>
                <button type="button" onClick={onClose}>Schließen</button>
            </div>
        );
    },
}));

vi.mock('../management/components/InviteModal', () => ({
    default: ({ initialName, initialCanEditMeta, onInviteCreated, onClose }: {
        initialName?: string; initialCanEditMeta?: boolean; onInviteCreated?: () => void; onClose: () => void;
    }) => (
        <div data-testid="invite-modal">
            <span data-testid="invite-name">{initialName ?? ''}</span>
            <span data-testid="invite-meta">{String(initialCanEditMeta ?? false)}</span>
            <button type="button" onClick={onInviteCreated}>Link erzeugen</button>
            <button type="button" onClick={onClose}>Schließen</button>
        </div>
    ),
}));

const { prefill } = vi.hoisted(() => {
    const empty = () => ({
        draft: null as unknown,
        payload: {} as Record<string, unknown>,
        error: null as Error | null,
        isLoading: false,
        completeDraft: vi.fn(),
        clearParam: vi.fn(),
    });
    return { prefill: { mail: empty(), invite: empty() } };
});

vi.mock('../../logic/useActionDraftPrefill', () => ({
    useActionDraftPrefill: (param: 'mailDraft' | 'inviteDraft') =>
        param === 'mailDraft' ? prefill.mail : prefill.invite,
}));

vi.mock('../management/components/UploadDropzone', () => ({
    default: () => <div data-testid="upload-dropzone" />,
}));

vi.mock('../management/components/RatingStatusModal', () => ({
    default: () => <div data-testid="rating-status-modal" />,
}));

vi.mock('../management/components/GalleryMetadataDefaultsModal', () => ({
    default: () => <div data-testid="metadata-defaults-modal" />,
}));

vi.mock('../components/GalleryModals', () => ({
    default: () => <div data-testid="gallery-modals" />,
}));

vi.mock('../management/components/ManagementGalleryActions', () => ({
    default: ({ onOpenMail, onOpenInvite }: { onOpenMail: () => void; onOpenInvite: () => void }) => (
        <div data-testid="management-gallery-actions">
            <button type="button" onClick={onOpenMail}>Mail öffnen</button>
            <button type="button" onClick={onOpenInvite}>Einladung öffnen</button>
        </div>
    ),
}));

vi.mock('../management/components/PhotographerTeamModal', () => ({
    default: () => <div data-testid="photographer-team-modal" />,
}));

vi.mock('../management/components/AIBatchEditModal', () => ({
    default: () => <div data-testid="ai-batch-edit-modal" />,
}));

vi.mock('../management/components/GalleryCouponsTab', () => ({
    default: () => <div data-testid="gallery-coupons-tab" />,
}));

import { useGallery } from '../../logic/useGallery';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';

const mockGallery = {
    id: 'g1',
    name: 'Test Gallery',
    slug: 'test-gallery',
    full_path: 'test-gallery',
    type: 'delivery' as const,
    is_live: false,
    is_public: true,
};

const baseGalleryData = {
    gallery: mockGallery,
    photos: [],
    isLoading: false,
    totalPhotos: 0,
    size: 1,
    setSize: vi.fn(),
    isReachingEnd: true,
    wantsNotifications: false,
    toggleOptIn: vi.fn(),
    canManage: true,
    breadcrumbs: [],
    downloadsCount: 0,
    notified_count: 0,
    ratePhoto: vi.fn(),
    mutate: vi.fn(),
    isError: undefined,
};

function renderView() {
    return renderWithProviders(
        <MemoryRouter initialEntries={['/admin/galleries/test-gallery']}>
            <ManagementGalleryView />
        </MemoryRouter>,
    );
}

describe('ManagementGalleryView', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        showToastMock.mockClear();
        prefill.mail = {
            draft: null, payload: {}, error: null, isLoading: false,
            completeDraft: vi.fn(), clearParam: vi.fn(),
        };
        prefill.invite = {
            draft: null, payload: {}, error: null, isLoading: false,
            completeDraft: vi.fn(), clearParam: vi.fn(),
        };

        vi.mocked(useAuth).mockReturnValue({
            user: {
                id: 'u1',
                guest_id: null,
                name: 'Test',
                email: 'test@test.com',
                billing_name: null,
                billing_company: null,
                billing_street: null,
                billing_zip: null,
                billing_city: null,
                brand: null,
                is_cross_brand: false,
                is_super_admin: false,
                is_admin: true,
                is_photographer: true,
                is_org_admin: false,
                is_power_user: false,
                is_pending: false,
                can_edit_metadata: true,
                can_purchase_upgrades: false,
                roles: [],
                ai_is_unconfigured: false,
                transient_galleries: [],
                transient_meta_galleries: [],
                photographer_gallery_groups: [],
            },
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        vi.mocked(usePermissions).mockReturnValue({
            isStaff: true,
            isAdmin: true,
            isSuperAdmin: false,
            isPhotographer: true,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: true,
            isPowerUser: false,
            canAccessB2BFeatures: false,
            canAccessProjectsBoard: false,
            canAccessProductionBoard: false,
            showCRM: false,
            showInvoicing: false,
            showPayouts: false,
        });

        vi.mocked(useGallery).mockReturnValue(baseGalleryData);
    });

    it('shows loading spinner while gallery data is loading', () => {
        vi.mocked(useGallery).mockReturnValue({
            ...baseGalleryData,
            isLoading: true,
            photos: [],
            gallery: undefined,
        });

        renderView();
        const spinner = document.querySelector('.loading.loading-spinner');
        expect(spinner).toBeInTheDocument();
    });

    it('shows error message when gallery is not found', () => {
        vi.mocked(useGallery).mockReturnValue({
            ...baseGalleryData,
            isError: new Error('Not found'),
            gallery: undefined,
            photos: [],
        });

        renderView();
        expect(screen.getByTestId('error-message')).toBeInTheDocument();
        expect(screen.getByTestId('error-message')).toHaveTextContent('Galerie nicht gefunden.');
        expect(screen.getByText('Galerie nicht gefunden.')).toBeInTheDocument();
        expect(screen.queryByTestId('gallery-header')).not.toBeInTheDocument();
    });

    it('renders gallery with photos', () => {
        vi.mocked(useGallery).mockReturnValue({
            ...baseGalleryData,
            photos: [
                { id: 'p1', gallery_id: 'g1', filename: 'photo1.jpg', lr_uuid: 'uuid-1', url: '/p1.jpg', thumb_url: '/p1-thumb.jpg', title: 'Photo 1', width: 800, height: 600, rating: 0, comment: '' },
            ],
            totalPhotos: 1,
        });

        renderView();
        expect(screen.getByTestId('page-layout')).toBeInTheDocument();
        expect(screen.getByTestId('gallery-header')).toBeInTheDocument();
        expect(screen.getByTestId('management-gallery-actions')).toBeInTheDocument();
        expect(screen.getByTestId('upload-dropzone')).toBeInTheDocument();
    });

    it('shows empty state when no photos exist', () => {
        renderView();
        expect(screen.getByText('Noch keine Bilder vorhanden')).toBeInTheDocument();
        expect(screen.queryByText('Photo 1')).not.toBeInTheDocument();
    });

    it('shows Mehr laden button when not reaching end', () => {
        vi.mocked(useGallery).mockReturnValue({
            ...baseGalleryData,
            isReachingEnd: false,
            photos: [
                { id: 'p1', gallery_id: 'g1', filename: 'photo1.jpg', lr_uuid: 'uuid-1', url: '/p1.jpg', thumb_url: '/p1-thumb.jpg', title: 'Photo 1', width: 800, height: 600, rating: 0, comment: '' },
            ],
            totalPhotos: 10,
        });

        renderView();
        expect(screen.getByText('Mehr laden')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Mehr laden' })).toBeEnabled();
    });

    it('prefills the composer from a matching gallery mail draft and completes it after sending', () => {
        prefill.mail = {
            draft: { id: 'draft-1', action: 'gallery_mail' },
            payload: { gallery_slug: 'test-gallery', subject: 'Hallo Kunde', body: '<p>Entwurf</p>' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();

        expect(screen.getByTestId('mail-subject')).toHaveTextContent('Hallo Kunde');
        expect(screen.getByTestId('mail-body')).toHaveTextContent('<p>Entwurf</p>');
        fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
        expect(prefill.mail.completeDraft).toHaveBeenCalledOnce();
    });

    it('prefills the invite modal from a matching gallery invite draft', () => {
        prefill.invite = {
            draft: { id: 'draft-2', action: 'invite' },
            payload: { gallery_slug: 'test-gallery', name: 'Oma Erna', can_edit_metadata: true },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();

        expect(screen.getByTestId('invite-name')).toHaveTextContent('Oma Erna');
        expect(screen.getByTestId('invite-meta')).toHaveTextContent('true');
        fireEvent.click(screen.getByRole('button', { name: 'Link erzeugen' }));
        expect(prefill.invite.completeDraft).toHaveBeenCalledOnce();
    });

    it('shows an alert and opens nothing for a draft of the wrong action or gallery', () => {
        prefill.mail = {
            draft: { id: 'draft-3', action: 'invite' },
            payload: { gallery_slug: 'andere-galerie', subject: 'Falsch' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();

        expect(screen.getByRole('alert')).toHaveTextContent('anderen Aktion oder Galerie');
        expect(screen.queryByTestId('email-composer-modal')).not.toBeInTheDocument();
        expect(prefill.mail.completeDraft).not.toHaveBeenCalled();
    });

    it('keeps manual composer defaults with a foreign mail draft in the URL', () => {
        prefill.mail = {
            draft: { id: 'draft-foreign', action: 'invite' },
            payload: { gallery_slug: 'test-gallery', subject: 'Fremder Entwurf', body: '<p>Fremd</p>' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Mail öffnen' }));

        expect(screen.getByTestId('mail-subject')).toHaveTextContent('Neuigkeiten in deiner Galerie: {gallery_name}');
        expect(screen.getByTestId('mail-body')).toHaveTextContent('Hallo {user_name}');
        fireEvent.click(screen.getByRole('button', { name: 'Senden' }));
        expect(prefill.mail.completeDraft).not.toHaveBeenCalled();
    });

    it('keeps manual invite defaults with a foreign invite draft in the URL', () => {
        prefill.invite = {
            draft: { id: 'draft-foreign', action: 'invite' },
            payload: { org_id: 'org-2', name: 'Fremde Org', can_edit_metadata: true },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Einladung öffnen' }));

        expect(screen.getByTestId('invite-name')).toBeEmptyDOMElement();
        expect(screen.getByTestId('invite-meta')).toHaveTextContent('false');
        fireEvent.click(screen.getByRole('button', { name: 'Link erzeugen' }));
        expect(prefill.invite.completeDraft).not.toHaveBeenCalled();
    });

    it('reports an unexecuted draft when the prefilled mail composer is closed', () => {
        prefill.mail = {
            draft: { id: 'draft-1', action: 'gallery_mail' },
            payload: { gallery_slug: 'test-gallery', subject: 'Hallo Kunde', body: '<p>Entwurf</p>' },
            error: null,
            isLoading: false,
            completeDraft: vi.fn(),
            clearParam: vi.fn(),
        };

        renderView();
        expect(screen.getByTestId('mail-subject')).toHaveTextContent('Hallo Kunde');
        fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));

        expect(showToastMock).toHaveBeenCalledWith('info', 'Der Entwurf wurde nicht ausgeführt.');
        expect(prefill.mail.clearParam).toHaveBeenCalledOnce();
        expect(prefill.mail.completeDraft).not.toHaveBeenCalled();
    });

    it('starts a new manual composer from defaults after closing a previous one', () => {
        renderView();
        fireEvent.click(screen.getByRole('button', { name: 'Mail öffnen' }));
        fireEvent.change(screen.getByLabelText('Betreff'), { target: { value: 'Alter Galerie-Betreff' } });
        fireEvent.click(screen.getByRole('button', { name: 'Schließen' }));
        expect(screen.queryByTestId('email-composer-modal')).not.toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: 'Mail öffnen' }));
        expect(screen.getByLabelText('Betreff')).toHaveValue('Neuigkeiten in deiner Galerie: {gallery_name}');
    });
});
