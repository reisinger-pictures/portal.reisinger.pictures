import { test, expect } from '@playwright/test';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import {
    assetUpdate,
    businessUseCents,
    createAsset,
    login,
    openAssets,
    visibleAsset,
} from '../../helpers/EaAssetShareHelper';

/**
 * #377/D-136: nach der ersten Anteilsänderung bucht der Backend den NE-Beleg
 * automatisch; eine zweite reine Anteilsänderung muss trotzdem möglich sein.
 *
 * #376: eine aktive Nutzungseinlage, deren Plan vor 2026 endet, bekommt
 * ihre Zeile erst beim Speichern — Anteil und Speichern müssen im
 * laufenden Jahr trotzdem während der Eingabe bedienbar sein.
 *
 * Navigation ist SPA-only; alle Locators sind auf <main> und die Karte des
 * Anlageguts begrenzt (D-10 in features/e2e-test-strategy.md). Playwright
 * läuft auf dem Entwicklungsrechner nicht (RAM-Policy); die CI ist das
 * Gate für diese Spec.
 */
test.describe('EAR · Betriebsanteil Nutzungseinlagen (#376/#377)', {lock: [...new Set(['ea-month-2026-12', `ea-month-${new Date().getUTCFullYear()}-12`])]}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const year = new Date().getUTCFullYear();

    test('speichert eine Nutzungseinlage ohne Zeile im gewählten Jahr während der Eingabe',
        { tag: ['@regression'] }, async ({ page }) => {
            const headers = await login(page, superAdmin);
            const name = `V376-NE-${Date.now()}`;
            // #464: a Dec-2021 purchase now carries its stub row in 2026, so
            // the "no row in the selected year" premise needs Dec 2020
            // (plan incl. stub ends 2025) — the #376 hint contract is unchanged.
            const created = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name,
                    invoice_no: `R-${name}`,
                    supplier: 'Lieferant',
                    purchase_date: '2020-12-08',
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
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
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
            expect(await businessUseCents(page, headers, asset.id, year)).toBeGreaterThan(0);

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
            const headers = await login(page, superAdmin);
            const name = `D136-NE-${Date.now()}`;
            const asset = await createAsset(page, headers, name, 30, year);
            expect(asset.scope).toBe('nutzungseinlage');

            const main = await openAssets(page);
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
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
});
