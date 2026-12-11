import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #113, Owner 2026-12-10: der Betriebsanteil ist je Anlagegut einzeln
 * änderbar und wird während der Eingabe gespeichert — kurz nach der letzten
 * Änderung (Debounce), sofort beim Verlassen des Feldes (Blur-Flush), ohne
 * Vorschau, Bestätigung oder Speicherknopf außerhalb der Karte. Der
 * Speicherzustand („Speichern folgt …" / „Wird gespeichert …" /
 * „Gespeichert", bei ungültigen Entwürfen „Nicht gespeichert") bzw. die
 * Fehlermeldung steht in der Karte am Eingabefeld.
 *
 * #377/D-136: nach der ersten Anteilsänderung bucht der Backend den NE-Beleg
 * automatisch; eine zweite reine Anteilsänderung muss trotzdem möglich sein.
 *
 * Navigation ist SPA-only; alle Locators sind auf <main> und die Karte des
 * Anlageguts begrenzt (D-10 in features/e2e-test-strategy.md). Seit #387
 * gibt es nur die Karte — keine Tabelle mehr. Playwright läuft auf dem
 * Entwicklungsrechner nicht (RAM-Policy); die CI ist das Gate für diese Spec.
 *
 * Flake (CI 48561392900, Mobile Chrome): „speichert während der Eingabe …"
 * (diese Spec) fand beim ersten Versuch die Karte, aber nicht das
 * Anteilsfeld (`ea-asset-share-input`, Default-Timeout 5 s) und lief beim
 * Retry grün. Ursache: das Feld rendert nur bei editierbarem Anteil
 * (shareGapReason in EaAssetsPanel) — es steht erst, wenn die Asset-Daten
 * gesettled sind. Der Test wartet deshalb ausdrücklich auf das Feld, statt
 * sich auf die Karten-Sichtbarkeit zu verlassen.
 */
