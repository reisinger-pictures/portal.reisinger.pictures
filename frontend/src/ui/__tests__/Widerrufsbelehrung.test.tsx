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

    // VT-17: the page promises a model form "below" — it must actually be
    // there as a fillable/copyable block with every FAGG field, and name the
    // concrete recipient when one is configured.
    it('renders a fillable model withdrawal form with all fields and the concrete recipient (VT-17)', () => {
        mockContactEmail('florian@reisinger.pictures');

        renderWiderrufsbelehrung();

        const form = screen.getByTestId('widerruf-musterformular');
        expect(form).toHaveTextContent('Muster-Widerrufsformular zum Ausfüllen');
        expect(form).toHaveTextContent('Name:');
        expect(form).toHaveTextContent('Anschrift:');
        expect(form).toHaveTextContent('Vertragsgegenstand / Vertrag vom:');
        expect(form).toHaveTextContent('Hiermit widerrufe ich den oben genannten Vertrag.');
        expect(form).toHaveTextContent('Datum:');
        expect(form).toHaveTextContent('Unterschrift:');
        expect(form).toHaveTextContent('florian@reisinger.pictures');
    });

    it('renders the model form without a recipient when no sender address is configured (VT-17)', () => {
        renderWiderrufsbelehrung();

        const form = screen.getByTestId('widerruf-musterformular');
        expect(form).toHaveTextContent('Hiermit widerrufe ich den oben genannten Vertrag.');
        expect(form.querySelector('a[href^="mailto:"]')).toBeNull();
    });

    it('renders no dead mailto link and no placeholder when no sender address is configured', () => {
        const { container } = renderWiderrufsbelehrung();

        expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
        expect(container.textContent ?? '').not.toMatch(/\[[^\]]+\]/);
    });
});
