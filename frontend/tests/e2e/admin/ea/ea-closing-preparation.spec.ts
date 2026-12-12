import {test, expect, type Locator, type Page, type Request} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {browserAuthHeadersFromPage} from '../../helpers/BrowserAuthHeaders';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';

/**
 * #384: Belegnummern entstehen ausschließlich in der Abschlussvorbereitung.
 * Der Monats-PDF-Download im initialen Signatur-Dialog muss daher zuerst den
 * POST /ea/closing-preparation aufrufen; die Nummer der Nutzungseinlage steht
 * danach in der Datenbank und in der heruntergeladenen PDF. Ein Berichtigungs-
 * Download darf denselben POST auslösen — dort liegt die Vorbereitung beim
 * Anlegen der Berichtigung.
 *
 * SPA-Navigation ohne page.goto, alle Ansichts-Locators auf <main> bzw. die
 * Monatsleiste begrenzt (D-10). Das Jahr ist das buchbare Jahr 2026: Kaufdaten
 * in späteren Jahren weist die API inzwischen mit 422 ab, und nur buchbare
 * Jahre sind in der Cockpit-Auswahl enthalten. Der Mai 2026 ist der
 * exklusive Monat dieses Specs in der Zustands-Shard: Der E2E-Brand ist
 * geteilt (der je Test frisch angelegte Benutzer ist kein eigener Brand), und
 * unbelegte Fremdbuchungen im Monat lassen den Monatsbericht mit 422
 * scheitern. Der Februar gehört `ea-month-close.spec.ts`, der Juni den
 * Ausscheidungs- und Wortlaut-Specs; der Januar scheidet wegen der
 * Entnahme-Automatik aus. Die angelegte Buchung wird am Ende gelöscht, damit
 * der Mai für die Zustands-Suite sauber bleibt. Die Monatsansprüche der
 * Shard stehen in `ea-month-ownership.ts` und werden von
 * `e2eMonthOwnership.test.ts` geprüft.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);
const MONTH_NAMES = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

test.describe('EAR Abschlussvorbereitung vor dem PDF-Download (#384)', {lock: ['ea-month-2026-05', 'ea-month-2026-12', 'ea-number-series-2026']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createNutzungseinlage(
        page: Page,
        headers: Record<string, string>,
        name: string,
        year: number,
    ): Promise<{id: number; scope: string}> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                supplier: 'Lieferant',
                purchase_date: `${year}-01-15`,
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 40,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
        return (await response.json() as {asset: {id: number; scope: string}}).asset;
    }

    /** Ein gebuchter Beleg mit Dokument macht den Monat vollständig und wählbar. */
    async function completeMonth(page: Page, headers: Record<string, string>, year: number, month: number): Promise<number> {
        const receipt = `E2E-ABC-${Date.now()}-${Math.random()}`;
        const booked = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 4,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E Abschlussvorbereitung',
            },
        });
        expect(booked.status(), await booked.text()).toBe(201);
        const entryId = (await booked.json() as {entry: {id: number}}).entry.id;

        const bytes = Buffer.concat([PNG, Buffer.from(`\nnonce-${receipt}`)]);
        const uploaded = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.png`, mimeType: 'image/png', buffer: bytes},
                year: String(year),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(uploaded.status());
        return entryId;
    }

    async function openMonth(page: Page, year: number, month: number): Promise<Locator> {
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
        await expect(main.getByRole('heading', {name: `${MONTH_NAMES[month - 1]} ${year}`, exact: true}))
            .toBeVisible();
        return main;
    }

    function neBelegNo(assets: Array<{
        id: number;
        years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>;
    }>, assetId: number, year: number): string | null {
        return assets.find((asset) => asset.id === assetId)?.years
            .find((row) => row.year === year)?.nutzungseinlage_beleg_no ?? null;
    }

    test('vergibt die NE-Nummer vor dem Monats-PDF-Download und weist sie dem Gut zu',
        {tag: ['@regression', '@feature:ea-closing-preparation']}, async ({page}) => {
            const headers = await login(page);
            const year = 2026;
            const month = 5;
            const name = `V384-NE-${Date.now()}`;
            const asset = await createNutzungseinlage(page, headers, name, year);
            expect(asset.scope).toBe('nutzungseinlage');
            const fixtureEntryId = await completeMonth(page, headers, year, month);

            const before = await page.request.get('/api/management/ea/assets', {headers});
            expect(before.ok(), await before.text()).toBe(true);
            expect(neBelegNo(
                (await before.json() as {assets: Array<{
                    id: number;
                    years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>;
                }>}).assets,
                asset.id,
                year,
            )).toBeNull();

            const main = await openMonth(page, year, month);
            await main.getByTestId('ea-month-sign').click();
            const dialog = main.getByRole('dialog', {name: 'Monat signieren'});
            await expect(dialog).toBeVisible();

            // Die Reihenfolge der Browser-Requests ist der Nachweis, dass der
            // POST vor dem GET steht — nicht nur, dass beide stattfinden.
            const order: string[] = [];
            const watch = (request: Request) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    order.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/pdf/month') {
                    order.push('pdf');
                }
            };
            page.on('request', watch);
            const prepared = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            // Die PDF-Antwort ist der harte Nachweis: schlägt der Monatsbericht
            // fehl (z. B. 422 wegen unbelegter Fremdbuchung), erscheint der
            // Erfolgshinweis nie — die Erfolgsmeldung allein würde den Grund
            // verschlucken und nur als Timeout sichtbar werden.
            const pdf = page.waitForResponse((response) =>
                response.request().method() === 'GET'
                && new URL(response.url()).pathname === '/api/management/ea/pdf/month',
                {timeout: 30_000});

            await dialog.getByTestId('ea-monthly-signature-download').click();

            const preparation = await prepared;
            expect(preparation.status(), await preparation.text()).toBe(200);
            const pdfResponse = await pdf;
            expect(pdfResponse.status(), await pdfResponse.text()).toBe(200);
            const preparationBody = await preparation.json() as {
                prepared: {ne: number};
                year: number;
                month: number | null;
            };
            expect(preparationBody.year).toBe(year);
            expect(preparationBody.month).toBe(month);
            expect(preparationBody.prepared.ne).toBeGreaterThanOrEqual(1);
            await expect(dialog.getByTestId('ea-monthly-signature-success'))
                .toContainText('Der aktuelle Monatsbericht wurde heruntergeladen.', {timeout: 20_000});
            page.off('request', watch);
            expect(order).toEqual(['prepare', 'pdf']);

            await expect.poll(async () => {
                const response = await page.request.get('/api/management/ea/assets', {headers});
                if (!response.ok()) return null;
                const body = await response.json() as {assets: Array<{
                    id: number;
                    years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>;
                }>};
                return neBelegNo(body.assets, asset.id, year) ?? '';
            }).toMatch(new RegExp(`^NE-${year}-\\d+$`));

            // Der Mai gehört in der Zustands-Shard diesem Spec: die eigene
            // Buchung geht, das Dokument bleibt als Waisenbeleg zurück und
            // blockiert nichts.
            const removed = await page.request.delete(`/api/management/ea/entries/${fixtureEntryId}`, {headers});
            expect(removed.ok(), `Fixture-Buchung nicht entfernt: ${await removed.text()}`).toBe(true);

            // #466: die jahresweite Vorbereitung erzeugt die beiden
            // Sammelbelege des Jahrs (dieser Spec besitzt die Dezember- und
            // Nummernserien-Sperren). Das eigene Betriebsgut garantiert eine
            // gebuchte AfA-Zeile im `AFS`-Sammelbeleg; der `NES`-Sammelbeleg
            // trägt u. a. die oben nummerierte Nutzungseinlage. In der
            // Dezember-Dokumentenliste tragen beide ihre Beschriftung.
            const business = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name: `V466-AFS-${Date.now()}`,
                    supplier: 'Lieferant',
                    purchase_date: `${year}-01-15`,
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 100,
                    method: 'linear',
                },
            });
            expect(business.status(), await business.text()).toBe(201);
            const yearPreparation = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year},
            });
            expect(yearPreparation.ok(), await yearPreparation.text()).toBe(true);

            // Reload löscht den SWR-Cache (etabliertes Muster der EA-Specs)
            // und den noch offenen Signaturdialog; die Ansicht steht danach
            // bereits auf der EA-Seite — nur den Cockpit-Monat auf Dezember
            // drehen, damit die Liste die per API erzeugten Sammelbelege
            // frisch lädt.
            await page.reload();
            const december = page.getByRole('main');
            const rail = page.getByRole('complementary', {name: 'Monate'});
            await expect(rail).toBeVisible({timeout: 20_000});
            const toggle = rail.getByTestId('ea-months-toggle');
            if (await toggle.isVisible()) await toggle.click();
            await rail.getByTestId('ea-month-option-12').click();
            await expect(december.getByRole('heading', {name: `Dezember ${year}`, exact: true}))
                .toBeVisible({timeout: 20_000});
            await page.getByRole('tab', {name: 'Belege', exact: true}).click();
            await expect(december.getByRole('heading', {name: 'Belege', exact: true}))
                .toBeVisible({timeout: 20_000});
            await expect(december.getByText(/Sammelbeleg · Nutzungseinlagen 2026/))
                .toBeVisible({timeout: 20_000});
            await expect(december.getByText(/Sammelbeleg · Abschreibungen 2026/))
                .toBeVisible({timeout: 20_000});
        });
});
