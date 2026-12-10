import { test, expect, type Locator, type Page, type Request } from '@playwright/test';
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
 * Bytes. Der Alles-ZIP-Knopf bleibt immer sichtbar und ruft zuerst die
 * Abschlussvorbereitung auf (`POST /ea/closing-preparation`), dann erst den
 * `scope=all`-Download (#392-F1) — ein reiner Link ist er nicht mehr. Der
 * signierte Download bleibt dagegen ein unveränderter Link ohne Vorbereitung.
 * Der serverseitige 409-Vertrag ohne Fallback bleibt unverändert.
 *
 * Navigation über die SPA (Login → Sidebar → Tab); der Dezember-Lesefall
 * springt zusätzlich per Deep-Link direkt in den Monat (`?monat=12`).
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
        {tag: ['@feature:ea-export'], lock: ['ea-month-2026-12', 'ea-number-series-2026']}, async ({page}) => {
            await openEa(page);
            // Der Dezember ist der exklusive Schreibmonat der
            // Irreversibilitäts-Suite; dieser Fall liest ihn nur (offen, ohne
            // signierte Fassung) und hält denselben Lock (#432).
            const readYear = 2026;
            const readMonth = 12;
            await page.goto(`/steuern?bereich=monat&jahr=${readYear}&monat=${readMonth}`);
            const main = page.getByRole('main');
            await expect(page).toHaveURL(new RegExp(`[?&]jahr=${readYear}(?:&|$)`));
            await expect(page).toHaveURL(new RegExp(`[?&]monat=${readMonth}(?:&|$)`));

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

            // #392-F1: das Monats-ZIP ist ein Knopf — erst die Vorbereitung,
            // dann der Download. Die Reihenfolge der Browser-Requests ist der
            // Nachweis (Muster wie in ea-closing-preparation.spec.ts).
            const all = overview.getByRole('button', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toBeVisible();
            await expect(all).toHaveAttribute('type', 'button');

            const order: string[] = [];
            const watch = (request: Request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    order.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/export/month') {
                    order.push('zip');
                }
            };
            page.on('request', watch);
            const prepared = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            const zipped = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/export/month'
                    && url.searchParams.get('scope') === 'all';
            });

            await all.click();

            const preparation = await prepared;
            expect(preparation.status(), await preparation.text()).toBe(200);
            const preparationBody = await preparation.json() as {year: number; month: number | null};
            expect(preparationBody.year).toBe(Number(year));
            expect(preparationBody.month).toBe(Number(month));
            await zipped;
            page.off('request', watch);
            expect(order).toEqual(['prepare', 'zip']);
        });

    test('Auswertungen verlinken Jahres-PDF, signiertes Jahres-PDF und Alles-ZIP',
        {tag: ['@feature:ea-export'], lock: ['ea-month-2026-12', 'ea-number-series-2026']}, async ({page}) => {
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

            // MS-10: kein href-Link mehr — ein Knopf. Ohne signierte Fassung
            // erscheint die deutsche Servermeldung in der Auswertung statt
            // einer Navigation auf die Fehlerseite; mit Fassung lädt die
            // Datei herunter. Welcher Zustand vorliegt, entscheidet die
            // geteilte E2E-Datenbank, daher beide Ausgänge akzeptieren.
            const signed = analytics.getByRole('button', {name: 'Signiertes Jahres-PDF herunterladen'});
            await expect(signed).toBeVisible();
            await expect(signed).toHaveAttribute('type', 'button');
            await expect(signed).not.toHaveAttribute('href');
            const signedDownload = page.waitForEvent('download', {timeout: 15_000})
                .then((download) => ({kind: 'download' as const, download}));
            const signedOutcome = signed.click().then(async () => Promise.race([
                signedDownload,
                analytics.getByTestId('ea-export-year-signed-error')
                    .waitFor({timeout: 15_000}).then(() => ({kind: 'error' as const})),
            ]));
            const signedResult = await signedOutcome;
            if (signedResult.kind === 'error') {
                await expect(analytics.getByTestId('ea-export-year-signed-error'))
                    .toContainText('signierte PDF');
            } else {
                expect(signedResult.download.suggestedFilename()).toBe(`Jahresbericht-${year}.pdf`);
            }

            // #392-F1: auch das Jahres-ZIP ist ein Knopf — erst die Jahres-
            // vorbereitung, dann der Download (Reihenfolge wie oben nachweisen).
            const all = analytics.getByRole('button', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toBeVisible();
            await expect(all).toHaveAttribute('type', 'button');

            const yearOrder: string[] = [];
            const watchYear = (request: Request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    yearOrder.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/export/year') {
                    yearOrder.push('zip');
                }
            };
            page.on('request', watchYear);
            const yearPrepared = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            const yearZipped = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/export/year'
                    && url.searchParams.get('scope') === 'all';
            });

            await all.click();

            const yearPreparation = await yearPrepared;
            expect(yearPreparation.status(), await yearPreparation.text()).toBe(200);
            const yearPreparationBody = await yearPreparation.json() as {year: number; month: number | null};
            expect(yearPreparationBody.year).toBe(Number(year));
            expect(yearPreparationBody.month).toBeNull();
            await yearZipped;
            page.off('request', watchYear);
            expect(yearOrder).toEqual(['prepare', 'zip']);

            // Die Monatsaktionen bleiben im selben <main> sichtbar; der
            // Monats-ZIP-Knopf bereitet weiterhin den Monat vor (nicht das
            // Jahr) und ist unabhängig vom Signaturstatus immer da.
            const monthAll = (await monthOverview(main))
                .getByRole('button', {name: 'Alles als ZIP herunterladen'});
            await expect(monthAll).toBeVisible();

            const monthOrder: string[] = [];
            const watchMonth = (request: Request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    monthOrder.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/export/month') {
                    monthOrder.push('zip');
                }
            };
            page.on('request', watchMonth);
            const monthPrepared = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            const monthZipped = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/export/month'
                    && url.searchParams.get('year') === year
                    && url.searchParams.get('scope') === 'all';
            });

            await monthAll.click();

            const monthPreparation = await monthPrepared;
            expect(monthPreparation.status(), await monthPreparation.text()).toBe(200);
            const monthPreparationBody = await monthPreparation.json() as {year: number; month: number | null};
            expect(monthPreparationBody.year).toBe(Number(year));
            expect(monthPreparationBody.month).toBeGreaterThanOrEqual(1);
            expect(monthPreparationBody.month).toBeLessThanOrEqual(12);
            await monthZipped;
            page.off('request', watchMonth);
            expect(monthOrder).toEqual(['prepare', 'zip']);
        });

    test('nach dem Signieren bietet die Monatsübersicht den Download statt des Signier-Knopfs',
        {tag: ['@feature:ea-export'], lock: ['ea-month-2026-11', 'ea-month-2026-12', 'ea-number-series-2026']}, async ({page}) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            // Seit #404 kein Fiktivjahr: Buchungsjahr 2026, November exklusiv
            // hier (die belegte Buchung wird am Ende gelöscht; die Signatur
            // bleibt, stört aber weder die Umsatz- noch die Smoke-Spec, die
            // den November danach nur über Summen lesen).
            const year = 2026;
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
            const fixtureEntryId = (await entry.json() as {entry: {id: number}}).entry.id;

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

            // #392-F1: auch nach der Signatur bleibt das ZIP ein Knopf, der
            // zuerst den (signierten) Monat vorbereitet und dann lädt.
            const all = overview.getByRole('button', {name: 'Alles als ZIP herunterladen'});
            await expect(all).toBeVisible();

            const order: string[] = [];
            const watch = (request: Request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    order.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/export/month') {
                    order.push('zip');
                }
            };
            page.on('request', watch);
            const prepared = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            const zipped = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/export/month'
                    && url.searchParams.get('year') === String(year)
                    && url.searchParams.get('month') === String(month)
                    && url.searchParams.get('scope') === 'all';
            });

            await all.click();

            const preparation = await prepared;
            expect(preparation.status(), await preparation.text()).toBe(200);
            const preparationBody = await preparation.json() as {year: number; month: number | null};
            expect(preparationBody.year).toBe(year);
            expect(preparationBody.month).toBe(month);
            await zipped;
            page.off('request', watch);
            expect(order).toEqual(['prepare', 'zip']);

            // Die November-Buchung geht wieder (im signierten Monat als
            // Dirty-Schreibung erlaubt), damit der Smoke-Spec danach seine
            // Monatssumme exakt auf der eigenen Buchung prüfen kann.
            const removed = await page.request.delete(`/api/management/ea/entries/${fixtureEntryId}`, {headers});
            expect(removed.ok(), `Export-Fixture-Buchung nicht entfernt: ${await removed.text()}`).toBe(true);
        });
});
