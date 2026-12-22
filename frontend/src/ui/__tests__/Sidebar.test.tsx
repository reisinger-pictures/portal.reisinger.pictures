import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import Sidebar from '../components/Sidebar';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';
import { useCart } from '../../logic/CartContext';
import { useBrand } from '../../logic/useBrand';

// --------------------------------------------------------------------------
// Mocks
// --------------------------------------------------------------------------

// Keep real router components (Link, MemoryRouter), mock only useNavigate
vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => vi.fn(),
    };
});

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(() => ({
        brand: 'rp',
        features: { coupons: true, orgs: true },
        config: null,
        logoSrc: '/brands/rp/android-chrome-192x192.png',
        svgUrl: '/brands/rp/safari-pinned-tab.svg',
        portalName: 'Reisinger Foto Portal',
        impressumUrl: 'https://reisinger.pictures/impressum/',
        theme: { light: 'rp-light', dark: 'rp-dark' },
        primaryColor: '#1E5631',
        secondaryColor: '#A4B494',
    })),
}));

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../../logic/CartContext', () => ({
    useCart: vi.fn(),
}));

vi.mock('../components/SidebarLoginForm', () => ({
    default: () => <div data-testid="sidebar-login-form" />,
}));

// --------------------------------------------------------------------------
// Helpers
// --------------------------------------------------------------------------

