import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen } from '@testing-library/react';
import { renderWithProviders } from '../../test-setup';
import { MemoryRouter } from 'react-router-dom';
import Privacy from '../Privacy';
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

function mockImpressumUrl(impressumUrl: string | null) {
    vi.mocked(useBrand).mockReturnValue({
        impressumUrl,
    } as unknown as ReturnType<typeof useBrand>);
}

const renderPrivacy = () => renderWithProviders(
    <MemoryRouter>
        <Privacy />
    </MemoryRouter>,
);

describe('Privacy', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockImpressumUrl(null);
    });
    // D-16 splits this page in two: the technical description of the stored
    // identifiers is complete and documented here, the legal layer (legal
    // ground, the remaining retention and deletion rules) is a named gap
    // awaiting DPO/owner approval. The IP retention periods are the decided
    // exception (#472: 90 days audit/MCP, one year orders) and are pinned
    // with the IP-disclosure test below.
    it('names every identifier class the checkout abuse defense stores', () => {
        renderPrivacy();

        for (const identifier of [
            'Checkout-Fingerprint-Hash',
            'IP-Risikoschlüssel',
            'Payment-ID',
            'Zahlungsstatus',
            'Sicherheitsprozessor',
        ]) {
            expect(
                screen.getAllByText(new RegExp(identifier)).length,
                `identifier class "${identifier}" is not disclosed in the privacy notice`
            ).toBeGreaterThan(0);
        }
    });

    it('names Mollie as the provider of new online payments and what the portal sends', () => {
        const { container } = renderPrivacy();
        const text = container.textContent ?? '';

        // The provider of a new online payment, named with its legal entity.
        expect(text).toContain('Mollie B.V.');
        // The transmitted data is an exhaustive list, not a vague "payment data".
        for (const sent of [
            'Zahlungsbetrag',
            'Währung',
            'Bestell- und Vorgangsreferenz',
            'gewählte Zahlungsart',
            'Rücksprung-',
            'Webhook-Adresse',
        ]) {
            expect(text, `the Mollie data transfer does not name "${sent}"`).toContain(sent);
        }
        // The two references are named precisely enough that a reader can tell
        // they are identifiers and carry no personal data (review #58, point 9).
        expect(text).toContain('die Kennung der Bestellung');
        expect(text).toContain('die laufende Nummer des Zahlungsversuchs');
        expect(text).toContain('sie enthalten weder Name noch Adresse, Kartendaten oder Rechnungsdaten');
        // The provider-side payment id is stored and disclosed as such.
        expect(text).toContain('die von Mollie vergebene Zahlungs-ID (Payment-ID)');
        expect(text).toContain('Diese Kennung ist eine Zahlungs- und Kontrollinformation, keine Kartendaten');
        // The customer leaves the portal, so no card or billing data is forwarded.
        expect(text).toContain('gehostete Checkout-Seite');
        expect(text).toContain('nicht über das Portal an Mollie übermittelt');
        // paybybank/eps are approved at the customer's bank.
        expect(text).toContain('erfolgt die Freigabe bei der Bank des Kunden');
        // Mollie is the only payment provider; no other provider is named.
        expect(text).not.toMatch(/Stripe/i);
    });

    it('states how the defense stores, derives and bounds its signals', () => {
        const { container } = renderPrivacy();
        const text = container.textContent ?? '';

        // The IP risk key is a keyed one-way hash; the limiter never sees a raw IP.
        expect(text).toContain('schlüsselabhängiger, nicht umkehrbarer Hash');
        // Payments before the switch are described in the past tense and without
        // any further data transfer.
        expect(text).toContain('vor der Umstellung auf Mollie');
        expect(text).toContain('keine Daten mehr übermittelt');
        // Every payment attempt is disclosed with its bounded counter and its
        // provider status, processed once per provider payment id.
        expect(text).toContain('die laufende Nummer des Versuchs');
        expect(text).toContain('Die Anzahl der Versuche je Bestellung ist begrenzt');
        expect(text).toContain('den von Mollie gemeldeten Zahlungsstatus');
        // The checkout fingerprint is server-derived and not cross-site tracking.
        expect(text).toContain('serverseitig aus dem kanonisierten Checkout-Kontext');
        expect(text).toContain('kein Browser-Fingerprint');
        // The account-age/attempt gates read the account creation date and the
        // user ID; that was undocumented before and is the reason a reader can
        // connect the quota with its own account.
        expect(text).toContain('das Erstellungsdatum Ihres Portalkontos');
        // Neither provider payload nor card data is kept in the portal.
        expect(text).toContain('keinen vollständigen Zahlungsdatensatz des Anbieters');
        // The checkout session entry is bound to the signed-in account.
        expect(text).toContain('Der Eintrag ist dem angemeldeten Portalkonto zugeordnet');
        // Neither token, nor Siteverify response, nor the outcome is kept.
        expect(text).toContain('Prüfergebnis selbst werden im Portal gespeichert');
    });

    it('discloses stored IP addresses with their decided retention periods, local browser storage and image data', () => {
        const { container } = renderPrivacy();
        const text = container.textContent ?? '';

        // The authentication cookie is no longer described as a JWT.
        expect(text).not.toContain('JWT');
        // IP addresses are stored with orders, in the contract audit log and
        // in MCP access logs. Their retention is the owner decision of #472:
        // order IPs are anonymised after one year, audit/MCP/FTP IPs (including
        // a token's last-used IP) after 90 days.
        expect(text).toContain('mit der Bestellung');
        expect(text).toContain('Protokollen zum Vertragsabschluss');
        expect(text).toContain('Maschinenschnittstelle (MCP)');
        expect(text).toContain('FTP-Passwort-Zurücksetzungen');
        expect(text).toContain('wird nach einem Jahr anonymisiert (gelöscht)');
        expect(text).toContain('werden nach 90 Tagen anonymisiert (gelöscht)');
        expect(text).toContain('zuletzt gespeicherten IP-Adresse eines MCP-Zugangsschlüssels');
        expect(text).not.toContain('noch in Klärung');
        // Cart and manual-invoice drafts live only in the browser.
        expect(text).toContain('localStorage');
        expect(text).toContain('Entwürfe für manuell erstellte Rechnungen');
        expect(text).toContain('ausschließlich auf Ihrem Gerät');
        // Identity documents, model photos and AI image processing exist.
        expect(text).toContain('Ausweisdokumente');
        expect(text).toContain('Modellfotos');
        expect(text).toContain('KI-Funktionen');
        // Minor models: guardian name/e-mail and the explicit consent
        // declaration are kept with the birthdate in the encrypted
        // registration record as consent evidence (no retention period stated).
        expect(text).toContain('minderjährigen Modellen');
        expect(text).toContain('zum Nachweis der Einwilligung');
        expect(text).toContain('Name und E-Mail-Adresse der Sorgeberechtigten');
        expect(text).toContain('ausdrückliche Einwilligungserklärung');
        expect(text).toContain('zusammen mit dem Geburtsdatum');
        expect(text).toContain('verschlüsselten Registrierungsdatensatz');
    });

    it('keeps the legal layer a named gap instead of inventing it', () => {
        const { container } = renderPrivacy();
        const text = container.textContent ?? '';

        expect(text).toContain('sind noch nicht abschließend festgelegt');
        expect(text).toContain('der Betreiber teilt sie Ihnen auf Anfrage');
        // The IP retention periods are decided (#472) and pinned by the
        // IP-disclosure test above; every other retention period and any
        // cited DSGVO article are still owner/DPO decisions this page must
        // not invent on its own.
        expect(text).not.toMatch(/(Art\.|§)\s*\d+\s*DSGVO/);
    });

    // RT-01/RT-13(a): the footer Impressum link must never lead to rendered
    // placeholder data — it points at the configured external Impressum, or
    // at the internal route whose component redirects there. Since RT-14 the
    // page links the Impressum twice (section 6 and the bottom footer nav),
    // so the assertion covers every link carrying that name.
    it('links the footer Impressum entry to the configured external URL', () => {
        mockImpressumUrl('https://reisinger.pictures/impressum/');

        renderPrivacy();

        const links = screen.getAllByRole('link', { name: 'Impressum' });
        expect(links.length).toBeGreaterThanOrEqual(2);
        links.forEach((link) => expect(link)
            .toHaveAttribute('href', 'https://reisinger.pictures/impressum/'));
    });

    it('falls back to the internal /impressum route when no external URL is configured', () => {
        const { container } = renderPrivacy();

        screen.getAllByRole('link', { name: 'Impressum' })
            .forEach((link) => expect(link).toHaveAttribute('href', '/impressum'));
        expect(container.textContent ?? '').not.toMatch(/\[[^\]]+\]/);
    });

    // RT-05/RT-06/RT-08/RT-09: Stand date under the heading, own document
    // title, back link, print offer and the narrowed reading width.
    it('shows Stand date, page title, back link and print button at readable width (RT-05/06/08/09)', () => {
        const { container } = renderPrivacy();

        expect(document.title).toContain('Datenschutzerklärung');
        expect(screen.getByText('Stand: 10.12.2026')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Zur Startseite' })).toHaveAttribute('href', '/');
        expect(screen.getByRole('button', { name: /Seite drucken/ })).toHaveClass('min-h-11');

        const frame = container.querySelector('div.max-w-3xl');
        expect(frame).not.toBeNull();
        expect(frame).toHaveClass('p-4', 'sm:p-8', 'max-w-3xl');
        expect(container.querySelector('.prose')).not.toHaveClass('max-w-none');
    });

    // RT-14: the Turnstile jargon is glossed in plain language and the page
    // ends with the same legal footer nav as the other legal pages.
    it('explains the Turnstile identifiers in plain language and links the legal pages at the bottom (RT-14)', () => {
        renderPrivacy();

        expect(screen.getByText(/die Prüfung des Tokens durch Cloudflare/)).toBeInTheDocument();
        expect(screen.getByText(/eine Kennung, mit der der Vorgang Ihrem Checkout zugeordnet wird/)).toBeInTheDocument();
        expect(screen.getByText(/die freigegebene Adresse dieses Portals/)).toBeInTheDocument();
        expect(screen.getByText(/Ihre IP-Adresse/)).toBeInTheDocument();
        expect(screen.getByText(/den einheitlich aufbereiteten Angaben Ihres Checkout-Vorgangs/)).toBeInTheDocument();

        expect(screen.getByRole('link', { name: 'Widerrufsbelehrung' })).toHaveAttribute('href', '/widerruf');
        expect(screen.getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toHaveAttribute('href', '/license-terms');
    });
});