test.describe('EAR · Betriebsanteil je Anlagegut (#113)', {lock: ['ea-month-2026-12']}, () => {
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
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openAssets(page: Page): Promise<Locator> {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Anlagenverzeichnis', exact: true })).toBeVisible();
        return main;
    }

    /** #387: cards only at every width — the asset's card is its `<article>`. */
    function visibleAsset(panel: Locator, name: string): Locator {
        return panel.locator('article:visible').filter({ hasText: name }).first();
    }

    async function createAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
        businessShare: number,
    ): Promise<{ id: number; scope: string }> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: `${year}-01-15`,
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: businessShare,
                method: 'linear',
            },
        });
        expect(response.status()).toBe(201);
        return (await response.json() as { asset: { id: number; scope: string } }).asset;
    }

    async function businessUseCents(page: Page, headers: Record<string, string>, assetId: number): Promise<number> {
        const response = await page.request.get(`/api/management/ea/assets/${assetId}/plan`, { headers });
        expect(response.ok(), `asset plan failed: ${await response.text()}`).toBe(true);
        const body = await response.json() as {
            asset: { years: Array<{ year: number; business_use_cents: number }> };
        };
        const row = body.asset.years.find((candidate) => candidate.year === year);
        expect(row).toBeDefined();
        return row?.business_use_cents ?? -1;
    }

    function assetUpdate(page: Page, assetId: number) {
        return page.waitForResponse((response) =>
            response.request().method() === 'PUT'
            && response.url().endsWith(`/api/management/ea/assets/${assetId}`));
    }

    test('speichert während der Eingabe nach kurzer Verzögerung und zeigt „Gespeichert" in der Karte', { tag: ['@feature:ea-asset-share'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `V113-Anteil-${Date.now()}`;
        const asset = await createAsset(page, headers, name, 100);
        expect(asset.scope).toBe('business');

        const main = await openAssets(page);
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        const row = visibleAsset(panel, name);
        await expect(row).toBeVisible({ timeout: 20_000 });

        // #171: „Aus Vorjahr übernehmen" sagt vor dem Klick, welche Werte es kopiert.
        await expect(panel.getByTestId('ea-carry-over-hint'))
            .toContainText('AfA-Art, Jahres-AfA, Restbuchwert und den Betriebsanteil');
        await expect(panel.getByTestId('ea-carry-over'))
            .toHaveAttribute('aria-describedby', 'ea-carry-over-hint');

        // D-131/#289: genau 50 % liegt in beiden Verzeichnissen; das
        // betriebliche Band beginnt bei 50 % (Schritte von 5 %).
        const input = row.getByTestId('ea-asset-share-input');
        // Das Feld folgt der Karten-Sichtbarkeit erst mit gesettelten
        // Asset-Daten (Flake-Hinweis im Kopf) — ausdrücklich darauf warten.
        await expect(input).toBeVisible({ timeout: 20_000 });
        await expect(input).toHaveAttribute('min', '50');
        await expect(input).toHaveAttribute('max', '100');

        // Während der Eingabe gespeichert: kein Knopf außerhalb der Karte,
        // keine Vorschau, keine Bestätigung.
        await expect(panel.getByRole('button', { name: 'Änderungen speichern' })).toHaveCount(0);
        const update = assetUpdate(page, asset.id);
        await input.fill('55');
        await expect(row.getByTestId('ea-asset-share-state')).toContainText('Speichern folgt');
        expect((await update).ok()).toBe(true);

        // Gespeicherte Werte: Anteil 55 %, betriebliche AfA 440,00 €.
        await expect(row.getByTestId('ea-asset-share-state')).toContainText('Gespeichert', { timeout: 20_000 });
        await expect(row.getByTestId('ea-asset-share-input')).toHaveValue('55');
        await expect(row).toContainText('440,00', { timeout: 20_000 });
        await expect(panel.getByTestId('ea-share-simulation-preview')).toHaveCount(0);
        expect(await businessUseCents(page, headers, asset.id)).toBe(44000);

        const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
        expect(assetsResponse.ok()).toBe(true);
        const assetsBody = await assetsResponse.json() as { assets: Array<{ id: number; business_share: number; scope: string }> };
        const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
        expect(persisted?.business_share).toBe(55);
        expect(persisted?.scope).toBe('business');
    });

    // #376: eine aktive Nutzungseinlage, deren Plan vor 2026 endet, bekommt
    // ihre Zeile erst beim Speichern — Anteil und Speichern müssen im
    // laufenden Jahr trotzdem während der Eingabe bedienbar sein.
    test('speichert eine Nutzungseinlage ohne Zeile im gewählten Jahr während der Eingabe',
        { tag: ['@regression'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `V376-NE-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    purchase_date: '2021-12-08',
                    cost_cents: 26670,
                    useful_life_years: 5,
                    business_share: 0,
                    method: 'linear',
                },
            });
            expect(created.status()).toBe(201);
            const asset = (await created.json() as { asset: { id: number; scope: string } }).asset;
            expect(asset.scope).toBe('nutzungseinlage');

            const main = await openAssets(page);
            await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            const row = visibleAsset(panel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });
            await expect(row.getByTestId('ea-asset-share-create-hint'))
                .toContainText('wird die Nutzungseinlage beim Speichern angelegt');

            const update = assetUpdate(page, asset.id);
            await row.getByTestId('ea-asset-share-input').fill('50');
            await expect(row.getByTestId('ea-asset-share-state')).toContainText('Speichern folgt');
            expect((await update).ok()).toBe(true);

            await expect(row.getByTestId('ea-asset-share-state')).toContainText('Gespeichert', { timeout: 20_000 });
            expect(await businessUseCents(page, headers, asset.id)).toBeGreaterThan(0);

            const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as { assets: Array<{ id: number; business_share: number; scope: string }> };
            const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
            expect(persisted?.business_share).toBe(50);
            expect(persisted?.scope).toBe('nutzungseinlage');
        });

    // #377/D-136: die erste Anteilsänderung erzeugt und bucht den NE-Beleg des
    // laufenden Jahres automatisch. Danach darf die reine Anteilsänderung nicht
    // an einer gebuchten Zeile scheitern — sonst gibt es keinen Weg mehr zur
    // offenen Dezember-Aktualisierung bzw. zum Änderungsbeleg nach Abschluss.
    // Der Blur-Flush (Tab) speichert hier sofort, ohne das Debounce abzuwarten.
    test('erlaubt zwei aufeinanderfolgende Anteilsänderungen einer Nutzungseinlage ohne manuelle Buchung',
        { tag: ['@regression', '@feature:ea-asset-share'] }, async ({ page }) => {
            const headers = await login(page);
            const name = `D136-NE-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 30);
            expect(asset.scope).toBe('nutzungseinlage');

            const main = await openAssets(page);
            await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            const row = visibleAsset(panel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });

            const months = page.getByRole('complementary', { name: 'Monate' });
            const monthToggle = months.getByTestId('ea-months-toggle');
            if (await monthToggle.isVisible() && await monthToggle.getAttribute('aria-expanded') !== 'true') {
                await monthToggle.click();
            }
            const yearExpense = months.getByTestId('ea-year-expense');
            const decemberExpense = months.getByTestId('ea-month-expense-12');
            await expect(yearExpense).not.toContainText('wird geladen');
            await expect(decemberExpense).not.toContainText('wird geladen');
            const expenseBeforeFirstChange = Number(await yearExpense.getAttribute('data-cents'));
            const decemberBeforeFirstChange = Number(await decemberExpense.getAttribute('data-cents'));

            async function changeShare(next: string): Promise<{status: number; body: string}> {
                const update = assetUpdate(page, asset.id);
                const input = row.getByTestId('ea-asset-share-input');
                await input.fill(next);
                await expect(row.getByTestId('ea-asset-share-state')).toContainText('Speichern folgt');
                await input.press('Tab');
                const response = await update;
                return {status: response.status(), body: await response.text()};
            }

            const first = await changeShare('50');
            expect(first.status, first.body).toBe(200);
            await expect(row.getByTestId('ea-asset-share-state')).toContainText('Gespeichert', { timeout: 20_000 });
            await expect.poll(async () => Number(await yearExpense.getAttribute('data-cents')))
                .not.toBe(expenseBeforeFirstChange);
            await expect.poll(async () => Number(await decemberExpense.getAttribute('data-cents')))
                .not.toBe(decemberBeforeFirstChange);

            // Der erste Write bucht den NE-Beleg des laufenden Jahres. Die UI
            // darf daraufhin die Anteilseingabe nicht sperren. #384: die
            // Buchung entsteht mit der Anteilsänderung, die Nummer des Belegs
            // aber erst in der Abschlussvorbereitung — vor ihr ist sie null.
            await expect.poll(async () => {
                const response = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, { headers });
                if (!response.ok()) return false;
                const body = await response.json() as {
                    asset: { years: Array<{
                        year: number;
                        status: string;
                        ea_entry_id: number | null;
                        nutzungseinlage_beleg_no: string | null;
                    }> };
                };
                return body.asset.years.some((yearRow) => yearRow.year === year
                    && yearRow.status === 'booked'
                    && yearRow.ea_entry_id !== null
                    && yearRow.nutzungseinlage_beleg_no === null);
            }).toBe(true);

            const input = row.getByTestId('ea-asset-share-input');
            await expect(input).toBeVisible();
            await expect(input).toBeEnabled();
            await expect(row.getByTestId('ea-asset-share-unavailable')).toHaveCount(0);
            // #438: Bearbeiten bleibt auch beim gebuchten Jahr aktiv (der
            // Dialog nimmt dann nur den Namen entgegen); nur Löschen bleibt
            // beim gebuchten Jahr deaktiviert.
            await expect(row.getByRole('button', { name: 'Bearbeiten', exact: true })).toBeEnabled();
            await expect(row.getByRole('button', { name: 'Löschen', exact: true })).toBeDisabled();

            // Keine manuelle Buchung dazwischen: die zweite Änderung muss
            // ebenfalls mit 200 durchgehen, nicht mit 422.
            const expenseBeforeSecondChange = Number(await yearExpense.getAttribute('data-cents'));
            const decemberBeforeSecondChange = Number(await decemberExpense.getAttribute('data-cents'));
            const second = await changeShare('45');
            expect(second.status, second.body).toBe(200);
            await expect(row.getByTestId('ea-asset-share-state')).toContainText('Gespeichert', { timeout: 20_000 });
            await expect.poll(async () => Number(await yearExpense.getAttribute('data-cents')))
                .not.toBe(expenseBeforeSecondChange);
            await expect.poll(async () => Number(await decemberExpense.getAttribute('data-cents')))
                .not.toBe(decemberBeforeSecondChange);
            await expect(input).toHaveValue('45');

            const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as { assets: Array<{ id: number; business_share: number }> };
            const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
            expect(persisted?.business_share).toBe(45);
        });

    /**
     * Owner 2026-12-10: der Anteil wird in BEIDEN Verzeichnissen während der
     * Eingabe gespeichert, der Zustand steht in der Karte. 40 % sind nur im
     * Nutzungsverzeichnis zulässig (D-131); im Anlagenverzeichnis wird
     * deshalb ein gültiger betrieblicher Anteil gespeichert und die
     * 40-%-Eingabe bleibt ausdrücklich unspeicherbar.
     */
    test('speichert den Anteil in beiden Verzeichnissen während der Eingabe',
        { tag: ['@regression', '@feature:ea-asset-share'] }, async ({ page }) => {
            const headers = await login(page);
            const suffix = Date.now();
            const privateName = `V385-NE-${suffix}`;
            const businessName = `V385-BUS-${suffix}`;
            const privateAsset = await createAsset(page, headers, privateName, 0);
            expect(privateAsset.scope).toBe('nutzungseinlage');
            const businessAsset = await createAsset(page, headers, businessName, 100);
            expect(businessAsset.scope).toBe('business');
            // Einmal SPA-navigieren; danach genügt der Tab-Wechsel innerhalb
            // der Ansicht (die Sidebar führt in EA nicht zurück zu „EA Rechnung").
            const main = await openAssets(page);

            async function persistShare(tab: string, scope: string, id: number, name: string, next: string) {
                // Die Tab-Leiste steht außerhalb von <main> (Geschwister in
                // ManagementEaView) — der Tab-Locator ist seitenweit, alle
                // Inhalts-Locators bleiben im <main>-Scope.
                await page.getByRole('tab', { name: tab, exact: true }).click();
                const panel = main.locator(`[data-testid="ea-assets-panel"][data-scope="${scope}"]`);
                const row = visibleAsset(panel, name);
                await expect(row).toBeVisible({ timeout: 20_000 });

                const update = assetUpdate(page, id);
                const input = row.getByTestId('ea-asset-share-input');
                await input.fill(next);
                await expect(row.getByTestId('ea-asset-share-state')).toContainText('Speichern folgt');
                // Verlassen des Feldes spült den ausstehenden Speicher sofort.
                await input.press('Tab');
                const updateResponse = await update;
                expect(updateResponse.status(), await updateResponse.text()).toBe(200);
                await expect(row.getByTestId('ea-asset-share-state')).toContainText('Gespeichert', { timeout: 20_000 });
                await expect(input).toHaveValue(next);
            }

            await persistShare('Nutzungseinlagen', 'nutzungseinlage', privateAsset.id, privateName, '40');
            await persistShare('Anlagenverzeichnis', 'business', businessAsset.id, businessName, '55');

            const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as {
                assets: Array<{ id: number; business_share: number; scope: string }>;
            };
            expect(assetsBody.assets.find((candidate) => candidate.id === privateAsset.id)?.business_share).toBe(40);
            expect(assetsBody.assets.find((candidate) => candidate.id === businessAsset.id)?.business_share).toBe(55);

            // D-131/#289: 40 % gehören nicht ins Anlagenverzeichnis; die UI
            // darf diesen Wert dort weder über das Debounce noch über den
            // Blur-Flush speichern.
            const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            const businessRow = visibleAsset(businessPanel, businessName);
            await businessRow.getByTestId('ea-asset-share-input').fill('40');
            await expect(businessRow.getByTestId('ea-asset-share-error')).toBeVisible();
            await businessRow.getByTestId('ea-asset-share-input').press('Tab');
            await expect(businessRow.getByTestId('ea-asset-share-state')).toContainText('Nicht gespeichert');
            await page.waitForTimeout(800);
            const afterResponse = await page.request.get('/api/management/ea/assets', { headers });
            expect(afterResponse.ok()).toBe(true);
            const afterBody = await afterResponse.json() as {
                assets: Array<{ id: number; business_share: number }>;
            };
            expect(afterBody.assets.find((candidate) => candidate.id === businessAsset.id)?.business_share).toBe(55);
        });

    test('allows a disposed business asset share change in its final year only',
        { tag: ['@regression', '@feature:ea-asset-share'] }, async ({ page }) => {
            const headers = await login(page);
            // Future years are selectable only after a booking exists there.
            // Prepare another asset so 2027 is present in `active_years`.
            await createAsset(page, headers, `V379-Aktives-Jahr-${Date.now()}`, 100);
            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year: year + 1},
            });
            expect(prepared.ok(), await prepared.text()).toBe(true);
            // The E2E brand is shared across the shard and the preparation
            // prepares AfA rows for ALL assets, so an exact count is not
            // isolable here (CI 48877714936: expected 1, received 22). The
            // intent is only that preparation happened and year + 1 is now
            // present in `active_years`, so the year selector offers it.
            expect((await prepared.json() as {prepared: {afa: number}}).prepared.afa)
                .toBeGreaterThanOrEqual(1);
            const yearsResponse = await page.request.get('/api/management/ea/years', { headers });
            expect(yearsResponse.ok(), await yearsResponse.text()).toBe(true);
            const yearsBody = await yearsResponse.json() as {active_years: number[]};
            expect(yearsBody.active_years).toContain(year + 1);

            const name = `V379-Betrieb-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 100);
            expect(asset.scope).toBe('business');

            const disposed = await page.request.post(`/api/management/ea/assets/${asset.id}/dispose`, {
                headers,
                data: {disposed_on: `${year}-12-10`, disposal_proceeds_cents: 125000},
            });
            // #348: die erste Ausscheidung antwortet mit 201, nur ein Replay
            // liefert 200 (06-api-contracts.md „Ausscheidung mit Stichtag").
            expect(disposed.status(), await disposed.text()).toBe(201);

            const main = await openAssets(page);
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            const row = visibleAsset(panel, name);
            await expect(row).toBeVisible({ timeout: 20_000 });
            await expect(row.getByTestId('ea-asset-disposed-badge'))
                .toContainText(`ausgeschieden am 10.12.${year}`);

            const input = row.getByTestId('ea-asset-share-input');
            await expect(input).toBeVisible();
            const update = assetUpdate(page, asset.id);
            await input.fill('80');
            const updateResponse = await update;
            expect(updateResponse.status(), await updateResponse.text()).toBe(200);
            await expect(row.getByTestId('ea-asset-share-state')).toHaveText('Gespeichert');
            await expect(input).toHaveValue('80');

            const planResponse = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, {headers});
            expect(planResponse.ok(), await planResponse.text()).toBe(true);
            const planBody = await planResponse.json() as {
                asset: {years: Array<{year: number}>};
            };
            expect(planBody.asset.years.map((candidate) => candidate.year)).toContain(year);
            expect(planBody.asset.years.map((candidate) => candidate.year)).not.toContain(year + 1);

            const yearSelect = main.getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year + 1));
            await expect(yearSelect).toHaveValue(String(year + 1));
            const followingYearRow = visibleAsset(panel, name);
            await expect(followingYearRow).toBeVisible({timeout: 20_000});
            await expect(followingYearRow.getByTestId('ea-asset-share-input')).toHaveCount(0);
            await expect(followingYearRow.getByTestId('ea-asset-share-unavailable'))
                .toHaveText('Ein ausgeschiedenes Anlagegut kann nur bis zum Ausscheidungsjahr geändert werden.');
        });
});
