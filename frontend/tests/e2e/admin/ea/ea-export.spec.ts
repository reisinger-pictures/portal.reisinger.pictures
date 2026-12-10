import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #317/#320, D-135 — Die Auswertungen verlinken die zwei Jahres-Export-
 * Endpunkte (`scope=signed` und `scope=all`). Die Monatsübersicht bietet
 * dagegen genau EINEN Einstieg: Solange der Monat nicht abgeschlossen ist
 * oder keine lesbare signierte PDF vorliegt, den Knopf „Monat signieren";
 * danach den Link „Signiertes PDF herunterladen". Der Upload schließt den
 * Monat automatisch (D-135), der Download braucht zusätzlich die lesbaren
 * Bytes. Der Alles-ZIP-Link bleibt immer sichtbar. Der serverseitige
 * 409-Vertrag ohne Fallback bleibt unverändert.
 *
 * Navigation rein über die SPA (Login → Sidebar → Tab), ohne `page.goto`.
 * Alle Locators sind auf `<main>` gescoped (D-10); die Monatslinks werden
 * zusätzlich auf die Monatsübersicht, die Jahreslinks auf die Auswertungen
 * eingegrenzt, damit die doppelte Beschriftung „Alles als ZIP herunterladen"
 * eindeutig bleibt.
 */