const mockUser = {
    id: 'u1',
    guest_id: null,
    name: 'Test User',
    email: 'test@example.com',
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

const defaultPermissions = {
    canEditMetadata: false,
    isPowerUser: false,
    canAccessB2BFeatures: false,
    canAccessProjectsBoard: false,
    canAccessProductionBoard: false,
    showCRM: false,
    showInvoicing: false,
    showPayouts: false,
};

function renderSidebar(props: Record<string, unknown> = {}) {
    return renderWithProviders(
        <MemoryRouter>
            <Sidebar {...props} />
        </MemoryRouter>,
    );
}

// --------------------------------------------------------------------------
// Suite
// --------------------------------------------------------------------------

describe('Sidebar', () => {
    beforeEach(() => {
        vi.clearAllMocks();

        // Default: guest user, no permissions, empty cart
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        vi.mocked(usePermissions).mockReturnValue({
            isStaff: false,
            isAdmin: false,
            isSuperAdmin: false,
            isPhotographer: false,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: false,
            isPowerUser: false,
            canAccessB2BFeatures: false,
            canAccessProjectsBoard: false,
            canAccessProductionBoard: false,
            showCRM: false,
            showInvoicing: false,
            showPayouts: false,
        });
        vi.mocked(useCart).mockReturnValue({
            items: [],
            quoteToken: null,
            addToCart: vi.fn(),
            setQuoteToken: vi.fn(),
            removeFromCart: vi.fn(),
            clearCart: vi.fn(),
            totalAmount: 0,
            itemCount: 0,
            unresolvedItemCount: 0,
        });
    });

    // ----------------------------------------------------------------------
    // Branding
    // ----------------------------------------------------------------------

    it('renders the logo and portal name', () => {
        renderSidebar();
        expect(screen.getByAltText('Logo')).toHaveAttribute(
            'src',
            '/brands/rp/android-chrome-192x192.png',
        );
        expect(screen.getByText('Reisinger Foto Portal')).toBeInTheDocument();
    });

    // RT-03/RT-13(b): the legal entry is split into an external Impressum
    // link (only when a URL is configured) and an internal Datenschutz link.
    // Neither may render as dead text with `href={undefined}`.
    it('renders separate Impressum and Datenschutz footer links with real hrefs', () => {
        renderSidebar();

        expect(screen.queryByRole('link', { name: 'Impressum & Datenschutz' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Impressum' }))
            .toHaveAttribute('href', 'https://reisinger.pictures/impressum/');
        expect(screen.getByRole('link', { name: 'Datenschutz' })).toHaveAttribute('href', '/privacy');
        for (const anchor of document.querySelectorAll('a')) {
            expect(anchor.getAttribute('href'), 'sidebar renders an anchor without href').toBeTruthy();
        }
    });

    it('omits the external Impressum entry when no URL is configured and keeps Datenschutz', () => {
        vi.mocked(useBrand).mockReturnValue({
            brand: 'rp',
            features: { coupons: true, orgs: true },
            config: null,
            logoSrc: '/brands/rp/android-chrome-192x192.png',
            svgUrl: '/brands/rp/safari-pinned-tab.svg',
            portalName: 'Reisinger Foto Portal',
            impressumUrl: null,
            theme: { light: 'rp-light', dark: 'rp-dark' },
            primaryColor: '#1E5631',
            secondaryColor: '#A4B494',
        });

        renderSidebar();

        expect(screen.queryByRole('link', { name: 'Impressum' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Datenschutz' })).toHaveAttribute('href', '/privacy');
        for (const anchor of document.querySelectorAll('a')) {
            expect(anchor.getAttribute('href'), 'sidebar renders an anchor without href').toBeTruthy();
        }
    });

    // D-9: the portal name must WRAP, not run past the sidebar's edge.
    //
    // It used to carry `whitespace-nowrap`, which is the mobile header's defect
    // in a second place: no truncation mechanism at all, so a longer name simply
    // overflows the box. The mobile counterpart (`MobileBrandLink`) already
    // carries a class-list pin for exactly this reason; the sidebar was the one
    // lockup that never got one, which is why the asymmetry survived.
    //
    // Scope of this assertion: jsdom applies no CSS, so the class list is the
    // only thing observable here — never the rendered layout. The real layout
    // guard is the Playwright spec
    // `tests/e2e/photographer/mobile-brand-lockup.spec.ts`, which measures
    // scrollWidth against clientWidth. What this pin adds is the DIRECTION of
    // the fix: `break-words` (wrapping) rather than any of the clipping classes,
    // which were explicitly rejected as the remedy.
    it('lets the portal name wrap instead of clipping it', () => {
        renderSidebar();

        const name = screen.getByText('Reisinger Foto Portal');

        const clippingClasses = [
            'whitespace-nowrap',
            'truncate',
            'text-ellipsis',
            'text-clip',
            'overflow-hidden',
        ];
        const applied = Array.from(name.classList).filter(
            className => clippingClasses.includes(className) || className.startsWith('line-clamp-'),
        );
        expect(applied).toEqual([]);

        // The wrap itself needs two things a `whitespace-*` change alone does not
        // give: the span is a flex item of the brand link, so it needs `min-w-0`
        // to be allowed to shrink below its content width, and `break-words` for
        // a name with no space to break at. Both are asserted, because dropping
        // either one leaves the overflow in place.
        expect(name).toHaveClass('min-w-0');
        expect(name).toHaveClass('break-words');
    });

    // ----------------------------------------------------------------------
    // Guest / Login
    // ----------------------------------------------------------------------

    it('shows the login form when no user is authenticated (guest state)', () => {
        renderSidebar();
        expect(screen.getByTestId('sidebar-login-form')).toBeInTheDocument();

        // Guest must not see authenticated links
        expect(screen.queryByText('Mein Profil')).not.toBeInTheDocument();
        expect(screen.queryByText('Einkäufe & Anfragen')).not.toBeInTheDocument();
        expect(screen.queryByText('Abmelden')).not.toBeInTheDocument();
    });

    // ----------------------------------------------------------------------
    // Cart badge
    // ----------------------------------------------------------------------

    // RT-11: the cart entry is only for signed-in users — guests previously
    // bounced silently to "/" from ProtectedRoute. Cart tests therefore
    // authenticate; the guest case is asserted separately below.
    function mockSignedInUser() {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
    }

    it('hides the cart link for guests instead of bouncing them to "/" (RT-11)', () => {
        renderSidebar();

        expect(screen.queryByRole('link', { name: 'Warenkorb' })).not.toBeInTheDocument();
    });

    // RT-07: legal footer links carry a 44 px tap target.
    it('gives the legal footer links 44px tap targets (RT-07)', () => {
        renderSidebar();

        expect(screen.getByRole('link', { name: 'Datenschutz' })).toHaveClass('min-h-11');
        expect(screen.getByRole('link', { name: 'Widerrufsbelehrung' })).toHaveClass('min-h-11');
        expect(screen.getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toHaveClass('min-h-11');
    });

    it('shows a cart badge when itemCount is greater than 0', () => {
        mockSignedInUser();
        vi.mocked(useCart).mockReturnValue({
            items: [],
            quoteToken: null,
            addToCart: vi.fn(),
            setQuoteToken: vi.fn(),
            removeFromCart: vi.fn(),
            clearCart: vi.fn(),
            totalAmount: 0,
            itemCount: 3,
            unresolvedItemCount: 0,
        });
        renderSidebar();

        expect(screen.getByText('3')).toBeInTheDocument();
        expect(screen.getByText('3').closest('.badge')).toBeInTheDocument();
        const cartLink = screen.getByRole('link', { name: /Warenkorb/ });
        expect(cartLink).toHaveAttribute('href', '/cart');
        expect(cartLink).toContainElement(screen.getByText('3'));
    });

    it('does not render a cart badge when itemCount is 0', () => {
        mockSignedInUser();
        renderSidebar();
        expect(screen.queryByText('0')).not.toBeInTheDocument();
        // The cart link itself is rendered for signed-in users
        expect(screen.getByText('Warenkorb')).toBeInTheDocument();
    });

    it('exposes the cart as a keyboard-navigable link', async () => {
        mockSignedInUser();
        const onCloseMobile = vi.fn();
        renderSidebar({ onCloseMobile });
        const user = userEvent.setup();
        const cartLink = screen.getByRole('link', { name: 'Warenkorb' });

        expect(cartLink).toHaveAttribute('href', '/cart');
        cartLink.focus();
        await user.keyboard('{Enter}');

        expect(onCloseMobile).toHaveBeenCalledTimes(1);
    });

    it('gives the mobile close control an accessible name', () => {
        const onCloseMobile = vi.fn();
        renderSidebar({ onCloseMobile });

        const closeButton = screen.getByRole('button', { name: 'Menü schließen' });
        closeButton.click();

        expect(onCloseMobile).toHaveBeenCalledTimes(1);
    });

    // ----------------------------------------------------------------------
    // Authenticated user — non-staff
    // ----------------------------------------------------------------------

    describe('authenticated user', () => {
        beforeEach(() => {
            vi.mocked(useAuth).mockReturnValue({
                user: mockUser,
                isLoading: false,
                isError: undefined,
                logout: vi.fn(),
                mutate: vi.fn(),
            });
        });

        it('shows account links for a logged-in non-staff user', () => {
            renderSidebar();

            // Common user links
            expect(screen.getByText('Suche & Entdecken')).toBeInTheDocument();
            expect(screen.getByText('Mein Profil')).toBeInTheDocument();
            expect(screen.getByText('Einkäufe & Anfragen')).toBeInTheDocument();

            const notificationsLink = screen.getByRole('link', { name: 'Benachrichtigungen' });
            expect(notificationsLink).toHaveAttribute('href', '/notifications');

            // Logout button
            expect(screen.getByText('Abmelden')).toBeInTheDocument();

            // Staff sections must NOT appear
            expect(screen.queryByText('Dashboard')).not.toBeInTheDocument();
            expect(screen.queryByText('Galerien & Ordner')).not.toBeInTheDocument();
            expect(screen.queryByText('Auswertungen')).not.toBeInTheDocument();
        });

        // ------------------------------------------------------------------
        // Staff navigation
        // ------------------------------------------------------------------

        it('renders photographer navigation', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: false,
                isSuperAdmin: false,
                isPhotographer: true,
                isOrgAdmin: false,
                showOrgsSection: false,
            });
            renderSidebar();

            expect(screen.getByText('Dashboard')).toBeInTheDocument();
            expect(screen.getByText('Galerien & Ordner')).toBeInTheDocument();
            // "Suche & Entdecken" appears in both staff + user sections → 2 matches
            expect(screen.getAllByText('Suche & Entdecken')).toHaveLength(2);
            expect(screen.getByText('Auswertungen')).toBeInTheDocument();

            // Admin-only must be hidden
            expect(screen.queryByText('Shop-Bestellungen')).not.toBeInTheDocument();
            expect(screen.queryByText('Payouts & Abrechnung')).not.toBeInTheDocument();
            expect(screen.queryByText('Einstellungen')).not.toBeInTheDocument();
        });

        it('points the Bildbearbeitung link to /boards?tab=production instead of /production', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: false,
                isSuperAdmin: false,
                isPhotographer: true,
                isOrgAdmin: false,
                showOrgsSection: false,
                canAccessProductionBoard: true,
            });
            renderSidebar();

            const link = screen.getByText('Bildbearbeitung').closest('a');
            expect(link).toHaveAttribute('href', '/boards?tab=production');
        });

        it('marks the Bildbearbeitung link active on /boards?tab=production', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: true,
                isSuperAdmin: true,
                isPhotographer: false,
                isOrgAdmin: false,
                showOrgsSection: false,
                canAccessProductionBoard: true,
            });
            renderWithProviders(
                <MemoryRouter initialEntries={['/boards?tab=production']}>
                    <Sidebar currentView="boards" />
                </MemoryRouter>,
            );

            expect(screen.getByText('Bildbearbeitung').closest('a')).toHaveClass('active');
            expect(screen.getByText('Workflow').closest('a')).not.toHaveClass('active');
        });

        it('marks the Workflow link active and not the Bildbearbeitung link on /boards?tab=projects', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: true,
                isSuperAdmin: true,
                isPhotographer: false,
                isOrgAdmin: false,
                showOrgsSection: false,
                canAccessProductionBoard: true,
            });
            renderWithProviders(
                <MemoryRouter initialEntries={['/boards?tab=projects']}>
                    <Sidebar currentView="boards" />
                </MemoryRouter>,
            );

            expect(screen.getByText('Workflow').closest('a')).toHaveClass('active');
            expect(screen.getByText('Bildbearbeitung').closest('a')).not.toHaveClass('active');
        });

        it('renders admin navigation', () => {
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
            renderSidebar();

            expect(screen.getByText('Shop-Bestellungen')).toBeInTheDocument();
            expect(screen.getByText('Payouts & Abrechnung')).toBeInTheDocument();
            expect(screen.getByText('Einstellungen')).toBeInTheDocument();

            // Super-admin-only must be hidden
            expect(screen.queryByText('Kunden (CRM)')).not.toBeInTheDocument();
            expect(screen.queryByText('Produkte & Leistungen')).not.toBeInTheDocument();
            expect(screen.queryByText('Textbausteine')).not.toBeInTheDocument();
        });

        it('renders super-admin navigation', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: true,
                isSuperAdmin: true,
                isPhotographer: false,
                isOrgAdmin: false,
                showOrgsSection: true,
            });
            renderSidebar();

            expect(screen.getByText('Kunden (CRM)')).toBeInTheDocument();
            expect(screen.getByText('Produkte & Leistungen')).toBeInTheDocument();
            expect(screen.getByText('Textbausteine')).toBeInTheDocument();
            expect(screen.getByText('Manuelles Angebot')).toBeInTheDocument();
            expect(screen.getByText('Manuelle Rechnung')).toBeInTheDocument();
        });

        it('renders org-admin navigation with correct labels', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: false,
                isSuperAdmin: false,
                isPhotographer: false,
                isOrgAdmin: true,
                showOrgsSection: true,
            });
            renderSidebar();

            expect(screen.getByText('Organisationen')).toBeInTheDocument();
            // Org-admin sees "Mein Team" instead of "Benutzer & Rechte"
            expect(screen.getByText('Mein Team')).toBeInTheDocument();

            // Admin-only must still be hidden
            expect(screen.queryByText('Shop-Bestellungen')).not.toBeInTheDocument();
        });

        it('shows photographer payouts link for photographer users', () => {
            vi.mocked(usePermissions).mockReturnValue({
                ...defaultPermissions,
                isStaff: true,
                isAdmin: false,
                isSuperAdmin: false,
                isPhotographer: true,
                isOrgAdmin: false,
                showOrgsSection: false,
            });
            renderSidebar();

            expect(screen.getByText('Meine Abrechnungen')).toBeInTheDocument();
            expect(screen.getByRole('link', { name: 'Meine Abrechnungen' })).toHaveAttribute('href', '/my-payouts');
        });
    });
});

