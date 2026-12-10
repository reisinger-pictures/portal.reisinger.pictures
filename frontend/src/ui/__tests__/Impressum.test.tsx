import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import Impressum from '../Impressum';
import { useBrandConfig } from '../../logic/useBrand';

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(),
    useBrandConfig: vi.fn(),
}));

// RT-13(a): no bracketed placeholder pattern may ever reach the rendered
// legal pages — the old Impressum shipped "[Name des Fotografen /
// Unternehmens]" and friends as visible text.
const PLACEHOLDER_PATTERN = /\[[^\]]+\]/;

// The public brand-config payload carries the sender address as `from_address`.
function mockBrandConfig(config: Record<string, unknown> | null, isLoading = false) {
    vi.mocked(useBrandConfig).mockReturnValue({
        config,
        isLoading,
        error: undefined,
    } as unknown as ReturnType<typeof useBrandConfig>);
}

function renderImpressum() {
    return renderWithProviders(
        <MemoryRouter>
            <Impressum />
        </MemoryRouter>,
    );
}

describe('Impressum', () => {
    const originalLocation = window.location;

    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: originalLocation,
        });
    });

    it('redirects to the configured external Impressum URL without rendering placeholder text', () => {
        const replace = vi.fn();
        Object.defineProperty(window, 'location', {
            configurable: true,
            writable: true,
            value: { ...originalLocation, replace },
        });
        mockBrandConfig({
            impressum_url: 'https://reisinger.pictures/impressum/',
            from_address: 'florian@reisinger.pictures',
        });

        const { container } = renderImpressum();

        expect(replace).toHaveBeenCalledTimes(1);
        expect(replace).toHaveBeenCalledWith('https://reisinger.pictures/impressum/');
        expect(container.textContent ?? '').not.toMatch(PLACEHOLDER_PATTERN);
        expect(screen.queryByRole('heading', { name: 'Impressum' })).not.toBeInTheDocument();
    });

    it('renders an honest fallback without placeholders when no Impressum URL is configured', () => {
        mockBrandConfig({
            impressum_url: null,
            from_address: 'florian@reisinger.pictures',
        });

        const { container } = renderImpressum();

        expect(screen.getByRole('heading', { name: 'Impressum' })).toBeInTheDocument();
        expect(container.textContent ?? '').toContain('wird vom Betreiber dieses Portals bereitgestellt');
        expect(container.textContent ?? '').not.toMatch(PLACEHOLDER_PATTERN);
        expect(screen.getByRole('link', { name: 'Zur Startseite des Portals' })).toHaveAttribute('href', '/');
    });

    it('shows the configured sender address as a mailto link on the fallback page (RT-04)', () => {
        mockBrandConfig({
            impressum_url: null,
            from_address: 'florian@reisinger.pictures',
        });

        renderImpressum();

        expect(screen.getByRole('link', { name: 'florian@reisinger.pictures' }))
            .toHaveAttribute('href', 'mailto:florian@reisinger.pictures');
    });

    // RT-05/RT-06/RT-07/RT-08: Stand date, own title, 44 px back link and
    // legal list links at the narrowed reading width.
    it('shows Stand date, page title and 44px links at readable width (RT-05/06/07/08)', () => {
        mockBrandConfig({
            impressum_url: null,
            from_address: null,
        });

        const { container } = renderImpressum();

        expect(document.title).toContain('Impressum');
        expect(screen.getByText('Stand: 10.12.2026')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Startseite des Portals' })).toHaveClass('min-h-11');
        expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveClass('min-h-11');
        expect(container.querySelector('div.max-w-3xl')).toHaveClass('p-4', 'sm:p-8', 'max-w-3xl');
        expect(container.querySelector('.prose')).not.toHaveClass('max-w-none');
    });

    it('renders no dead mailto link when no sender address is configured', () => {
        mockBrandConfig({
            impressum_url: null,
            from_address: null,
        });

        const { container } = renderImpressum();

        expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
        expect(container.textContent ?? '').not.toMatch(PLACEHOLDER_PATTERN);
    });
});