test.describe('EAR Export — Download-Links (#317/#320)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openEa(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await expect(page.getByRole('tablist')).toBeVisible({timeout: 30_000});
        return page.getByRole('main');
    }

    async function selectedYear(page: Page): Promise<string> {
        return page.getByRole('combobox', {name: 'Jahr', exact: true}).inputValue();
    }

    async function monthOverview(main: Locator): Promise<Locator> {
        const overview = main.locator('section').filter({hasText: 'Monatsübersicht'});
        await expect(overview).toBeVisible();
        return overview;
    }

    test('Monatsübersicht bietet ohne signierte Fassung den Signier-Knopf statt des Download-Links',
        {tag: ['@feature:ea-export']}, async ({page}) => {
            const main = await openEa(page);
            await expect(page).toHaveURL(/[?&]jahr=\d{4}(?:&|$)/);
            await expect(page).toHaveURL(/[?&]monat=\d{1,2}(?:&|$)/);

            const year = await selectedYear(page);
            const month = new URL(page.url()).searchParams.get('monat');
            expect(month).not.toBeNull();

            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            const stateResponse = await page.request.get(
                `/api/management/ea/month?year=${year}&month=${month}`, {headers});
            expect(stateResponse.ok()).toBeTruthy();
            const state = await stateResponse.json() as {
                report: {status: string};
                signature: {signed_pdf: boolean};
            };
            expect(state.report.status).not.toBe('closed');
            expect(state.signature.signed_pdf).toBe(false);

            const overview = await monthOverview(main);

            await expect(overview.getByRole('button', {name: 'Monat signieren'})).toBeEnabled();
            await expect(overview.getByRole('link', {name: 'Signiertes PDF herunterladen'})).toHaveCount(0);

            const all = overview.getByRole('link', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toBeVisible();
            await expect(all).toHaveAttribute(
                'href', `/api/management/ea/export/month?year=${year}&month=${month}&scope=all`);
            await expect(all).not.toHaveAttribute('target');
        });

    test('Auswertungen verlinken Jahres-PDF, signiertes Jahres-PDF und Alles-ZIP',
        {tag: ['@feature:ea-export']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Auswertungen', exact: true}).click();

            const analytics = main.getByRole('heading', {name: 'Auswertungen', exact: true})
                .locator('xpath=../..');
            await expect(analytics).toBeVisible({timeout: 30_000});
            const year = await selectedYear(page);

            // #384: die Jahresübersicht ist ein Knopf, der zuerst die
            // Abschlussvorbereitung aufruft; der Download folgt im selben Klick.
            const annual = analytics.getByRole('button', {name: 'Jahresübersicht als PDF'});
            await expect(annual).toBeVisible();
            await expect(annual).toHaveAttribute('type', 'button');

            const signed = analytics.getByRole('link', {name: 'Signiertes Jahres-PDF herunterladen'});
            await expect(signed).toHaveAttribute(
                'href', `/api/management/ea/export/year?year=${year}&scope=signed`);
            await expect(signed).not.toHaveAttribute('target');

            const all = analytics.getByRole('link', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toHaveAttribute(
                'href', `/api/management/ea/export/year?year=${year}&scope=all`);
            await expect(all).not.toHaveAttribute('target');

            // Die Monatsaktionen bleiben im selben <main> sichtbar, zeigen aber
            // weiterhin auf den Monats-Endpunkt und nicht auf den Jahres-Endpunkt.
            // Der Alles-ZIP-Link ist unabhängig vom Signaturstatus immer da.
            const monthAll = (await monthOverview(main))
                .getByRole('link', {name: 'Alles als ZIP herunterladen'});
            await expect(monthAll).toHaveAttribute(
                'href', new RegExp(`/export/month\\?year=${year}&month=\\d{1,2}&scope=all$`));
        });

    test('nach dem Signieren bietet die Monatsübersicht den Download statt des Signier-Knopfs',
        {tag: ['@feature:ea-export']}, async ({page}) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            // Eigenes, pro Lauf eindeutiges Buchungsjahr; der Ablauf schreibt eine
            // signierte Monatsfassung in den isolierten Brand dieses Tests.
            const year = 3600 + (Math.floor(Date.now() / 1000) % 200);
            const month = 11;
            const receiptNo = `E2E-EXPORT-${Date.now()}-${Math.random()}`;

            const entry = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year, month, day: 4, direction: 'expense', kind_type: 'Software',
                    category: 'Software', business_share: 100, amount_cents: 10000,
                    receipt_no: receiptNo, description: 'E2E Export nach Signatur',
                },
            });
            expect(entry.status(), await entry.text()).toBe(201);

            const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
            const receipt = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {
                        name: `${receiptNo}.png`,
                        mimeType: 'image/png',
                        buffer: Buffer.concat([Buffer.from(png, 'base64'), Buffer.from(`\nnonce-${receiptNo}`)]),
                    },
                    year: String(year),
                    month: String(month),
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(receipt.status());

            // Der dokumentierte Weg: Monatsbericht als Korrektur-PDF, extern
            // signieren (Testroute mit echter PAdES-Signatur), signierte
            // Fassung hochladen. D-135: der Upload schließt den Monat
            // automatisch; `signature.signed_pdf` belegt die lesbaren Bytes.
            const correction = await page.request.post('/api/management/ea/documents/corrections', {
                headers,
                data: {kind: 'monthly', year, month},
            });
            expect(correction.status(), await correction.text()).toBe(201);
            const documentId = ((await correction.json()) as {document: {id: number}}).document.id;

            const signedResponse = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
            expect(signedResponse.status()).toBe(200);
            const signedUpload = await page.request.post(`/api/management/ea/documents/${documentId}/signed`, {
                headers,
                multipart: {
                    file: {name: 'signiert.pdf', mimeType: 'application/pdf', buffer: await signedResponse.body()},
                },
            });
            expect(signedUpload.status(), await signedUpload.text()).toBe(200);

            const monthResponse = await page.request.get(
                `/api/management/ea/month?year=${year}&month=${month}`, {headers});
            expect(monthResponse.ok()).toBeTruthy();
            const monthState = await monthResponse.json() as {
                report: {status: string};
                signature: {signed_pdf: boolean};
            };
            expect(monthState.report.status).toBe('closed');
            expect(monthState.signature.signed_pdf).toBe(true);

            // Ansicht erst nach dem Upload öffnen: keine SWR-Antwort von vor der
            // Signatur im Cache, die den alten Zustand weiterhin anzeigen würde.
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            const main = page.getByRole('main');
            const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
            await expect(yearSelect.locator(`option[value="${year}"]`)).toHaveCount(1, {timeout: 20_000});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
            const rail = page.getByRole('complementary', {name: 'Monate'});
            const toggle = rail.getByTestId('ea-months-toggle');
            if (await toggle.isVisible()) await toggle.click();
            await rail.getByTestId(`ea-month-option-${month}`).click();

            const overview = await monthOverview(main);
            const signed = overview.getByRole('link', {name: 'Signiertes PDF herunterladen'});
            await expect(signed).toBeVisible();
            await expect(signed).toHaveAttribute(
                'href', `/api/management/ea/export/month?year=${year}&month=${month}&scope=signed`);
            await expect(signed).not.toHaveAttribute('target');
            await expect(overview.getByRole('button', {name: 'Monat signieren'})).toHaveCount(0);
            await expect(overview.getByRole('link', {name: 'Alles als ZIP herunterladen'})).toBeVisible();
        });
});
