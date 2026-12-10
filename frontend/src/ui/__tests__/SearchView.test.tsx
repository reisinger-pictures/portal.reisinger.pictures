import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';

vi.mock('../../logic/useSearch', () => ({ useSearch: vi.fn() }));
vi.mock('../../logic/useAuth', () => ({ useAuth: vi.fn() }));
vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../components/ResponsiveImage', () => ({ default: () => <img alt="" /> }));
vi.mock('../components/ErrorMessage', () => ({ default: () => null }));

import { useSearch } from '../../logic/useSearch';
import { useAuth } from '../../logic/useAuth';
import SearchView from '../SearchView';

function renderSearch() {
    return renderWithProviders(
        <MemoryRouter initialEntries={['/search?q=sommer']}>
            <Routes>
                <Route path="/search" element={<SearchView />} />
                <Route path="/brand/sommerfest" element={<div>Galerie geöffnet</div>} />
            </Routes>
        </MemoryRouter>,
    );
}

describe('SearchView gallery results (FS-01)', () => {
    beforeEach(() => {
        // Default: guest — public results only.
        vi.mocked(useAuth).mockReturnValue({ user: undefined } as never);
        vi.mocked(useSearch).mockReturnValue({
            results: {
                galleries: [{ id: 'g1', name: 'Sommerfest', full_path: 'brand/sommerfest' }],
                photos: [],
            },
            isLoading: false,
            isError: false,
        } as never);
    });

    it('renders gallery hits as real links with a keyboard-visible target', () => {
        renderSearch();

        const link = screen.getByRole('link', { name: /Sommerfest/ });
        expect(link).toHaveAttribute('href', '/brand/sommerfest');
        expect(link).toHaveClass('focus-visible:ring-2');

        // Keyboard users can reach and activate the result (Enter).
        link.focus();
        expect(link).toHaveFocus();
    });

    // RT-12: an empty guest result explains the sign-in instead of looking
    // broken, and photo results are focusable links with a visible ring.
    it('explains the sign-in when a guest finds nothing (RT-12)', () => {
        vi.mocked(useSearch).mockReturnValue({
            results: { galleries: [], photos: [] },
            isLoading: false,
            isError: false,
        } as never);

        renderSearch();

        expect(screen.getByText(/Private Galerien werden erst nach der Anmeldung angezeigt/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Anmeldung' })).toHaveAttribute('href', '/');
    });

    it('renders photo hits with gallery context and a guest sign-in path (RT-12)', () => {
        vi.mocked(useSearch).mockReturnValue({
            results: {
                galleries: [],
                photos: [{
                    id: 'p1',
                    thumb_url: 'x.jpg',
                    srcset: '',
                    title: 'Sommerfest Bild',
                    gallery: { name: 'Sommerfest Galerie' },
                }],
            },
            isLoading: false,
            isError: false,
        } as never);

        renderSearch();

        const link = screen.getByRole('link', { name: 'Foto Sommerfest Bild aus Galerie Sommerfest Galerie' });
        expect(link).toHaveAttribute('href', '/photos/p1');
        expect(link).toHaveClass('focus-visible:ring-2');
        link.focus();
        expect(link).toHaveFocus();
        expect(screen.getByText(/Private Galerien werden erst/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Anmeldung' })).toHaveAttribute('href', '/');
    });

    it('opens the gallery when the result is activated by keyboard', async () => {
        const user = userEvent.setup();
        renderSearch();

        const link = screen.getByRole('link', { name: /Sommerfest/ });
        link.focus();
        await user.keyboard('{Enter}');

        expect(await screen.findByText('Galerie geöffnet')).toBeInTheDocument();
    });

    it('shows mobile legal entry links to guests outside the sidebar drawer', () => {
        renderSearch();

        const legalNavigation = screen.getByRole('navigation', { name: 'Weitere rechtliche Informationen:' });
        expect(legalNavigation).toBeInTheDocument();
        expect(legalNavigation.querySelector('a[href="/privacy"]')).not.toBeNull();
        expect(legalNavigation.querySelector('a[href="/license-terms"]')).not.toBeNull();
        expect(legalNavigation.querySelector('a[href="/widerruf"]')).not.toBeNull();
        expect(legalNavigation.querySelector('a[href="/impressum"]')).not.toBeNull();
    });
});
