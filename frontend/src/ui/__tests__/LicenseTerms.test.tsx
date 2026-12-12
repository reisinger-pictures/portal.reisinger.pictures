import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import LicenseTerms from '../LicenseTerms';

vi.mock('../components/PageLayout', () => ({
    default: ({ children }: { children: React.ReactNode }) => (
        <div data-testid="page-layout">{children}</div>
    ),
}));

describe('LicenseTerms', () => {
    it('renders the AGB & license terms page with headline', () => {
        renderWithProviders(
            <MemoryRouter>
                <LicenseTerms />
            </MemoryRouter>,
        );

        expect(
            screen.getByRole('heading', { name: 'AGB & Lizenzbedingungen' }),
        ).toBeInTheDocument();
    });

    // RT-05/RT-06/RT-08: Stand date, own title, back link, readable width.
    it('shows Stand date, page title and back link at readable width (RT-05/06/08)', () => {
        const { container } = renderWithProviders(
            <MemoryRouter>
                <LicenseTerms />
            </MemoryRouter>,
        );

        expect(document.title).toContain('AGB & Lizenzbedingungen');
        expect(screen.getByText('Stand: 12.12.2026')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
        expect(screen.getByRole('button', { name: /Seite drucken/ })).toHaveClass('min-h-11');
        expect(container.querySelector('div.max-w-3xl')).toHaveClass('p-4', 'sm:p-8', 'max-w-3xl');
        expect(container.querySelector('.prose')).not.toHaveClass('max-w-none');
        // RT-07: the bottom legal links are 44 px tap targets.
        expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveClass('min-h-11');
    });

    // RT-14: the AGB quotes the checkout checkbox exactly as rendered in the
    // cart (ClientCartView), including the expiry sentence.
    it('quotes the checkout consent checkbox verbatim (RT-14)', () => {
        renderWithProviders(
            <MemoryRouter>
                <LicenseTerms />
            </MemoryRouter>,
        );

        expect(screen.getByText(/Ich bin einverstanden, dass der Download meiner Fotos unmittelbar nach Zahlungsabschluss beginnt \(sofortiger Download\)\. Mir ist bekannt, dass mein Rücktritts- bzw\. Widerrufsrecht damit vorzeitig erlischt\./))
            .toBeInTheDocument();
    });

    // RT-13: pin the core clauses and the cross-link targets — deleting
    // §2/§4/§8/§9 content or repointing a legal link must turn this red.
    it('pins core contract clauses and legal cross-link targets (RT-13)', () => {
        renderWithProviders(
            <MemoryRouter>
                <LicenseTerms />
            </MemoryRouter>,
        );

        expect(screen.getByText(/Vertragsgegenstand ist die Übertragung einfacher, nicht ausschließlicher Nutzungsrechte/)).toBeInTheDocument();
        expect(screen.getByText(/Es gelten die zum Zeitpunkt der Bestellung auf dem Portal ausgewiesenen Preise/)).toBeInTheDocument();
        expect(screen.getByText(/Zahlungsdienstleister Mollie/)).toBeInTheDocument();
        expect(screen.getByText(/einfache, nicht übertragbare Recht, die erworbenen Fotografien/)).toBeInTheDocument();
        expect(screen.getByText(/Metadaten \(IPTC\/EXIF\), die Hinweise auf den Rechteinhaber/)).toBeInTheDocument();

        for (const link of screen.getAllByRole('link', { name: 'Widerrufsbelehrung' })) {
            expect(link).toHaveAttribute('href', '/widerruf');
        }
        expect(screen.getByRole('link', { name: 'Datenschutzerklärung' })).toHaveAttribute('href', '/privacy');
        expect(screen.getByRole('link', { name: 'Impressum' })).toHaveAttribute('href', '/impressum');
    });

    it('explains the early expiry of the right of withdrawal for digital content', () => {
        renderWithProviders(
            <MemoryRouter>
                <LicenseTerms />
            </MemoryRouter>,
        );

        // Central paragraph on legal basis for digital content (FAGG);
        // #467 adds the services paragraph with its own FAGG reference.
        expect(screen.getAllByText(/FAGG/i).length).toBeGreaterThan(0);
        expect(
            screen.getAllByText(/Erlöschen des Rücktrittsrechts bei digitalen Inhalten/i).length,
        ).toBeGreaterThan(0);
        // #467: §6 also covers services (§ 18 Abs. 1 Z 1 FAGG, separate checkbox).
        expect(
            screen.getAllByText(/6\. Erlöschen des Rücktrittsrechts bei digitalen Inhalten und Dienstleistungen/).length,
        ).toBeGreaterThan(0);
        expect(screen.getByText(/§ 18 Abs\. 1 Z 1 FAGG/)).toBeInTheDocument();
        expect(screen.getAllByText(/Bedingungen für das vorzeitige Erlöschen des Rücktrittsrechts bei digitalen Inhalten und Dienstleistungen/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Widerrufsbelehrung/i).length).toBeGreaterThan(0);
    });
});