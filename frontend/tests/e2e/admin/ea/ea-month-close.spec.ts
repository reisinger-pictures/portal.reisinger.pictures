import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { resetEaMonth } from '../../helpers/EaMonthResetHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';

/**
 * D-124 (#94) — der echte Monatsabschluss tritt nach dem Upload der signierten
 * Monatsfassung ein. D-135 lässt den Upload selbst schließen; der separate
 * Bestätigungsdialog entfällt auf diesem Pfad.
 *
 * D-136 (#321): danach macht jede steuerlich relevante Änderung den Monat
 * automatisch dirty (`status='open'`, `dirty=true`, `closed_at=null`,
 * `signature.required='correction'`). Es gibt keinen Wiederöffnungs-Endpunkt;
 * die historisch signierte PDF bleibt downloadbar und die signierte
 * Berichtigung schließt den Monat erneut. Der Test erzeugt den Dirty-Zustand
 * deshalb über eine echte Buchung und prüft ihn an der API sowie an der
 * persistenten UI-Meldung.
 *
 * Die Spezifikation setzt ihren Monat selbst auf: der Februar 2026 ist
 * exklusiv für diesen Spec (und die davor laufende Abschlussvorbereitung,
 * die ihre Buchung wieder löscht und nichts signiert). Seit #404 lässt die
 * API Zukunftsbuchungen scheitern, ein Fiktivjahr trägt deshalb nichts mehr;
 * der Februar ist kein Quartalsmonat (SV-9225) und vor ihm schreibt kein
 * anderer Spec unbelegte Buchungen (die Entnahme-Automatik trifft den
 * Januar, Ausscheidung/Wortlaut den Juni). Der Ablauf ist der dokumentierte
 * Weg: Buchung mit Beleg → Monatsbericht als Korrektur-PDF → extern
 * signieren (Testroute, echte PAdES-Signatur) → signierte Fassung hochladen.
 *
 * Ohne die signierte Fassung bleibt der Abschluss gesperrt und nennt den Grund
 * auf Deutsch; die API bleibt die harte Grenze. Alle Ansichts-Lokatoren sind
 * auf `<main>` beschränkt (D-10).
 */
