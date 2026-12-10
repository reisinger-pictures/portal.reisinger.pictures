import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { renderWithProviders } from '../../test-setup';

vi.mock('../../logic/useSearch', () => ({ useSearch: vi.fn() }));
vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock('../components/ResponsiveImage', () => ({ default: () => <img alt="" /> }));
vi.mock('../components/ErrorMessage', () => ({ default: () => null }));

import { useSearch } from '../../logic/useSearch';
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

    it('opens the gallery when the result is activated by keyboard', async () => {
        const user = userEvent.setup();
        renderSearch();

        const link = screen.getByRole('link', { name: /Sommerfest/ });
        link.focus();
        await user.keyboard('{Enter}');

        expect(await screen.findByText('Galerie geöffnet')).toBeInTheDocument();
    });
});
