import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #113: der Betriebsanteil ist je Anlagegut einzeln änderbar. Die Simulation
 * ist read-only, die Vorschau zeigt AfA- und Gewinnwirkung, und erst die
 * ausdrückliche Bestätigung speichert die geänderten Anteile.
 *
 * #377/D-136: nach der ersten Anteilsänderung bucht der Backend den NE-Beleg
 * automatisch; eine zweite reine Anteilsänderung muss trotzdem möglich sein.
 *
 * Navigation ist SPA-only; alle Locators sind auf <main> und die Zeile des
 * Anlageguts begrenzt (D-10 in features/e2e-test-strategy.md). Der globale
 * Bestätigungsdialog liegt bewusst außerhalb von <main>. Playwright läuft auf
 * dem Entwicklungsrechner nicht (RAM-Policy); die CI ist das Gate für diese
 * Spec.
 */
test.describe('EAR · Betriebsanteil je Anlagegut (#113)', () => {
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

    /**
     * #154/#113: ab `md` steht das Gut in der Tabelle, darunter in der Karte;
     * beide Markups bleiben im DOM, der Viewport wählt seine Liste.
     */
    function visibleAsset(panel: Locator, name: string): Locator {
        return panel.locator('article:visible, tr:visible').filter({ hasText: name }).first();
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

    test('simuliert, zeigt die Vorschau und speichert erst nach Bestätigung', { tag: ['@feature:ea-asset-share'] }, async ({ page }) => {
        const headers = await login(page);
        const name = `V113-Anteil-${Date.now()}`;
        const asset = await createAsset(page, headers, name, 100);
        expect(asset.scope).toBe('business');

        const main = await openAssets(page);
        const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        const row = visibleAsset(panel, name);
        await expect(row).toBeVisible({ timeout: 20_000 });

        // #171: „Jahr übernehmen" sagt vor dem Klick, welche Werte es kopiert.
        await expect(panel.getByTestId('ea-carry-over-hint'))
            .toContainText('AfA-Art, Jahres-AfA, Restbuchwert und den Betriebsanteil');
        await expect(panel.getByTestId('ea-carry-over'))
            .toHaveAttribute('aria-describedby', 'ea-carry-over-hint');

        // D-131/#289: genau 50 % liegt in beiden Verzeichnissen; das
        // betriebliche Band beginnt bei 50 % (Schritte von 5 %).
        const input = row.getByTestId('ea-asset-share-input');
        await expect(input).toHaveAttribute('min', '50');
        await expect(input).toHaveAttribute('max', '100');
        await input.fill('55');
        await expect(panel.getByTestId('ea-share-changed-count')).toContainText('1 geändert');

        // Die Vorschau ist read-only: der Plan ist vor der Bestätigung unverändert.
        expect(await businessUseCents(page, headers, asset.id)).toBe(80000);

        const simulation = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/assets/share-simulation')
            && response.status() === 200);
        await panel.getByTestId('ea-share-simulation-run').click();
        expect((await simulation).ok()).toBe(true);

        const preview = panel.getByTestId('ea-share-simulation-preview');
        await expect(preview).toBeVisible();
        await expect(preview).toContainText('noch nicht gespeichert');
        const previewRow = preview.getByTestId(`ea-share-simulation-row-${asset.id}`);
        await expect(previewRow).toContainText('100 %');
        await expect(previewRow).toContainText('55 %');
        // 55 % von 80000 ct Jahres-AfA = 44000 ct = 440,00 €.
        await expect(previewRow).toContainText('440,00');
        expect(await businessUseCents(page, headers, asset.id)).toBe(80000);

        // Erst die ausdrückliche Bestätigung schreibt über die bestehende API.
        await panel.getByTestId('ea-share-simulation-apply').click();
        const confirmDialog = page.getByRole('dialog').filter({ hasText: 'Betriebsanteil für 1 Anlage übernehmen?' });
        await expect(confirmDialog).toBeVisible();
        const update = page.waitForResponse((response) =>
            response.request().method() === 'PUT'
            && response.url().endsWith(`/api/management/ea/assets/${asset.id}`)
            && response.status() === 200);
        await confirmDialog.getByRole('button', { name: 'Anteil übernehmen' }).click();
        expect((await update).ok()).toBe(true);

        // Gespeicherte Werte: Anteil 55 %, betriebliche AfA 440,00 €.
        await expect(panel.getByRole('status').filter({ hasText: /übernommen/ })).toBeVisible();
        await expect(row.getByTestId('ea-asset-share-input')).toHaveValue('55');
        await expect(row).toContainText('440,00');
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
    // ihre Zeile erst beim Übernehmen — Anteil, Vorschau und Speichern müssen
    // im laufenden Jahr trotzdem bedienbar sein.
    test('simuliert und übernimmt eine Nutzungseinlage ohne Zeile im gewählten Jahr',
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
                .toContainText('wird die Nutzungseinlage beim Übernehmen angelegt');

            const input = row.getByTestId('ea-asset-share-input');
            await input.fill('50');
            await expect(panel.getByTestId('ea-share-changed-count')).toContainText('1 geändert');

            const simulation = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/assets/share-simulation')
                && response.status() === 200);
            await panel.getByTestId('ea-share-simulation-run').click();
            expect((await simulation).ok()).toBe(true);

            const preview = panel.getByTestId('ea-share-simulation-preview');
            await expect(preview).toBeVisible();
            await expect(preview.getByTestId(`ea-share-simulation-row-${asset.id}`))
                .toContainText('wird die Nutzungseinlage beim Übernehmen angelegt');

            await panel.getByTestId('ea-share-simulation-apply').click();
            const confirmDialog = page.getByRole('dialog').filter({ hasText: 'Betriebsanteil für 1 Anlage übernehmen?' });
            await expect(confirmDialog).toBeVisible();
            const update = page.waitForResponse((response) =>
                response.request().method() === 'PUT'
                && response.url().endsWith(`/api/management/ea/assets/${asset.id}`)
                && response.status() === 200);
            await confirmDialog.getByRole('button', { name: 'Anteil übernehmen' }).click();
            expect((await update).ok()).toBe(true);

            await expect(panel.getByRole('status').filter({ hasText: /übernommen/ })).toBeVisible();
            expect(await businessUseCents(page, headers, asset.id)).toBeGreaterThan(0);
        });

    // #377/D-136: die erste Anteilsänderung erzeugt und bucht den NE-Beleg des
    // laufenden Jahres automatisch. Danach darf die reine Anteilsänderung nicht
    // an einer gebuchten Zeile scheitern — sonst gibt es keinen Weg mehr zur
    // offenen Dezember-Aktualisierung bzw. zum Änderungsbeleg nach Abschluss.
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

            async function changeShare(next: string): Promise<{status: number; body: string}> {
                await row.getByTestId('ea-asset-share-input').fill(next);
                await expect(panel.getByTestId('ea-share-changed-count')).toContainText('1 geändert');

                const simulation = page.waitForResponse((response) =>
                    response.request().method() === 'POST'
                    && response.url().endsWith('/api/management/ea/assets/share-simulation'));
                await panel.getByTestId('ea-share-simulation-run').click();
                const previewResponse = await simulation;
                expect(previewResponse.status(), await previewResponse.text()).toBe(200);
                await expect(panel.getByTestId('ea-share-simulation-preview')).toBeVisible();

                await panel.getByTestId('ea-share-simulation-apply').click();
                const confirmDialog = page.getByRole('dialog').filter({ hasText: 'Betriebsanteil für 1 Anlage übernehmen?' });
                await expect(confirmDialog).toBeVisible();
                const update = page.waitForResponse((response) =>
                    response.request().method() === 'PUT'
                    && response.url().endsWith(`/api/management/ea/assets/${asset.id}`));
                await confirmDialog.getByRole('button', { name: 'Anteil übernehmen' }).click();
                const response = await update;
                return {status: response.status(), body: await response.text()};
            }

            const first = await changeShare('50');
            expect(first.status, first.body).toBe(200);

            // Der erste Write bucht den NE-Beleg des laufenden Jahres. Die UI
            // darf daraufhin die Anteilseingabe nicht sperren.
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
                    && /^NE-/.test(yearRow.nutzungseinlage_beleg_no ?? ''));
            }).toBe(true);

            const input = row.getByTestId('ea-asset-share-input');
            await expect(input).toBeVisible();
            await expect(input).toBeEnabled();
            await expect(row.getByText('nicht simulierbar')).toHaveCount(0);
            await expect(row.getByRole('button', { name: 'Bearbeiten' })).toBeEnabled();

            // Keine manuelle Buchung dazwischen: die zweite Änderung muss
            // ebenfalls mit 200 durchgehen, nicht mit 422.
            const second = await changeShare('45');
            expect(second.status, second.body).toBe(200);
            await expect(panel.getByRole('status').filter({ hasText: /übernommen/ })).toBeVisible();
            await expect(row.getByTestId('ea-asset-share-input')).toHaveValue('45');

            const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as { assets: Array<{ id: number; business_share: number }> };
            const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
            expect(persisted?.business_share).toBe(45);
        });

    /**
     * Owner 2026-12-10: der Speicherweg muss in BEIDEN Verzeichnissen sichtbar
     * und wirksam sein. 40 % sind nur im Nutzungsverzeichnis zulässig (D-131);
     * im Anlagenverzeichnis wird deshalb ein gültiger betrieblicher Anteil
     * gespeichert und die 40-%-Eingabe bleibt ausdrücklich gesperrt.
     */
    test('speichert den Anteil in beiden Verzeichnissen über den sichtbaren Speicherbutton',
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
                await main.getByRole('tab', { name: tab, exact: true }).click();
                const panel = main.locator(`[data-testid="ea-assets-panel"][data-scope="${scope}"]`);
                const row = visibleAsset(panel, name);
                await expect(row).toBeVisible({ timeout: 20_000 });

                await row.getByTestId('ea-asset-share-input').fill(next);
                await expect(panel.getByTestId('ea-share-changed-count')).toContainText('1 geändert');
                // Die Speicheraktion steht jetzt an der Anteilsleiste, nicht erst
                // nach der langen Liste, und bleibt vor der Bestätigung read-only.
                await expect(panel.getByRole('button', { name: 'Änderungen speichern' })).toBeEnabled();
                await panel.getByTestId('ea-share-simulation-run').click();
                await expect(panel.getByTestId('ea-share-simulation-preview')).toBeVisible();
                await panel.getByTestId('ea-share-simulation-apply').click();
                const confirmDialog = page.getByRole('dialog').filter({ hasText: 'Betriebsanteil für 1 Anlage übernehmen?' });
                await expect(confirmDialog).toBeVisible();
                const update = page.waitForResponse((response) =>
                    response.request().method() === 'PUT'
                    && response.url().endsWith(`/api/management/ea/assets/${id}`));
                await confirmDialog.getByRole('button', { name: 'Anteil übernehmen' }).click();
                const updateResponse = await update;
                expect(updateResponse.status(), await updateResponse.text()).toBe(200);
                await expect(row.getByTestId('ea-asset-share-input')).toHaveValue(next);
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
            // darf diesen Wert dort nicht zur Speicherung anbieten.
            const businessRow = visibleAsset(main.locator('[data-testid="ea-assets-panel"][data-scope="business"]'), businessName);
            await businessRow.getByTestId('ea-asset-share-input').fill('40');
            await expect(main.getByRole('button', { name: 'Änderungen speichern' })).toBeDisabled();
        });
});
