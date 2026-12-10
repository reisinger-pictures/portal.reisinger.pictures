import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import Widerrufsbelehrung from '../Widerrufsbelehrung';
import { useBrand } from '../../logic/useBrand';

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

vi.mock('../../logic/useBrand', () => ({
    useBrand: vi.fn(),
    useBrandConfig: vi.fn(),
}));

// The public brand-config payload carries the sender address as `from_address`.
function mockContactEmail(fromAddress: string | null) {
    vi.mocked(useBrand).mockReturnValue({
        config: { from_address: fromAddress },
    } as unknown as ReturnType<typeof useBrand>);
}

function renderWiderrufsbelehrung() {
    return renderWithProviders(
        <MemoryRouter>
            <Widerrufsbelehrung />
        </MemoryRouter>,
    );
}

describe('Widerrufsbelehrung', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockContactEmail(null);
    });

    it('renders the withdrawal policy with headline', () => {
        renderWiderrufsbelehrung();

        expect(
            screen.getByRole('heading', { name: 'Widerrufsbelehrung' }),
        ).toBeInTheDocument();
    });

    it('states the 14-day withdrawal period, the model form and the digital-content expiry', () => {
        renderWiderrufsbelehrung();

        expect(screen.getAllByText(/vierzehn Tagen/i).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Muster-Widerrufsformular/i).length).toBeGreaterThan(0);
        expect(
            screen.getAllByText(/Erlöschen des Rücktrittsrechts bei digitalen Inhalten/i).length,
        ).toBeGreaterThan(0);
        expect(screen.getByText(/sofortiger Download/i)).toBeInTheDocument();
    });

    // RT-13(c)/RT-04: the withdrawal must be exercisable via a real mailto
    // link to the brand's configured sender address, placed where the
    // withdrawal is exercised — and no bracketed placeholder may appear.
    it('contains a mailto link to the configured sender address where the withdrawal is exercised', () => {
        mockContactEmail('florian@reisinger.pictures');

        const { container } = renderWiderrufsbelehrung();

        const mailto = screen.getByRole('link', { name: 'florian@reisinger.pictures' });
        expect(mailto).toHaveAttribute('href', 'mailto:florian@reisinger.pictures');
        expect(container.textContent ?? '').not.toMatch(/\[[^\]]+\]/);
    });

    it('renders no dead mailto link and no placeholder when no sender address is configured', () => {
        const { container } = renderWiderrufsbelehrung();

        expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
        expect(container.textContent ?? '').not.toMatch(/\[[^\]]+\]/);
    });
});
