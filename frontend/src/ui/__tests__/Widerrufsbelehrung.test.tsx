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

    // RT-05/RT-06/RT-08/RT-09: Stand date, own title, back link, print offer.
    it('shows Stand date, page title, back link and print button at readable width (RT-05/06/08/09)', () => {
        const { container } = renderWiderrufsbelehrung();

        expect(document.title).toContain('Widerrufsbelehrung');
        expect(screen.getByText('Stand: 12.12.2026')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
        expect(screen.getByRole('button', { name: /Seite drucken/ })).toHaveClass('min-h-11');
        expect(container.querySelector('div.max-w-3xl')).toHaveClass('p-4', 'sm:p-8', 'max-w-3xl');
        expect(container.querySelector('.prose')).not.toHaveClass('max-w-none');
        // RT-07: bottom legal links are 44 px tap targets.
        expect(screen.getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toHaveClass('min-h-11');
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

    // #467: the services section (§ 18 Abs. 1 Z 1 FAGG) sits next to the
    // digital-content expiry and names the separate checkbox at signing.
    it('states the services expiry under § 18 Abs. 1 Z 1 FAGG (#467)', () => {
        renderWiderrufsbelehrung();

        expect(
            screen.getByRole('heading', { name: 'Erlöschen des Rücktrittsrechts bei Dienstleistungen' }),
        ).toBeInTheDocument();
        expect(screen.getByText(/§ 18 Abs\. 1 Z 1 FAGG/)).toBeInTheDocument();
        expect(screen.getByText(/gesondert per Checkbox ausdrücklich verlangen/)).toBeInTheDocument();
        expect(screen.getByText(/anteiligen Betrag/)).toBeInTheDocument();
        expect(screen.getByText(/Dienstleistungen \(Shooting-Verträge\)/)).toBeInTheDocument();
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

    // VT-17 / FAGG: the model form is offered as a PDF download; using it is
    // optional and every unambiguous declaration suffices.
    it('offers the model form as a PDF download and keeps it optional (VT-17)', () => {
        mockContactEmail('florian@reisinger.pictures');

        renderWiderrufsbelehrung();

        const form = screen.getByTestId('widerruf-musterformular');
        expect(form).toHaveTextContent('Muster-Widerrufsformular');
        expect(form).toHaveTextContent('nicht vorgeschrieben');
        expect(form).toHaveTextContent('jede eindeutige Erklärung');
        const download = screen.getByTestId('withdrawal-form-download');
        expect(download).toHaveAttribute('href', '/api/contracts/withdraw/form.pdf');
        expect(download).toHaveClass('min-h-11');
        expect(download).toHaveTextContent('Muster-Widerrufsformular herunterladen (PDF)');
    });

    it('offers a prominent entry point to the electronic withdrawal', () => {
        renderWiderrufsbelehrung();

        const entry = screen.getByRole('link', { name: 'Vertrag widerrufen' });
        expect(entry).toHaveAttribute('href', '/vertrag-widerrufen');
        expect(entry).toHaveClass('min-h-11');
        // The entry point is hidden in the print view.
        expect(entry.closest('.print\\:hidden')).not.toBeNull();
    });

    it('renders no dead mailto link and no placeholder when no sender address is configured', () => {
        const { container } = renderWiderrufsbelehrung();

        expect(container.querySelector('a[href^="mailto:"]')).toBeNull();
        expect(container.textContent ?? '').not.toMatch(/\[[^\]]+\]/);
    });
});
