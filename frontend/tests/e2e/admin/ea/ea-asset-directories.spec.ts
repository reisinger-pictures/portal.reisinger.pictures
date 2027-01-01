import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-85: two asset directories (business/private) plus the combined view, the
 * private Beleg der Nutzungseinlage instead of a journal booking, the idempotent carry-over
 * and receipts attached to the asset master. All assets and the receipt are
 * created through the API — the SPA has no asset dialog.
 *
 * Navigation is SPA-only (sidebar + tabs); all locators are scoped to <main>
 * and the `ea-assets-panel` testid (D-10 in features/e2e-test-strategy.md).
 * Playwright cannot run on the development host (RAM policy), so CI is the
 * gate for this spec.
 */
test.describe('EAR · Anlagenverzeichnisse je Jahr (D-85)', () => {
    // Der Test „Verzeichnisse, Beleg der Nutzungseinlage und Jahrübernahme" legt über
    // „Aus Vorjahr übernehmen" Belege der Nutzungseinlage für alle aktiven Güter des geteilten Brands
    // an — also auch für die Güter, die die übrigen Tests dieser Datei parallel
    // gerade erst erstellen. Im seriellen Modus sieht jeder Test den Zustand,
    // den der vorige hinterlassen hat, statt eines halb übernommenen Brands.
    test.describe.configure({ mode: 'serial' });

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const year = 2026;

    async function login(page: Page) {
        await new AuthHelper(page).login(superAdmin.email);
        // SWR revalidiert nicht beim Fokuswechsel; alle Fixtures müssen daher
        // vor dem Mounten des Panels angelegt werden (Pattern der EUR-Specs).
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openAssets(page: Page) {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Anlagenverzeichnis', exact: true })).toBeVisible();
        return main;
    }

    /** Seit 2026-11-28 sind AV und Nutzungseinlagen zwei eigenständige Tabs. */
    async function openPrivateAssets(page: Page) {
        const main = await openAssets(page);
        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Nutzungseinlagen', exact: true })).toBeVisible();
        return main;
    }

    /**
     * Seit der Tab-Trennung rendert jeder Tab genau ein Verzeichnis; das Panel
     * trägt sein Verzeichnis als `data-scope` (D-10: Scope über <main>).
     */
    function scopePanel(main: Locator, scope: 'business' | 'nutzungseinlage'): Locator {
        return main.locator(`[data-testid="ea-assets-panel"][data-scope="${scope}"]`);
    }

    /**
     * Owner 2026-12-10 (#387): cards only in both directories — the asset's
     * card is its `<article>` at every viewport width.
     */
    function visibleAsset(panel: Locator, name: string): Locator {
        return panel.locator('article:visible').filter({ hasText: name }).first();
    }

    /**
     * #156: a wrapped badge draws outside daisyUI's fixed-height pill and can
     * overlap the next row. jsdom applies no CSS, so the spec reads the box:
     * the pill's scrollHeight must not exceed its height, and the pill must not
     * leave its row/card.
     */
    async function expectStatusBadgesInsideRow(entry: Locator) {
        // Welle A/#385: the private Beleg status is a button, not a badge pill;
        // measure both renderings so neither can spill outside its card.
        const badges = entry.locator(
            '[data-testid="ea-asset-status"] [data-testid="ea-asset-status-badge"], '
            + '[data-testid="ea-asset-status"] [data-testid="ea-asset-status-action"], '
            + '[data-testid="ea-asset-status"] .badge',
        );
        expect(await badges.count()).toBeGreaterThan(0);
        for (let index = 0; index < await badges.count(); index += 1) {
            const box = await badges.nth(index).evaluate((element: HTMLElement) => {
                const row = element.closest('article');
                return {
                    label: element.textContent?.trim() ?? '',
                    clientHeight: element.clientHeight,
                    scrollHeight: element.scrollHeight,
                    bottom: element.getBoundingClientRect().bottom,
                    rowBottom: row?.getBoundingClientRect().bottom ?? Number.POSITIVE_INFINITY,
                };
            });
            expect(box.scrollHeight, `badge "${box.label}" wraps outside its pill`)
                .toBeLessThanOrEqual(box.clientHeight + 1);
            expect(box.bottom, `badge "${box.label}" leaves its row`)
                .toBeLessThanOrEqual(box.rowBottom + 1);
        }
    }

    async function createAsset(page: Page, headers: Record<string, string>, name: string, businessShare: number, year: number, purchaseDate = `${year}-01-15`) {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: purchaseDate,
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: businessShare,
                method: 'linear',
            },
        });
        expect(response.status()).toBe(201);
        return (await response.json() as { asset: { id: number; scope: string } }).asset;
    }

    test('Verzeichnisse, Beleg der Nutzungseinlage und Jahrübernahme', { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
        // Ohne Accept: application/json rendert Laravel 422/401 als HTML; die
        // Mutationen brauchen zusätzlich Origin + XSRF wie die SPA selbst.
        const headers = await login(page);
        const suffix = Date.now();
        const businessName = `V071-Betrieb-${suffix}`;
        const privateName = `V071-Privat-${suffix}`;

        const business = await createAsset(page, headers, businessName, 100, year);
        const privateAsset = await createAsset(page, headers, privateName, 30, year);
        expect(business.scope).toBe('business');
        expect(privateAsset.scope).toBe('nutzungseinlage');

        // #386: „Aus Vorjahr übernehmen" ist nur mit einer Vorjahreszeile im
        // gezeigten Verzeichnis aktiv — dieses Gut (Kauf 2025) liefert sie.
        const previousYearAsset = await createAsset(page, headers, `V071-Vorjahr-${suffix}`, 30, year - 1);
        expect(previousYearAsset.scope).toBe('nutzungseinlage');

        const main = await openAssets(page);
        const businessPanel = scopePanel(main, 'business');
        await expect(businessPanel.getByRole('heading', { name: 'Anlagenverzeichnis' })).toBeVisible();

        // Jedes Verzeichnis zeigt nur seine Güter; der frühere Filter entfällt.
        // Die Listen laden nach den API-Fixtures (20 s wegen paralleler Worker).
        await expect(visibleAsset(businessPanel, businessName)).toBeVisible({ timeout: 20_000 });
        await expect(visibleAsset(businessPanel, privateName)).toHaveCount(0);

        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        const privatePanel = scopePanel(main, 'nutzungseinlage');
        await expect(privatePanel.getByRole('heading', { name: 'Nutzungseinlagen' })).toBeVisible();
        const privateRow = visibleAsset(privatePanel, privateName);
        await expect(privateRow).toBeVisible({ timeout: 20_000 });
        await expect(visibleAsset(privatePanel, businessName)).toHaveCount(0);

        // EUE-055/#384: der Beleg der Nutzungseinlage entsteht automatisch ohne
        // Benutzeraktion; seine Nummer folgt erst mit der Abschlussvorbereitung.
        // Der Button „Beleg der Nutzungseinlage erstellen" ist deshalb nicht mehr gerendert.
        // NE-01: auch nummerlos ist der angelegte Beleg eine Schaltfläche in
        // den Detaildialog — mit zugänglichem Namen ohne implizierte Nummer.
        await expect(privateRow.getByRole('button', { name: /Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung/ }))
            .toBeVisible();
        await expect(privateRow.getByTestId('ea-asset-status-action'))
            .toContainText('Nummer folgt mit der Abschlussvorbereitung');
        await expect(privateRow.getByRole('button', { name: 'Beleg der Nutzungseinlage erstellen' })).toHaveCount(0);

        // #464: the NE card shows the theoretical annual AfA, the stored
        // 30 % beleg amount as the planned 31.12. expense, the private
        // remainder, and the open NE consumption basis (not Restbuchwert).
        await expect(privateRow.getByTestId('ea-asset-annual-depreciation')).toContainText('800,00 €');
        await expect(privateRow.getByTestId('ea-asset-business-share-amount')).toContainText('240,00 €');
        await expect(privateRow.getByTestId('ea-asset-private-share-amount')).toContainText('560,00 €');
        // #464 redo HIGH2: newly created, fully planned but unbooked — the
        // full acquisition cost is still open (planned belege do not consume).
        await expect(privateRow.getByTestId('ea-asset-open-nutzungseinlage')).toContainText('2.400,00 €');
        await expect(privateRow.getByText('Restbuchwert 2026')).toHaveCount(0);

        const planResponse = await page.request.get(`/api/management/ea/assets/${privateAsset.id}/plan`, { headers });
        expect(planResponse.ok(), `asset plan failed: ${await planResponse.text()}`).toBe(true);
        const planBody = await planResponse.json() as {
            asset: { years: Array<{
                year: number;
                book_value_cents: number;
                nutzungseinlage_beleg_no: string | null;
                nutzungseinlage_beleg_cents: number | null;
            }> };
        };
        // D-130: die Nutzungsdauer bestimmt nur die Jahresrate (240000 / 3 =
        // 80000 ct). Der Beleg der Nutzungseinlage ist 30 % davon = 24000 ct je Jahr, und der
        // Plan läuft bis die kumulierten Belege der Nutzungseinlage die 240000 ct Kosten
        // erreicht haben — zehn Jahre ab 2026, Schlussbuchwert 0 ct.
        expect(planBody.asset.years.map((row) => row.year))
            .toEqual([2026, 2027, 2028, 2029, 2030, 2031, 2032, 2033, 2034, 2035]);
        // #384: die Belege sind angelegt (Beträge stehen), ihre Nummern entstehen
        // erst in der Abschlussvorbereitung — vor ihr ist jede Nummer null.
        expect(planBody.asset.years.every((row) => row.nutzungseinlage_beleg_no === null)).toBe(true);
        expect(planBody.asset.years.every((row) => row.nutzungseinlage_beleg_cents === 24000)).toBe(true);
        expect(planBody.asset.years[9]?.book_value_cents).toBe(0);

        // D-85: der Beleg der Nutzungseinlage erzeugt keine Buchung für dieses Anlagegut.
        // Der E2E-Brand enthält weitere Buchungen aus der automatischen
        // Rechnungsübernahme, daher wird nur die eigene Belegnummer geprüft.
        const entriesResponse = await page.request.get(`/api/management/ea/entries?year=${year}`, { headers });
        expect(entriesResponse.ok()).toBe(true);
        const entriesBody = await entriesResponse.json() as { entries: Array<{ receipt_no: string | null }> };
        const ownEntries = entriesBody.entries.filter((entry) =>
            entry.receipt_no?.startsWith(`AV-${privateAsset.id}-`) === true);
        expect(ownEntries).toHaveLength(0);
        await expect(privateRow).not.toHaveText(/Gebucht|Buchung/);

        // Idempotent: der zweite Klick darf nicht fehlschlagen.
        const carryOverResponse = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/assets/carry-over')
            && [200, 201].includes(response.status()));
        await privatePanel.getByRole('button', { name: 'Aus Vorjahr übernehmen' }).click();
        expect((await carryOverResponse).ok()).toBe(true);
        await expect(privatePanel.getByRole('status').filter({ hasText: /übernommen/ })).toBeVisible();

        const tryAgain = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/assets/carry-over'));
        await privatePanel.getByRole('button', { name: 'Aus Vorjahr übernehmen' }).click();
        expect((await tryAgain).ok()).toBe(true);
        await expect(privatePanel.getByRole('status').filter({ hasText: /bereits vollständig übernommen/ })).toBeVisible();
    });

    test('Private Einlage läuft linear über die Nutzungsdauer hinaus (EUE-055)', { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `EUE055-Fortlauf-${Date.now()}`;
        const created = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: '2024-01-15',
                cost_cents: 100000,
                useful_life_years: 2,
                business_share: 25,
                method: 'linear',
            },
        });
        expect(created.status()).toBe(201);
        const asset = (await created.json() as { asset: { id: number; scope: string } }).asset;
        expect(asset.scope).toBe('nutzungseinlage');

        // D-130: die Nutzungsdauer bestimmt nur die Jahresrate (100000 / 2 =
        // 50000 ct). Der Beleg der Nutzungseinlage ist 25 % davon = 12500 ct je Jahr, und der
        // Plan läuft, bis die kumulierten Belege der Nutzungseinlage die 100000 ct Kosten
        // erreicht haben — 8 Jahre ab 2024. 2026 ist damit bereits beim Anlegen
        // vorhanden; ein „Aus Vorjahr übernehmen" wäre obsolete.
        const plan = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, { headers });
        expect(plan.ok()).toBe(true);
        const body = await plan.json() as {
            asset: { years: Array<{
                year: number;
                depreciation_cents: number;
                book_value_cents: number;
                nutzungseinlage_beleg_cents: number | null;
                nutzungseinlage_beleg_no: string | null;
            }> };
        };
        expect(body.asset.years.map((yearRow) => yearRow.year))
            .toEqual([2024, 2025, 2026, 2027, 2028, 2029, 2030, 2031]);
        expect(body.asset.years.every((yearRow) => yearRow.depreciation_cents === 50000)).toBe(true);
        expect(body.asset.years.every((yearRow) => yearRow.nutzungseinlage_beleg_cents === 12500)).toBe(true);
        expect(body.asset.years[7]?.book_value_cents).toBe(0);
        // #384: die Belege sind angelegt, die Nummer folgt erst mit der
        // Abschlussvorbereitung.
        expect(body.asset.years.find((yearRow) => yearRow.year === 2026)?.nutzungseinlage_beleg_no).toBeNull();

        const main = await openPrivateAssets(page);
        const privatePanel = scopePanel(main, 'nutzungseinlage');
        const row = visibleAsset(privatePanel, name);
        await expect(row).toBeVisible({ timeout: 20_000 });
        await expect(row.getByRole('button', { name: /Beleg der Nutzungseinlage · Nummer folgt mit der Abschlussvorbereitung/ }))
            .toBeVisible();
        await expect(row.getByTestId('ea-asset-status-action'))
            .toContainText('Nummer folgt mit der Abschlussvorbereitung');
    });

    /**
     * #153/UX-01: the action cell used to squeeze two one-line labels into a
     * 90 px `grid-cols-2`; daisyUI's `btn` keeps `flex-wrap: nowrap`, so the
     * text drew outside the 20 px wide button on a phone (clientWidth 18 vs
     * scrollWidth 39). jsdom applies no CSS and cannot measure this, so the
     * guard measures the rendered box: a label may not exceed its button, and
     * a phone target must be at least 44 px high.
     */
    test('Aktionen bleiben vollständig lesbar und als Touch-Ziel bedienbar (UX-01)',
        { tag: ['@feature:ea-assets'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `UX01-${Date.now()}`;
            await createAsset(page, headers, name, 100, year);

            const main = await openAssets(page);
            const panel = scopePanel(main, 'business');
            const asset = visibleAsset(panel, name);
            await expect(asset).toBeVisible({ timeout: 20_000 });

            const actions = asset.getByTestId('ea-asset-actions');
            await expect(actions).toBeVisible();
            const buttons = actions.getByRole('button');
            expect(await buttons.count()).toBeGreaterThanOrEqual(3);
            const isMobile = test.info().project.name === 'Mobile Chrome';

            for (let index = 0; index < await buttons.count(); index += 1) {
                const geometry = await buttons.nth(index).evaluate((element: HTMLElement) => ({
                    label: element.textContent?.trim() ?? '',
                    clientWidth: element.clientWidth,
                    scrollWidth: element.scrollWidth,
                    clientHeight: element.clientHeight,
                    scrollHeight: element.scrollHeight,
                    height: element.getBoundingClientRect().height,
                }));
                expect(geometry.clientWidth, `"${geometry.label}" has no measurable width`).toBeGreaterThan(0);
                expect(geometry.scrollWidth, `label of "${geometry.label}" overflows its button`)
                    .toBeLessThanOrEqual(geometry.clientWidth + 1);
                expect(geometry.scrollHeight, `label of "${geometry.label}" wraps inside a one-line button`)
                    .toBeLessThanOrEqual(geometry.clientHeight + 1);
                if (isMobile) {
                    expect(geometry.height, `touch target "${geometry.label}" is below 44 px`)
                        .toBeGreaterThanOrEqual(44);
                }
            }
        });

    test('Beleg am Stamm anhängen und lösen', { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `V071-Beleg-${Date.now()}`;
        const asset = await createAsset(page, headers, name, 100, year);

        const correction = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: { kind: 'assets', year },
        });
        expect(correction.status()).toBe(201);
        const document = (await correction.json() as { document: { id: number; original_name: string; sha256: string } }).document;
        // Die API liefert nur Metadaten — nie einen Speicherpfad.
        expect(document.original_name).toBeTruthy();
        expect(document.sha256).toBeTruthy();

        // Erst nach allen Fixtures mounten: SWR lädt die Listen genau einmal.
        const main = await openAssets(page);
        const businessPanel = scopePanel(main, 'business');
        const row = visibleAsset(businessPanel, name);
        await expect(row).toBeVisible();

        // Seit #387 gibt es nur die Karte: die Beleg-Zuordnung steht in der
        // Karte selbst unter den Aktionen (#373/#377 in Kartenform).
        const documents = row;
        await expect(documents).toBeVisible();
        await documents.getByRole('combobox').selectOption({ label: document.original_name });

        const attached = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith(`/api/management/ea/assets/${asset.id}/documents`)
            && [200, 201].includes(response.status()));
        await documents.getByRole('button', { name: 'Beleg anhängen' }).click();
        expect((await attached).ok()).toBe(true);
        await expect(businessPanel.getByRole('status').filter({ hasText: document.original_name })).toBeVisible();

        const attachedList = documents.getByTestId('ea-asset-documents');
        await expect(attachedList.getByText(document.original_name)).toBeVisible({ timeout: 10_000 });

        // UX-A05: der Dateiname öffnet die geteilte Same-Origin-Vorschau,
        // ohne neues Fenster — Lösen bleibt erst nach dem Schließen klickbar.
        await attachedList.getByRole('button', { name: document.original_name }).click();
        const preview = main.getByRole('dialog', { name: `Vorschau: ${document.original_name}` });
        await expect(preview).toBeVisible();
        await expect(preview.getByTitle(`Vorschau ${document.original_name}`))
            .toHaveAttribute('src', `/api/management/ea/documents/${document.id}/preview`);
        await preview.getByRole('button', { name: 'Schließen' }).click();
        await expect(preview).toHaveCount(0);

        const detached = page.waitForResponse((response) =>
            response.request().method() === 'DELETE'
            && response.url().endsWith(`/api/management/ea/assets/${asset.id}/documents/${document.id}`));
        await documents.getByRole('button', { name: 'Lösen' }).click();
        expect((await detached).ok()).toBe(true);
        await expect(businessPanel.getByRole('status').filter({ hasText: /gelöst/ })).toBeVisible();
    });

    // Owner 2026-12-10: Beleg per Drag & Drop direkt auf die Karte — hochladen
    // und diesem Gut zuordnen, ohne Umweg über die globale Intake-Zone.
    test('Beleg per Drag & Drop auf die Karte hochladen und zuordnen', { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `DROP-${Date.now()}`;
        const asset = await createAsset(page, headers, name, 100, year);

        const main = await openAssets(page);
        const businessPanel = scopePanel(main, 'business');
        const row = visibleAsset(businessPanel, name);
        await expect(row).toBeVisible({ timeout: 20_000 });

        // Echten Drop synthetisieren: EIN evaluate baut Datei und DataTransfer
        // und feuert dragenter→dragover→drop mit demselben Transfer auf ein
        // Kind-Element der Karte (React hört auf dem article; Drop-Ziel ist
        // nie die Karte selbst wie im echten Ziehen).
        await row.evaluate((element: HTMLElement) => {
            const file = new File(['%PDF-1.4'], 'drop-beleg.pdf', {type: 'application/pdf'});
            const transfer = new DataTransfer();
            transfer.items.add(file);
            const target = element.querySelector('.card-body') ?? element;
            for (const type of ['dragenter', 'dragover', 'drop']) {
                target.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: transfer}));
            }
        });

        await expect(row.getByTestId('ea-asset-drop-feedback'))
            .toContainText('drop-beleg.pdf wurde hochgeladen und diesem Gut zugeordnet; die Belegnummer folgt mit der Abschlussvorbereitung.', { timeout: 20_000 });
        // Kein Fullpage-Overlay bleibt stehen und kein zweiter Intake startet.
        await expect(main.locator('[data-testid="ea-fullpage-drop-overlay"]')).toHaveCount(0);

        // Dauerhafter Nachweis über die API: genau ein Dokument hängt an
        // diesem Gut — mit receipt_no null bis zur Abschlussvorbereitung.
        await expect.poll(async () => {
            const list = await page.request.get('/api/management/ea/assets', { headers });
            if (!list.ok()) return false;
            const body = await list.json() as {
                assets: Array<{id: number; documents?: Array<{original_name: string; receipt_no?: string | null}>}>;
            };
            const persisted = body.assets.find((candidate) => candidate.id === asset.id);
            const matches = persisted?.documents?.filter((document) => document.original_name === 'drop-beleg.pdf') ?? [];
            return matches.length === 1 && matches[0].receipt_no == null;
        }, { timeout: 20_000 }).toBe(true);

        await expect(row.getByTestId('ea-asset-documents').getByText('drop-beleg.pdf'))
            .toBeVisible({ timeout: 20_000 });
    });

    // AN-26 (Drop-Fehlerpfad): eine nicht akzeptierte Datei wird auf der
    // Karte abgelehnt und bleibt unbelegt — sichtbares Feedback statt
    // stiller Annahme; der Karten-Upload-Button (#400) ist der Einstieg.
    test('lehnt eine ungeeignete Datei auf der Karte sichtbar ab (Drop-Fehlerpfad)',
        { tag: ['@regression', '@feature:ea-asset-directories'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `DROPFEHLER-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 100, year);

            const main = await openAssets(page);
            const businessPanel = scopePanel(main, 'business');
            const row = visibleAsset(businessPanel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });
            const uploadInput = row.getByTestId(`ea-asset-card-upload-${asset.id}`);
            await expect(uploadInput).toBeAttached();
            await expect(uploadInput).toBeEnabled();

            await row.evaluate((element: HTMLElement) => {
                const file = new File(['not a receipt'], 'drop-notiz.txt', {type: 'text/plain'});
                const transfer = new DataTransfer();
                transfer.items.add(file);
                const target = element.querySelector('.card-body') ?? element;
                for (const type of ['dragenter', 'dragover', 'drop']) {
                    target.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: transfer}));
                }
            });

            await expect(row.getByTestId('ea-asset-drop-feedback'))
                .toContainText('Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.', { timeout: 20_000 });
            await expect(row.getByTestId('ea-asset-documents').getByText('drop-notiz.txt')).toHaveCount(0);
        });

    // #402/Item 7: eine markierte Einnahmen-Rechnung auf der Karte wird
    // serverseitig als Einnahme übernommen und als Beleg gespeichert, aber
    // nicht dem Gut zugeordnet — der Mock-Beleg steht in EaAssetsPanel.test.tsx.
    test('markierte Rechnung per Karten-Drop bucht eine Einnahme ohne Zuordnung zum Gut',
        { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `DROP-EIN-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 100, year);

            // Echtes markiertes Rechnungs-PDF wie im Intake-Spec erzeugen.
            const now = new Date();
            const invoiceYear = now.getUTCFullYear();
            const date = `${invoiceYear}-${String(now.getUTCMonth() + 1).padStart(2, '0')}-01`;
            const invoiceNumber = `R-E2E-${Date.now()}`;
            const generated = await page.request.post('/api/management/invoices/manual', {
                data: {
                    type: 'invoice',
                    invoice_number: invoiceNumber,
                    date,
                    due_date: date,
                    customer_name: 'Karten-Drop E2E',
                    items: [{ type: 'item', description: 'Karten-Drop Rechnung', price: 14900, qty: 1 }],
                },
                headers: {...headers, 'Accept': 'application/pdf'},
            });
            expect(generated.status(), await generated.text()).toBe(200);
            const pdfBase64 = (await generated.body()).toString('base64');

            const main = await openAssets(page);
            const businessPanel = scopePanel(main, 'business');
            const row = visibleAsset(businessPanel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });

            await row.evaluate((element: HTMLElement, payload: {encoded: string; name: string}) => {
                const bytes = Uint8Array.from(atob(payload.encoded), (char) => char.charCodeAt(0));
                const file = new File([bytes], payload.name, {type: 'application/pdf'});
                const transfer = new DataTransfer();
                transfer.items.add(file);
                const target = element.querySelector('.card-body') ?? element;
                for (const type of ['dragenter', 'dragover', 'drop']) {
                    target.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: transfer}));
                }
            }, {encoded: pdfBase64, name: `${invoiceNumber}.pdf`});

            await expect(row.getByTestId('ea-asset-drop-feedback'))
                .toContainText(`Die markierte Rechnung ${invoiceNumber} über 149,00 € wurde als Einnahme gebucht und nicht diesem Gut zugeordnet.`, { timeout: 20_000 });

            // Die Übernahme speichert den EA-Beleg, ordnet ihn aber keinem Gut
            // zu. Das Journal enthält genau die Einnahme; die Anlagenkarte
            // behält daher weiterhin keine zugeordneten Dokumente.
            await expect.poll(async () => {
                const list = await page.request.get(`/api/management/ea/entries?year=${invoiceYear}`, {headers});
                if (!list.ok()) return false;
                const body = await list.json() as {
                    entries: Array<{receipt_no: string | null; direction: string; amount_cents: number}>;
                };
                return body.entries.some((entry) => entry.receipt_no === invoiceNumber
                    && entry.direction === 'income' && entry.amount_cents === 14900);
            }, { timeout: 20_000 }).toBe(true);

            const documentsResponse = await page.request.get(`/api/management/ea/documents?year=${invoiceYear}`, {headers});
            expect(documentsResponse.ok()).toBe(true);
            const documentsBody = await documentsResponse.json() as {
                documents: Array<{receipt_no: string | null}>;
            };
            expect(documentsBody.documents.some((document) => document.receipt_no === invoiceNumber)).toBe(true);

            const assetsResponse = await page.request.get('/api/management/ea/assets', {headers});
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as {
                assets: Array<{id: number; documents?: Array<{original_name: string}>}>;
            };
            const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
            expect(persisted?.documents ?? []).toHaveLength(0);
        });

    // #402/Item 7: ein ausgeschiedenes Gut nimmt keine Belege an — die
    // Karte lehnt sichtbar ab, bevor klassifiziert oder geladen wird, und
    // der Dokumentenbestand bleibt unverändert.
    test('lehnt einen Beleg auf einem ausgeschiedenen Gut sichtbar ab',
        { tag: ['@feature:ea-asset-directories'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `DROP-AUS-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 100, year);

            const disposed = await page.request.post(`/api/management/ea/assets/${asset.id}/dispose`, {
                headers,
                data: {disposed_on: '2026-06-30'},
            });
            expect([200, 201]).toContain(disposed.status());

            const main = await openAssets(page);
            const businessPanel = scopePanel(main, 'business');
            const row = visibleAsset(businessPanel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });
            await expect(row.getByTestId('ea-asset-disposed-badge')).toBeVisible();

            await row.evaluate((element: HTMLElement) => {
                const file = new File(['%PDF-1.4'], 'drop-ausgeschieden.pdf', {type: 'application/pdf'});
                const transfer = new DataTransfer();
                transfer.items.add(file);
                const target = element.querySelector('.card-body') ?? element;
                for (const type of ['dragenter', 'dragover', 'drop']) {
                    target.dispatchEvent(new DragEvent(type, {bubbles: true, cancelable: true, dataTransfer: transfer}));
                }
            });

            await expect(row.getByTestId('ea-asset-drop-feedback'))
                .toContainText('Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.', { timeout: 20_000 });

            // Kein Dokument mit diesem Namen im Jahr, am Gut hängt nichts —
            // eine globale Zählung wäre im parallelen Shard kein Beweis.
            const documentsResponse = await page.request.get(`/api/management/ea/documents?year=${year}`, {headers});
            expect(documentsResponse.ok()).toBe(true);
            const documentsBody = await documentsResponse.json() as {
                documents: Array<{original_name: string}>;
            };
            expect(documentsBody.documents.some((document) => document.original_name === 'drop-ausgeschieden.pdf')).toBe(false);

            const assetsResponse = await page.request.get('/api/management/ea/assets', {headers});
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as {
                assets: Array<{id: number; documents?: Array<{original_name: string}>}>;
            };
            const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
            expect(persisted?.documents ?? []).toHaveLength(0);
        });

    /**
     * #162/UX-08: the reason field had only an sr-only label, and `Bestätigen`
     * stayed disabled below five characters without an explanation. The row
     * flow must complete from the visible label and helper text.
     */
    test('wechselt über die sichtbare Begründung zur linearen AfA (UX-08)',
        { tag: ['@feature:ea-assets'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `UX08-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    // 2025 acquisition: the switch year 2026 is the second year.
                    purchase_date: '2025-01-15',
                    cost_cents: 240000,
                    useful_life_years: 10,
                    business_share: 100,
                    method: 'degressive',
                    degressive_rate: 3000,
                },
            });
            expect(created.status(), `asset fixture failed: ${await created.text()}`).toBe(201);

            const main = await openAssets(page);
            const panel = scopePanel(main, 'business');
            const row = visibleAsset(panel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });

            await row.getByRole('button', { name: 'Zu linear wechseln' }).click();
            const reason = row.getByLabel('Begründung');
            const hint = row.getByTestId('ea-asset-switch-reason-hint');
            const confirm = row.getByRole('button', { name: 'Bestätigen' });
            await expect(hint).toContainText(/mindestens 5 Zeichen/i);
            await expect(reason).toHaveAttribute('placeholder', 'Mindestens 5 Zeichen');
            await expect(confirm).toBeDisabled();

            await reason.fill('Wirtschaftlichkeitsprüfung E2E');
            await expect(confirm).toBeEnabled();
            await confirm.click();

            await expect(panel.getByRole('status').filter({ hasText: /linear abgeschrieben/ }))
                .toBeVisible({ timeout: 20_000 });
            await expect(row.getByText('Linear (fest)')).toBeVisible({ timeout: 20_000 });
        });

    /**
     * #156/UX-04: the status cell carries up to three badges (booking state,
     * withdrawal, permanent switch). daisyUI's badge is a fixed 24 px pill
     * without nowrap, so a long label used to wrap out of the pill and overlap
     * the next row. Both asset tabs are measured.
     * CI 53124131628 (Mobile EA/Public 1/4): a parallel closing
     * preparation numbered the newly created private receipt before the
     * numberless assertion. Use the existing month/number-series locks for
     * the pinned fixture year, as the other closing-preparation specs do.
     */
    test('Status-Badges bleiben in ihrer Pill und Zeile (UX-04)',
        { tag: ['@feature:ea-assets'], lock: ['ea-month-2026-12', 'ea-number-series-2026'] }, async ({ page }) => {
            const headers = await login(page);
            const suffix = Date.now();
            const businessName = `UX04-Betrieb-${suffix}`;
            const privateName = `UX04-Privat-${suffix}`;
            // 60 % is business with a private share: the withdrawal badge joins
            // the booking state in the same status cell.
            await createAsset(page, headers, businessName, 60, year);
            await createAsset(page, headers, privateName, 30, year);

            const main = await openAssets(page);
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
            const businessPanel = scopePanel(main, 'business');
            const businessEntry = visibleAsset(businessPanel, businessName);
            await expect(businessEntry).toBeVisible({ timeout: 20_000 });
            await expectStatusBadgesInsideRow(businessEntry);
            // Betriebliche Güter zeigen den Buchungszustand als Badge-Pille.
            expect(await businessEntry.getByTestId('ea-asset-status-badge').evaluate(
                (element) => element.tagName,
            )).toBe('SPAN');

            await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
            const privatePanel = scopePanel(main, 'nutzungseinlage');
            const privateEntry = visibleAsset(privatePanel, privateName);
            await expect(privateEntry).toBeVisible({ timeout: 20_000 });
            await expectStatusBadgesInsideRow(privateEntry);
            // Private Güter zeigen den angelegten, nummerlosen NE-Beleg als
            // Schaltfläche mit eigenem Status (NE-01), nicht als Pille.
            const privateBadge = privateEntry.getByTestId('ea-asset-status-action');
            expect(await privateBadge.evaluate((element) => element.tagName)).toBe('BUTTON');
            await expect(privateBadge).toContainText('Nummer folgt mit der Abschlussvorbereitung');
        });

    /**
     * #154/UX-02, #387: the card is the only layout at every width. On a phone
     * it must carry the edit icon, edit and receipt assignment and must not
     * push the page into horizontal scrolling. (The former #185 table-hiding
     * regression is superseded: there is no table left to hide.)
     */
    test('bedient Bearbeiten-Icon, Bearbeiten und Belegzuordnung aus der Mobile-Karte (UX-02)',
        { tag: ['@feature:ea-assets', '@mobile', '@regression'] }, async ({ page }) => {
            test.skip(test.info().project.name !== 'Mobile Chrome', 'Der Mobile-Lauf misst die einspaltige Karte; die zweispaltige Breite misst der Falt-Test bei 1536 px');

            const headers = await login(page);
            const suffix = Date.now();
            const name = `UX02-${suffix}`;
            const renamed = `UX02-Neu-${suffix}`;
            const asset = await createAsset(page, headers, name, 100, year);

            const correction = await page.request.post('/api/management/ea/documents/corrections', {
                headers,
                data: { kind: 'assets', year },
            });
            expect(correction.status()).toBe(201);
            const receiptDoc = (await correction.json() as { document: { id: number; original_name: string } }).document;

            const main = await openAssets(page);
            const panel = scopePanel(main, 'business');
            await expect(panel.getByTestId('ea-assets-table')).toHaveCount(0);
            await expect(panel.getByTestId('ea-assets-cards'))
                .toHaveClass(/grid-cols-1/);

            const card = panel.getByTestId('ea-asset-card').filter({ hasText: name }).first();
            await expect(card).toBeVisible({ timeout: 20_000 });

            // The table used to be 815 px wide inside a 308 px scroll container;
            // the card layout must not leave a page-level scrollbar behind.
            // (`receiptDoc`, not `document`, so the DOM global stays reachable.)
            const overflow = await page.evaluate(() => document.documentElement.scrollWidth
                - document.documentElement.clientWidth);
            expect(overflow).toBeLessThanOrEqual(1);

            // #438: die Icon-Schaltfläche der Karte öffnet denselben Dialog.
            await card.getByRole('button', { name: 'Anlagegut bearbeiten' }).click();
            const iconDialog = main.getByRole('dialog', { name: 'Anlagegut bearbeiten' });
            await expect(iconDialog).toBeVisible();
            await iconDialog.getByRole('button', { name: 'Schließen' }).click();
            await expect(iconDialog).toHaveCount(0);
            await expect(panel.getByTestId('ea-batch-bar')).toHaveCount(0);

            // Edit from the card. `exact: true` selects the text button only —
            // the card's icon button ("Anlagegut bearbeiten: …", #438) also
            // contains "Bearbeiten" in its accessible name.
            await card.getByRole('button', { name: 'Bearbeiten', exact: true }).click();
            const dialog = main.getByRole('dialog', { name: 'Anlagegut bearbeiten' });
            await expect(dialog).toBeVisible();
            await dialog.getByLabel('Bezeichnung').fill(renamed);
            await dialog.getByTestId('ea-asset-edit-save').click();
            await expect(dialog).toHaveCount(0);

            const renamedCard = panel.getByTestId('ea-asset-card').filter({ hasText: renamed }).first();
            await expect(renamedCard).toBeVisible({ timeout: 20_000 });

            // Receipt assignment from the card.
            await renamedCard.getByRole('combobox').selectOption({ label: receiptDoc.original_name });
            const attached = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith(`/api/management/ea/assets/${asset.id}/documents`)
                && [200, 201].includes(response.status()));
            await renamedCard.getByRole('button', { name: 'Beleg anhängen' }).click();
            expect((await attached).ok()).toBe(true);
            await expect(panel.getByRole('status').filter({ hasText: receiptDoc.original_name })).toBeVisible();
            await expect(renamedCard.getByTestId('ea-asset-documents').getByText(receiptDoc.original_name))
                .toBeVisible({ timeout: 10_000 });
        });

    /**
     * Folded in from the deleted `ea-assets-table.spec.ts` (#101, #373/#377
     * geometry) in card form (#387): at the Desktop Chrome project viewport
     * (1920×950, `playwright.config.ts`) the two-column card grid must stay
     * inside its container — no horizontal overflow, the receipt assignment
     * lives in the asset's own card (no "Belege" column or sub-row any
     * more), and the attach button is reachable in the viewport.
     * Runtime viewport resizing is forbidden by the E2E lint rules; the
     * project viewport is the sanctioned source, and at 1920 px the `xl`
     * breakpoint (≥1280 px, so also ≥1536 px) applies with two columns.
     * jsdom applies no layout, so this measures the rendered box in a real
     * browser; the width budget is a property of the built CSS, re-measured
     * by CI on every run.
     */
    test('hält Karten und Belegbereich im Desktop-Viewport im Container (#101, #387)',
        { tag: ['@feature:ea-assets'] }, async ({ page }) => {
            test.skip(
                test.info().project.name !== 'Desktop Chrome',
                'Der Desktop-Lauf (1920×950) misst das zweispaltige Raster; der Mobile-Lauf misst die einspaltige Karte (UX-02).',
            );

            const headers = await login(page);
            const name = `E2E-Kartenbreite-${Date.now()}`;
            await createAsset(page, headers, name, 30, year);

            const main = await openPrivateAssets(page);
            const panel = scopePanel(main, 'nutzungseinlage');
            const card = visibleAsset(panel, name);
            await expect(card).toBeVisible({ timeout: 20_000 });

            // Kartenform: keine Tabelle, keine Belege-Spalte; die Zuordnung
            // steht in der Karte selbst unter den Aktionen.
            await expect(panel.getByTestId('ea-assets-table')).toHaveCount(0);
            await expect(panel.getByRole('columnheader', { name: 'Belege' })).toHaveCount(0);
            await expect(card.getByTestId('ea-asset-documents')).toHaveCount(1);
            await expect(card.getByRole('combobox')).toBeVisible();
            const attachButton = card.getByRole('button', { name: 'Beleg anhängen' });
            await expect(attachButton).toBeVisible();

            const geometry = await panel.getByTestId('ea-assets-cards').evaluate((element, assetName) => {
                const containerRect = element.getBoundingClientRect();
                const assetCard = Array.from(element.querySelectorAll('article'))
                    .find((candidate) => candidate.textContent?.includes(assetName)) as HTMLElement | undefined;
                const cardRect = assetCard?.getBoundingClientRect();
                return {
                    columnCount: getComputedStyle(element).gridTemplateColumns
                        .split(' ').filter((track) => track !== '').length,
                    containerClientWidth: element.clientWidth,
                    containerScrollWidth: element.scrollWidth,
                    hasCard: assetCard !== undefined,
                    cardRight: cardRect?.right ?? null,
                    cardLeft: cardRect?.left ?? null,
                    containerRight: containerRect.right,
                    containerLeft: containerRect.left,
                };
            }, name);

            expect(geometry.hasCard, 'Karte fehlt im Raster').toBe(true);
            // Im Desktop-Viewport (≥1280 px) rendert das Raster zwei Spalten.
            expect(geometry.columnCount,
                'Das Kartenraster hat im Desktop-Viewport nicht zwei Spalten')
                .toBe(2);
            // Die Messung ist nur aussagekräftig, wenn der Container Breite hat.
            expect(geometry.containerClientWidth).toBeGreaterThan(0);

            // Kein horizontaler Überlauf im Raster-Container, und die Karte
            // endet innerhalb des Containers — der Nachfolger der alten
            // Tabellenmessung, dass die letzte Spalte im Container endet.
            expect(geometry.containerScrollWidth,
                'Das Kartenraster läuft im Container horizontal über')
                .toBeLessThanOrEqual(geometry.containerClientWidth + 1);
            expect(geometry.cardRight).not.toBeNull();
            expect(geometry.cardRight!,
                'Die Karte liegt rechts außerhalb des Rasters')
                .toBeLessThanOrEqual(geometry.containerRight + 1);
            expect(geometry.cardLeft!,
                'Die Karte liegt links außerhalb des Rasters')
                .toBeGreaterThanOrEqual(geometry.containerLeft - 1);

            // Die Beleg-Zuordnung ist im Viewport erreichbar (scrollt bei
            // Bedarf in den sichtbaren Bereich, statt die Scroll-Position
            // nach dem Aufbau zu messen).
            await attachButton.scrollIntoViewIfNeeded();
            await expect(attachButton).toBeInViewport();
        });

    /**
     * #465 Eintragejahr-Ausnahme (D-89): die reine Anteilsänderung bucht
     * über den Share-Sync automatisch das laufende Jahr — das aktuelle
     * Kalenderjahr ist das Eintragejahr (`created_at` von heute), der Dezember bleibt offen,
     * also bleibt das Gut im Bearbeiten-Dialog voll editierbar; die
     * Änderung der Nutzungsdauer schreibt dieselbe Buchung (gleiche ID)
     * auf den neuen Belegbetrag um. Eigenes Gut, keine Markenmutation.
     * Der gemeinsame Monats-Lock erhält die offene Dezember-Vorbedingung.
     */
    test('Eintragejahr-Ausnahme: gebuchte Nutzungseinlage bleibt voll editierbar (#465)',
        { tag: ['@feature:ea-asset-directories'], lock: `ea-month-${new Date().getUTCFullYear()}-12` }, async ({ page }) => {
            const headers = await login(page);
            const name = `ENTRYEAR-${Date.now()}`;
            const year = new Date().getUTCFullYear();
            const purchaseDate = `${year}-01-01`;
            const asset = await createAsset(page, headers, name, 40, year, purchaseDate);
            expect(asset.scope).toBe('nutzungseinlage');

            const shareChange = await page.request.put(`/api/management/ea/assets/${asset.id}`, {
                headers,
                data: {
                    name,
                    supplier: 'Lieferant',
                    purchase_date: purchaseDate,
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 45,
                    method: 'linear',
                },
            });
            expect(shareChange.ok()).toBe(true);

            type PlanYear = {
                year: number;
                status: string;
                ea_entry_id: number | null;
                nutzungseinlage_beleg_cents: number | null;
            };
            const planBefore = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, { headers });
            expect(planBefore.ok()).toBe(true);
            const before = (await planBefore.json() as { asset: { years: PlanYear[] } }).asset;
            const bookedBefore = before.years.find((planYear) => planYear.year === year);
            expect(bookedBefore?.status).toBe('booked');
            // 240000 / 3 = 80000 ct AfA; 45 % Beleg = 36000 ct.
            expect(bookedBefore?.nutzungseinlage_beleg_cents).toBe(36000);
            const entryId = bookedBefore?.ea_entry_id;
            expect(entryId).not.toBeNull();

            const main = await openPrivateAssets(page);
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
            const panel = scopePanel(main, 'nutzungseinlage');
            const card = visibleAsset(panel, name);
            await expect(card).toBeVisible({ timeout: 20_000 });
            await card.getByRole('button', { name: 'Bearbeiten', exact: true }).click();

            const dialog = main.getByRole('dialog', { name: 'Anlagegut bearbeiten' });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toBeEnabled();
            await expect(dialog.getByLabel('Anschaffungsdatum')).toBeEnabled();
            await expect(dialog.getByLabel('Anschaffungskosten (€)')).toBeEnabled();
            await dialog.getByLabel('Nutzungsdauer (Jahre)').fill('4');
            await dialog.getByTestId('ea-asset-edit-save').click();
            await expect(dialog).toHaveCount(0);

            const planAfter = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, { headers });
            expect(planAfter.ok()).toBe(true);
            const after = (await planAfter.json() as {
                asset: { useful_life_years: number | null; years: PlanYear[] };
            }).asset;
            expect(after.useful_life_years).toBe(4);
            const bookedAfter = after.years.find((planYear) => planYear.year === year);
            expect(bookedAfter?.status).toBe('booked');
            expect(bookedAfter?.ea_entry_id).toBe(entryId);
            // 240000 / 4 = 60000 ct AfA; 45 % Beleg = 27000 ct.
            expect(bookedAfter?.nutzungseinlage_beleg_cents).toBe(27000);
        });
});
