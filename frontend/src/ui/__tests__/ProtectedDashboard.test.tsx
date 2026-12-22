import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import ProtectedDashboard from '../ProtectedDashboard';
import { useAuth } from '../../logic/useAuth';
import { usePermissions } from '../../logic/usePermissions';

vi.mock('react-router-dom', async () => {
    const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
    return {
        ...actual,
        useNavigate: () => vi.fn(),
    };
});

vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/usePermissions', () => ({
    usePermissions: vi.fn(),
}));

vi.mock('../SearchView', () => ({
    default: () => <div data-testid="search-view" />,
}));

vi.mock('../management/ManagementDashboard', () => ({
    default: () => <div data-testid="management-dashboard" />,
}));

vi.mock('../client/ClientDashboard', () => ({
    default: () => <div data-testid="client-dashboard" />,
}));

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

function renderProtectedDashboard() {
    return render(
        <MemoryRouter>
            <ProtectedDashboard />
        </MemoryRouter>,
    );
}

function OrdersLanding() {
    const location = useLocation();
    return (
        <>
            <p>Bestellungen geöffnet</p>
            <p data-testid="orders-location">{`${location.pathname}${location.search}${location.hash}`}</p>
        </>
    );
}

describe('ProtectedDashboard', () => {
    beforeEach(() => {
        vi.clearAllMocks();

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
    });

    it('shows loading spinner while auth is loading', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: undefined,
            isLoading: true,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        renderProtectedDashboard();
        expect(screen.getByTestId('app-loader')).toBeInTheDocument();
        expect(screen.queryByTestId('search-view')).not.toBeInTheDocument();
    });

    it('renders SearchView for unauthenticated user', () => {
        renderProtectedDashboard();
        expect(screen.getByTestId('search-view')).toBeInTheDocument();
        expect(screen.queryByTestId('management-dashboard')).not.toBeInTheDocument();
        expect(screen.queryByTestId('client-dashboard')).not.toBeInTheDocument();
    });

    it('renders ManagementDashboard for staff user', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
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

        renderProtectedDashboard();
        expect(screen.getByTestId('management-dashboard')).toBeInTheDocument();
        expect(screen.queryByTestId('client-dashboard')).not.toBeInTheDocument();
    });

    it('renders ClientDashboard for non-staff authenticated user', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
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

        renderProtectedDashboard();
        expect(screen.getByTestId('client-dashboard')).toBeInTheDocument();
        expect(screen.queryByTestId('management-dashboard')).not.toBeInTheDocument();
    });

    it.each([
        {
            feature: 'b2b',
            message: 'Dein Konto hat keinen Zugriff auf die Organisations- und Verwaltungsfunktionen.',
        },
        {
            feature: 'ea',
            message: 'Dein Konto hat keinen Zugriff auf den EA-Rechnungsbereich.',
        },
    ])('shows the $feature denial reason after redirect', ({feature, message}) => {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        render(
            <MemoryRouter initialEntries={[{pathname: '/', state: {featureDenied: feature}}]}>
                <ProtectedDashboard />
            </MemoryRouter>,
        );

        expect(screen.getByRole('alert')).toHaveTextContent(message);
        expect(screen.getByTestId('client-dashboard')).toBeInTheDocument();
    });

    it('returns an authenticated user to a safe internal path after login', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        render(
            <MemoryRouter initialEntries={[{
                pathname: '/',
                state: { from: { pathname: '/orders', search: '?page=2', hash: '#latest' } },
            }]}>
                <Routes>
                    <Route path="/" element={<ProtectedDashboard />} />
                    <Route path="/orders" element={<OrdersLanding />} />
                </Routes>
            </MemoryRouter>,
        );

        expect(screen.getByText('Bestellungen geöffnet')).toBeInTheDocument();
        expect(screen.getByTestId('orders-location')).toHaveTextContent('/orders?page=2#latest');
        expect(screen.queryByTestId('client-dashboard')).not.toBeInTheDocument();
    });

    it('does not navigate to an external URL from forged location state', () => {
        vi.mocked(useAuth).mockReturnValue({
            user: mockUser,
            isLoading: false,
            isError: undefined,
            logout: vi.fn(),
            mutate: vi.fn(),
        });

        render(
            <MemoryRouter initialEntries={[{
                pathname: '/',
                state: { from: { pathname: '//attacker.example/path' } },
            }]}>
                <Routes>
                    <Route path="/" element={<ProtectedDashboard />} />
                    <Route path="/orders" element={<p>Bestellungen geöffnet</p>} />
                </Routes>
            </MemoryRouter>,
        );

        expect(screen.getByTestId('client-dashboard')).toBeInTheDocument();
        expect(screen.queryByText('Bestellungen geöffnet')).not.toBeInTheDocument();
    });
});
