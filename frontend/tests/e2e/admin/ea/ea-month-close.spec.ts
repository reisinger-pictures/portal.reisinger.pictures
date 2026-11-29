import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';

/**
 * D-124 (#94) — der echte Monatsabschluss tritt nach dem Upload der signierten
 * Monatsfassung ein.
 *
 * Die Spezifikation setzt ihren Monat selbst auf: ein eigenes, pro Lauf
 * eindeutiges Buchungsjahr, damit ein früherer Lauf (der den Monat
 * abgeschlossen hat) den Test nicht sperrt. Der Ablauf ist der dokumentierte
 * Weg: Buchung mit Beleg → Monatsbericht als Berichtigungs-PDF → extern
 * signieren (Testroute, echte PAdES-Signatur) → signierte Fassung hochladen →
 * abschließen.
 *
 * Ohne die signierte Fassung bleibt der Knopf gesperrt und nennt den Grund auf
 * Deutsch; die API bleibt die harte Grenze. Alle Ansichts-Lokatoren sind auf
 * `<main>` beschränkt (D-10); der globale Bestätigungsdialog liegt außerhalb
 * und wird wie in den übrigen Specs über `.modal-global` adressiert.
 */
test.describe('EAR Monat — Abschluss nach der signierten Fassung (D-124)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    // Desktop-Spezifikation: der Ablauf schreibt einen Monat brandweit fest;
    // ein zweiter Projektlauf würde denselben, dann gesperrten Monat treffen.
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Monatsabschluss wird nur einmal geprüft');

    // Jahr außerhalb des aktuellen Buchungsfensters und pro Lauf eindeutig:
    // ein abgeschlossener Monat blockiert Schreibzugriffe, also darf kein
    // zweiter Lauf denselben Monat verwenden.
    const uniqueYear = 2100 + (Math.floor(Date.now() / 1000) % 800);
    // Kein Quartalsmonat: sonst blockiert zusätzlich der SV-9225-Check (D-118).
    const month = 11;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openMonthTab(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Monat', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    async function selectYearAndMonth(page: Page, main: Locator): Promise<void> {
        // Der Jahr-Selector steht im EA-Seitenkopf. `/steuern` rendert
        // `ManagementEaView` ohne `DashboardLayout`, der `<header>` ist also
        // eine echte `banner`-Landmarke. `getByLabel('Jahr', { exact: true })`
        // scheitert trotzdem: der Label-TextContent enthält die Optionstexte
        // (gemessen: Substring 1, exact 0), während der berechnete Name der
        // Combobox exakt „Jahr" ist.
        const yearSelect = page.getByRole('combobox', { name: 'Jahr', exact: true });
        await yearSelect.selectOption(String(uniqueYear));
        await expect(yearSelect).toHaveValue(String(uniqueYear));
        // Die Monatskarten sind der Selektor; auf schmalen Viewports zuerst öffnen.
        const toggle = page.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await page.getByTestId(`ea-month-option-${month}`).click();
        await expect(main.getByRole('heading', { name: 'Monatsabschluss', exact: true })).toBeVisible();
    }

    /** Ein PNG mit eigenem Nonce; die Bytes sind pro Lauf eindeutig. */
    function pngBytes(): Buffer {
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        return Buffer.concat([Buffer.from(png, 'base64'), Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
    }

    test('sperrt den Abschluss ohne signierte Fassung und gibt ihn nach dem Upload frei', {tag: ['@feature:ea-month-close']}, async ({page}) => {
        // --- Setup über dieselbe Browser-Sitzung (Cookie + CSRF) -------------
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        const receiptNo = `E2E-CLOSE-${Date.now()}`;

        const entry = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: uniqueYear,
                month,
                day: 15,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                description: 'E2E Monatsabschluss',
                business_share: 100,
                amount_cents: 1990,
                receipt_no: receiptNo,
            },
        });
        expect(entry.status()).toBe(201);

        const uploaded = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: 'beleg.png', mimeType: 'image/png', buffer: pngBytes()},
                year: String(uniqueYear),
                month: String(month),
                receipt_no: receiptNo,
            },
        });
        expect([200, 201]).toContain(uploaded.status());

        // --- Gesperrter Zustand: der Monat ist noch nicht signiert -----------
        const main = await openMonthTab(page);
        await selectYearAndMonth(page, main);

        const closeButton = main.getByTestId('ea-month-close');
        await expect(closeButton).toBeDisabled();
        const blocked = main.getByTestId('ea-month-close-blocked');
        await expect(blocked).toBeVisible();
        await expect(blocked).toContainText('signierte PDF-Fassung');

        // --- Signierte Fassung: Berichtigungs-PDF, externe Signatur, Upload ---
        const correction = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: {kind: 'monthly', year: uniqueYear, month},
        });
        expect(correction.status()).toBe(201);
        const documentId = (await correction.json() as {document: {id: number}}).document.id;

        const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
        expect(signed.status()).toBe(200);
        const signedBytes = await signed.body();

        const signedUpload = await page.request.post(`/api/management/ea/documents/${documentId}/signed`, {
            headers,
            multipart: {
                file: {name: 'signiert.pdf', mimeType: 'application/pdf', buffer: signedBytes},
            },
        });
        expect(signedUpload.status()).toBe(200);

        // --- Freigegeben: die Ansicht liest den Nachweis neu ein ------------
        // Der Upload lief out-of-band über `page.request` und hat damit kein
        // `revalidateEa()` der Ansicht ausgelöst. Ein Monatswechsel im SPA
        // landet wieder auf demselben SWR-Key (`useEaMonth(year, month)`) und
        // liest innerhalb des Dedupe-Fensters die Antwort von vor dem Upload
        // (`close.allowed: false`, Blocker `SIGNED_PDF`). Der harte Reload
        // leert den Cache; die Ansicht stellt Tab, Jahr und Monat aus der URL
        // wieder her (`ManagementEaView`, `searchParams`). Kein `page.goto`:
        // ein SPA-Navigationsziel würde den Cache nicht zurücksetzen.
        await page.reload();
        await expect(page.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        await expect(page.getByRole('combobox', {name: 'Jahr', exact: true}))
            .toHaveValue(String(uniqueYear));

        await expect(closeButton).toBeEnabled();
        await expect(main.getByTestId('ea-month-close-blocked')).toHaveCount(0);

        const closed = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/management/ea/month/close');

        await closeButton.click();
        // Der globale Bestätigungsdialog liegt außerhalb von <main> (.modal-global).
        await page.locator('.modal-global').getByRole('button', {name: 'Abschließen', exact: true}).click();

        const closedResponse = await closed;
        expect(closedResponse.status()).toBe(200);
        expect((await closedResponse.json() as {report: {status: string}}).report.status).toBe('closed');

        await expect(main.getByTestId('ea-month-reopen')).toBeVisible();
        await expect(main.getByText(/Der Monat ist abgeschlossen/)).toBeVisible();
    });
});