test.describe('EAR Monat — Abschluss nach der signierten Fassung (D-124/D-136)', {lock: 'ea-month-2026-02'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    // Desktop-Spezifikation: der Ablauf schreibt einen Monat brandweit fest;
    // ein zweiter Projektlauf würde denselben, dann gesperrten Monat treffen.
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Monatsabschluss wird nur einmal geprüft');

    // Buchbares Jahr 2026 (#404 sperrt Zukunftsjahre); der Februar ist hier
    // exklusiv, damit kein früherer Lauf den abgeschlossenen Monat sperrt.
    const year = 2026;
    // Kein Quartalsmonat: sonst blockiert zusätzlich der SV-9225-Check (D-118).
    const month = 2;

    test.beforeEach(async ({request}) => {
        // #432: the month is irreversible server state. The reset removes this
        // brand's February booking/receipt/report/signature before every run,
        // so the spec does not depend on a fresh database or a previous run
        // (the state shard job still owns its own database).
        await resetEaMonth(request, {'Accept': 'application/json'}, year, month);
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
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));
        // Die Monatskarten sind der Selektor; auf schmalen Viewports zuerst öffnen.
        const toggle = page.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await page.getByTestId(`ea-month-option-${month}`).click();
        await expect(main.getByRole('heading', { name: 'Monatsabschluss', exact: true })).toBeVisible();
    }

    /** D-136: der persistierte Zustand steht in `GET /ea/month`. */
    async function monthState(page: Page, headers: Record<string, string>) {
        const report = await page.request.get(
            `/api/management/ea/month?year=${year}&month=${month}`, {headers});
        expect(report.ok()).toBe(true);
        return await report.json() as {
            report: {status: string; dirty?: boolean; closed_at: string | null};
            signature: {signed_pdf: boolean; required?: 'initial' | 'correction' | null};
        };
    }

    /** Ein PNG mit eigenem Nonce; die Bytes sind pro Lauf eindeutig. */
    function pngBytes(): Buffer {
        const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
        return Buffer.concat([Buffer.from(png, 'base64'), Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
    }

    test('sperrt den Abschluss ohne signierte Fassung, gibt ihn nach dem Upload frei und markiert danach jede Änderung dirty',
        {tag: ['@feature:ea-month-close']}, async ({page}) => {
        // --- Setup über dieselbe Browser-Sitzung (Cookie + CSRF) -------------
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        const receiptNo = `E2E-CLOSE-${Date.now()}`;

        const entry = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: year,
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
                year: String(year),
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
            data: {kind: 'monthly', year: year, month},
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

        // --- Abgeschlossen: der Upload selbst hat den Monat geschlossen -----
        // D-135 ersetzt den separaten Bestätigungsschritt. Der Upload lief
        // out-of-band über `page.request` und hat damit kein `revalidateEa()`
        // ausgelöst; der harte Reload leert den SWR-Cache und die Ansicht
        // stellt Tab, Jahr und Monat aus der URL wieder her. Kein `page.goto`:
        // ein SPA-Navigationsziel würde den Cache nicht zurücksetzen.
        await page.reload();
        await expect(page.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        await expect(page.getByRole('combobox', {name: 'Jahr', exact: true}))
            .toHaveValue(String(year));

        await expect(main.getByTestId('ea-month-close')).toHaveCount(0);
        await expect(main.getByTestId('ea-month-close-blocked')).toHaveCount(0);
        await expect(main.getByTestId('ea-month-dirty-notice')).toHaveCount(0);
        // `closeMessage` ist lokal und verschwindet beim Reload; der
        // persistente Status ist die belastbare UI-Evidenz.
        await expect(main.getByText(/Status: abgeschlossen/)).toBeVisible();

        const closed = await monthState(page, headers);
        expect(closed.report.status).toBe('closed');
        expect(closed.report.dirty).toBe(false);
        expect(closed.report.closed_at).not.toBeNull();
        expect(closed.signature.signed_pdf).toBe(true);
        expect(closed.signature.required).toBeNull();

        // --- D-136: echte steuerlich relevante Änderung im geschlossenen Monat
        // Kein gesonderter Wiederöffnungs-Aufruf: der Schreibvorgang selbst
        // macht den Monat dirty und auditiert die Ursache.
        const afterEntry = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: year,
                month,
                day: 16,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                description: 'E2E Änderung nach Signatur',
                business_share: 100,
                amount_cents: 1290,
                receipt_no: `E2E-CLOSE-DIRTY-${Date.now()}`,
            },
        });
        expect(afterEntry.status()).toBe(201);

        // Der Schreibvorgang lief out-of-band; erst der Reload zeigt den
        // persistierten Dirty-Zustand in der Oberfläche.
        await page.reload();
        await expect(page.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        await expect(main).toContainText('Status: Änderungen nach Signatur');
        await expect(main.getByTestId('ea-month-dirty-notice')).toBeVisible();
        await expect(main.getByTestId('ea-month-sign-correction')).toContainText('Berichtigung signieren');
        await expect(main.getByTestId('ea-month-close')).toHaveCount(0);

        const dirty = await monthState(page, headers);
        expect(dirty.report.status).toBe('open');
        expect(dirty.report.dirty).toBe(true);
        expect(dirty.report.closed_at).toBeNull();
        expect(dirty.signature.required).toBe('correction');
        // Die alte signierte Fassung bleibt als historischer Nachweis lesbar.
        expect(dirty.signature.signed_pdf).toBe(true);
        const historic = await page.request.get(
            `/api/management/ea/documents/${documentId}/signed/download`, {headers});
        expect(historic.status()).toBe(200);
        expect((await historic.body()).subarray(0, 5).toString()).toBe('%PDF-');
    });
});
