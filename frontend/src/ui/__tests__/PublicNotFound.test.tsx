import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import PublicNotFound from '../PublicNotFound';
import { useBrand } from '../../logic/useBrand';

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <main>{children}</main>
    ),
}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(),
    useBrandConfig: vi.fn(),
}));

function mockContactEmail(fromAddress: string | null) {
    vi.mocked(useBrand).mockReturnValue({
        config: { from_address: fromAddress },
    } as unknown as ReturnType<typeof useBrand>);
}

function renderNotFound() {
    return renderWithProviders(
        <MemoryRouter>
            <PublicNotFound />
        </MemoryRouter>,
    );
}

// RT-11: unknown public routes must not silently bounce to "/" — the 404
// page explains, links every legal page and offers the contact address.
describe('PublicNotFound', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockContactEmail(null);
    });

    it('renders an explanatory 404 with legal links and home link', () => {
        renderNotFound();

        expect(screen.getByRole('heading', { level: 1, name: 'Seite nicht gefunden' })).toBeInTheDocument();
        expect(document.title).toContain('Seite nicht gefunden');
        expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
        expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveAttribute('href', '/privacy');
        expect(screen.getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toHaveAttribute('href', '/license-terms');
        expect(screen.getByRole('link', { name: 'Widerrufsbelehrung' })).toHaveAttribute('href', '/widerruf');
        expect(screen.getByRole('link', { name: 'Impressum' })).toHaveAttribute('href', '/impressum');
    });

    it('offers the configured contact address as a mailto link', () => {
        mockContactEmail('florian@reisinger.pictures');

        renderNotFound();

        expect(screen.getByRole('link', { name: 'florian@reisinger.pictures' }))
            .toHaveAttribute('href', 'mailto:florian@reisinger.pictures');
    });

    it('renders no dead mailto link without a configured sender address', () => {
        const { container } = renderNotFound();

        expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
    });
});
