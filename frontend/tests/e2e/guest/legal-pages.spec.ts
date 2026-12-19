import { test, expect } from '@playwright/test';
import { SidebarHelper } from '../helpers/SidebarHelper';

test.describe('Rechtliche Seiten (AGB & Widerruf) (G)', () => {
    test('Guest can access /widerruf page', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/widerruf');

        await expect(page.getByRole('main').getByRole('heading', { name: 'Widerrufsbelehrung' })).toBeVisible({ timeout: 10000 });
        // Schlüssel-Inhalte: 14-tägige Frist + Erlöschen bei digitalen Inhalten
        await expect(page.locator('main')).toContainText('vierzehn Tagen');
        await expect(page.locator('main').getByRole('heading', { name: 'Erlöschen des Rücktrittsrechts bei digitalen Inhalten' })).toBeVisible();
        // RT-04: the withdrawal is exercisable via a mailto link to the
        // brand's configured sender address from the real brand-config
        // payload (`from_address`) — strict on purpose: the rp brand always
        // configures one, so a dropped field must fail here, not pass
        // silently via a fallback branch.
        const mailtoLink = page.getByRole('main').locator('a[href^="mailto:"]');
        await expect(mailtoLink).toBeVisible();
        await expect(mailtoLink).toHaveAttribute('href', /^mailto:[^@\s]+@[^@\s]+\.[^@\s]+$/);
    });

    test('Guest can access /license-terms page', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/license-terms');

        await expect(page.getByRole('main').getByRole('heading', { name: 'AGB & Lizenzbedingungen' })).toBeVisible({ timeout: 10000 });
        // Zentrale Rechtsgrundlage für digitale Inhalte (FAGG)
        await expect(page.locator('main')).toContainText('FAGG');
        await expect(page.locator('main')).toContainText('sofortiger Download');
    });

    // RT-01: /impressum redirects to the external Impressum, so the
    // Widerrufsbelehrung is reached from the sidebar instead of that page.
    test('Widerrufsbelehrung is reachable from the sidebar', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/');

        // On mobile the sidebar is a closed drawer; the helper opens it first.
        await new SidebarHelper(page).navigateTo('Widerrufsbelehrung');
        await expect(page).toHaveURL(/\/widerruf$/);
        await expect(page.getByRole('main').getByRole('heading', { name: 'Widerrufsbelehrung' })).toBeVisible({ timeout: 10000 });
    });

    test('Datenschutzerklärung discloses card-testing defenses and processor roles', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/privacy');

        const main = page.getByRole('main');

        await expect(main.getByRole('heading', { name: 'Datenschutzerklärung' })).toBeVisible({ timeout: 10000 });
        await expect(main.getByRole('heading', { name: '1. IP-Adressen und technische Protokolle' })).toBeVisible();
        await expect(main.getByText(/Beim Checkout speichern wir/)).toBeVisible();
        await expect(main.getByText('Für den Checkout-Missbrauchsschutz werden aus der IP-Adresse abgeleitete Risikoschlüssel (IP-Risikoschlüssel) zur Überwachung und Limitierung von Versuchen verwendet. Diese Schlüssel dienen nicht als seitenübergreifendes Browser-Fingerprinting. Webserver-Logs können technisch bedingt IP-Adressen enthalten.', { exact: true })).toBeVisible();
        const ipRetentionParagraph = main.locator('p').filter({
            hasText: 'Die Aufbewahrung der IP-bezogenen Bestell- und Sicherheitsdaten'
        });
        await expect(ipRetentionParagraph).toHaveText(
            'Die Aufbewahrung der IP-bezogenen Bestell- und Sicherheitsdaten richtet sich je nach Datenkategorie nach der geltenden Aufbewahrungsrichtlinie sowie den einschlägigen rechtlichen, steuerlichen und abrechnungsbezogenen Pflichten. Die IP-Risikoschlüssel laufen mit dem jeweiligen konfigurierten Limitierungsfenster ab. Die konkrete Frist und die zugrunde liegende Zuordnung teilt der Betreiber auf Anfrage mit.',
        );

        await expect(main.getByRole('heading', { name: '4. Zahlungsabwicklung und Betrugsprävention' })).toBeVisible();

        // The current provider for new online payments, with what is sent and
        // what is deliberately not sent.
        const mollieParagraph = main.locator('p').filter({
            hasText: 'Für neue Online-Zahlungen ist die Mollie B.V.'
        });
        await expect(mollieParagraph).toBeVisible();
        await expect(mollieParagraph).toContainText('Bestell- und Vorgangsreferenz');
        await expect(mollieParagraph).toContainText('die Kennung der Bestellung');
        await expect(mollieParagraph).toContainText('die laufende Nummer des Zahlungsversuchs');
        await expect(mollieParagraph).toContainText('von Mollie gehostete Checkout-Seite');

        const molliePaymentIdParagraph = main.locator('p').filter({
            hasText: 'Für jede über Mollie abgewickelte Zahlung speichern wir die von Mollie vergebene Zahlungs-ID'
        });
        await expect(molliePaymentIdParagraph).toBeVisible();
        await expect(molliePaymentIdParagraph).toContainText('keine Kartendaten');

        const paymentAttemptParagraph = main.locator('p').filter({
            hasText: 'Für jeden Online-Zahlungsversuch speichern wir zusätzlich die laufende Nummer des Versuchs'
        });
        await expect(paymentAttemptParagraph).toBeVisible();
        await expect(paymentAttemptParagraph).toContainText('den von Mollie gemeldeten Zahlungsstatus');
        await expect(paymentAttemptParagraph).toContainText('Die Anzahl der Versuche je Bestellung ist begrenzt');

        const checkoutFingerprintParagraph = main.locator('p').filter({
            hasText: 'Für jede Bestellung speichern wir außerdem eine Zuordnung aus einem Checkout-Fingerprint-Hash'
        });
        await expect(checkoutFingerprintParagraph).toBeVisible();
        await expect(checkoutFingerprintParagraph).toContainText('kein Browser-Fingerprint');

        const checkoutSessionParagraph = main.locator('p').filter({
            hasText: 'Für die Wiederaufnahme eines Checkout-Vorgangs speichert Ihr Browser'
        });
        await expect(checkoutSessionParagraph).toBeVisible();
        await expect(checkoutSessionParagraph).toContainText('Sitzungsspeicher');

        // No other payment provider is named anywhere on the page.
        await expect(main).not.toContainText('Stripe');

        await expect(main.getByRole('heading', { name: '5. Cloudflare Turnstile' })).toBeVisible();
        await expect(main.getByText(/Sicherheitsprozessor/)).toBeVisible();
        await expect(main.getByText(/Action "checkout"/)).toBeVisible();
        await expect(main.getByText(/Hostname/)).toBeVisible();
        await expect(main.getByText(/Remote-IP/)).toBeVisible();

        await expect(main.getByRole('heading', { name: '6. Ihre Rechte' })).toBeVisible();
        await expect(main.getByRole('link', { name: 'Impressum' }).first()).toBeVisible();
        await expect(main).not.toContainText('nach wenigen Tagen');
        await expect(main).not.toContainText('unserem berechtigten Interesse');
    });

    // RT-05/RT-08/RT-09: Stand date + own title + back link on legal pages,
    // and printing drops the app shell (sidebar/header).
    test('Legal pages show Stand date, title and back link; print hides the shell', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/widerruf');

        await expect(page).toHaveTitle(/Widerrufsbelehrung/);
        const main = page.getByRole('main');
        await expect(main.getByText('Stand: 12.12.2026')).toBeVisible();
        await expect(main.getByRole('link', { name: 'Zur Startseite' })).toBeVisible();
        await expect(main.getByRole('button', { name: /Seite drucken/ })).toBeVisible();

        await page.emulateMedia({ media: 'print' });
        await expect(page.locator('aside')).toBeHidden();
        await expect(page.locator('header')).toBeHidden();
        await expect(main.getByRole('heading', { name: 'Widerrufsbelehrung' })).toBeVisible();
    });

    // RT-11: unknown routes show the public 404 (not a silent bounce to "/")
    // and the German aliases resolve to the legal pages.
    test('Unknown route shows public 404 and /datenschutz alias resolves', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/diese-seite-gibt-es-nicht');

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Seite nicht gefunden' })).toBeVisible({ timeout: 10000 });
        await expect(main.getByRole('link', { name: 'Datenschutzerklärung' })).toBeVisible();
        await expect(main.getByRole('link', { name: 'AGB & Lizenzbedingungen' })).toBeVisible();

        await page.goto('/datenschutz');
        await expect(page).toHaveURL(/\/privacy$/);
        await expect(page.getByRole('main').getByRole('heading', { name: 'Datenschutzerklärung' })).toBeVisible({ timeout: 10000 });
    });

    test('Guest visiting the cart gets an explanation and a login form', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/cart');

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Warenkorb' })).toBeVisible();
        await expect(main).toContainText('Für den Zugriff auf den Warenkorb müssen Sie sich anmelden.');
        await expect(main.getByRole('heading', { name: 'Anmelden' })).toBeVisible();
        await expect(main.getByLabel('Passwort', { exact: true })).toHaveCount(0);
    });

    test('Mobile guests can see legal links and a login entry without the drawer', { tag: ['@feature:legal', '@mobile'] }, async ({ page }) => {
        test.skip(test.info().project.name !== 'Mobile Chrome', 'Nur im Mobile-Projekt (Geräte-Viewport statt setViewportSize)');
        await page.goto('/');

        const main = page.getByRole('main');
        const legalNavigation = main.getByRole('navigation', { name: 'Weitere rechtliche Informationen:' });
        await expect(legalNavigation).toBeVisible();
        await expect(legalNavigation.getByRole('link', { name: 'Datenschutzerklärung' })).toBeVisible();
        await expect(legalNavigation.getByRole('link', { name: 'Impressum' })).toBeVisible();

        const menuButton = page.getByRole('banner').getByRole('button', { name: 'Menü öffnen' });
        await expect(menuButton).toContainText('Anmelden');
        await menuButton.click();
        await expect(page.getByRole('complementary').getByRole('heading', { name: 'Anmelden' })).toBeVisible();
    });

    // RT-08: the skip link is the first focusable element and targets main.
    test('Skip link targets the main landmark', { tag: ['@feature:legal'] }, async ({ page }) => {
        await page.goto('/widerruf');

        const skipLink = page.getByRole('link', { name: 'Zum Inhalt springen' });
        await expect(skipLink).toHaveAttribute('href', '#main-content');
        await expect(page.getByRole('main')).toHaveAttribute('id', 'main-content');
    });
});
