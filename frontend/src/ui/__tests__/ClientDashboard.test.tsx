import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import ClientDashboard from '../client/ClientDashboard';
import { useAuth } from '../../logic/useAuth';
import { useSearch } from '../../logic/useSearch';

// KK-07: the dashboard gallery cards used to be clickable <div>s with a
// nested <button> — keyboard/screen-reader invisible except for the small
// button. The whole card is a stretched link now; no nested interactive
// element may reappear.
vi.mock('../../logic/useAuth', () => ({
    useAuth: vi.fn(),
}));

vi.mock('../../logic/useSearch', () => ({
    useSearch: vi.fn(),
}));

vi.mock('../components/Sidebar', () => ({
    default: () => <div data-testid="sidebar-stub" />,
}));

vi.mock('../components/SearchBarWithSuggestions', () => ({
    default: () => <div data-testid="search-stub" />,
}));

vi.mock('../components/MobileBrandLink', () => ({
    default: () => <div data-testid="brand-link-stub" />,
}));

const privateGallery = { id: 'g1', name: 'Meine Galerie', full_path: 'brand/meine' };
const publicGallery = { id: 'g2', name: 'Offene Galerie', full_path: 'brand/offen' };

function setup(user: { my_galleries?: typeof privateGallery[] } | null) {
    vi.mocked(useAuth).mockReturnValue({
        user: user ? { id: 'u1', name: 'Alex', ...user } : null,
    } as never);
    vi.mocked(useSearch).mockReturnValue({
        results: { galleries: [publicGallery] },
    } as never);
}

function renderDashboard() {
    return renderWithProviders(
        <MemoryRouter>
            <ClientDashboard />
        </MemoryRouter>,
    );
}

describe('ClientDashboard', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('renders private gallery cards as links without nested buttons', () => {
        setup({ my_galleries: [privateGallery] });
        renderDashboard();

        const link = screen.getByRole('link', { name: /Meine Galerie/ });
        expect(link).toHaveAttribute('href', '/brand/meine');
        // The visible „Öffnen" affordance is a span, never a second control.
        expect(screen.queryByRole('button', { name: 'Öffnen' })).not.toBeInTheDocument();
        expect(screen.getByText('Öffnen')).toBeInTheDocument();
    });

    it('renders public discovery cards as links too', () => {
        setup({ my_galleries: [] });
        renderDashboard();

        const link = screen.getByRole('link', { name: /Offene Galerie/ });
        expect(link).toHaveAttribute('href', '/brand/offen');
        expect(screen.queryByRole('button', { name: 'Ansehen' })).not.toBeInTheDocument();
    });

    it('shows the empty state and discovery CTA when no private gallery is unlocked', () => {
        setup({ my_galleries: [] });
        renderDashboard();

        expect(screen.getByText('Aktuell sind keine privaten Galerien für dich freigeschaltet.')).toBeInTheDocument();
        expect(screen.getByRole('link', {name: 'Öffentliche Galerien entdecken'})).toHaveAttribute('href', '/search');
    });

    it('renders a guest state with login and discovery actions without a user', () => {
        setup(null);
        const { container } = renderDashboard();

        expect(screen.getByRole('heading', {name: 'Bitte melde dich an'})).toBeInTheDocument();
        expect(screen.getByRole('link', {name: 'Zur Anmeldung'})).toHaveAttribute('href', '/');
        expect(screen.getByRole('link', {name: 'Galerien entdecken'})).toHaveAttribute('href', '/search');
        expect(container).not.toBeEmptyDOMElement();
    });
});