describe('Marketing admin navigation', () => {
    beforeEach(() => {
        vi.mocked(useAuth).mockReturnValue({
            user: { ...mockUser, is_admin: true },
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });
        vi.mocked(usePermissions).mockReturnValue({
            ...defaultPermissions,
            isStaff: true,
            isAdmin: true,
            isSuperAdmin: false,
            isPhotographer: true,
            isOrgAdmin: false,
            showOrgsSection: false,
            canEditMetadata: true,
        });
        vi.mocked(useBrand).mockReturnValue({
            brand: 'rp',
            features: { coupons: true, orgs: true },
            config: null,
            logoSrc: '/brands/rp/android-chrome-192x192.png',
            svgUrl: '/brands/rp/safari-pinned-tab.svg',
            portalName: 'Reisinger Foto Portal',
            impressumUrl: 'https://reisinger.pictures/impressum/',
            theme: { light: 'rp-light', dark: 'rp-dark' },
            primaryColor: '#1E5631',
            secondaryColor: '#A4B494',
        });
    });

    it('shows "Gutscheincode" link when isStaff and isAdmin', () => {
        renderSidebar();

        expect(screen.getByText('Gutscheincode')).toBeInTheDocument();
        expect(screen.getByText('Marketing')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Gutscheincode' })).toHaveAttribute('href', '/admin-coupons');
    });

    it('hides "Gutscheincode" link when isAdmin is false', () => {
        vi.mocked(usePermissions).mockReturnValue({
            ...defaultPermissions,
            isStaff: true,
            isSuperAdmin: false,
            isAdmin: false,
            isPhotographer: true,
            isOrgAdmin: false,
            showOrgsSection: false,
        });
        renderSidebar();

        expect(screen.queryByText('Gutscheincode')).not.toBeInTheDocument();
    });
});
