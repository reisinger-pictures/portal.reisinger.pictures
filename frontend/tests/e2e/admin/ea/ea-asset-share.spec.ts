import { test, expect } from '@playwright/test';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import {
    EA_ASSET_SHARE_YEAR,
    assetUpdate,
    businessUseCents,
    createAsset,
    login,
    openAssets,
    visibleAsset,
} from '../../helpers/EaAssetShareHelper';

/**
 * #113, Owner 2026-12-10: der Betriebsanteil ist je Anlagegut einzeln
 * änderbar und wird während der Eingabe gespeichert — kurz nach der letzten
 * Änderung (Debounce), sofort beim Verlassen des Feldes (Blur-Flush), ohne
 * Vorschau, Bestätigung oder Speicherknopf außerhalb der Karte. Der
 * Speicherzustand („Speichern folgt …" / „Wird gespeichert …" /
 * „Gespeichert", bei ungültigen Entwürfen „Nicht gespeichert") bzw. die
 * Fehlermeldung steht in der Karte am Eingabefeld.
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
 *
 * 2026-12-11, ea-asset-share.spec.ts „speichert während der Eingabe …":
 * CI 48877714936 erster Versuch „440,00" nicht gefunden (5-s-Default,
 * Retry grün), CI 48890891019 trotz 20-s-Poll wieder erster Versuch rot
 * (Retry grün). Ursache war kein Timeout: ungesperrte
 * Abschlussvorbereitung paralleler Specs (POST closing-preparation,
 * 2026 ohne Monat) buchte die AfA-Zeile 2026 vor dem Anteils-PUT —
 * gebuchte Jahre ändern ihren Betrag nicht. Fix (#462): die
 * vorbereitenden Specs teilen jetzt den Lock `ea-month-2026-12`.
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

    const year = EA_ASSET_SHARE_YEAR;

    test('speichert während der Eingabe nach kurzer Verzögerung und zeigt „Gespeichert" in der Karte', { tag: ['@feature:ea-asset-share'] }, async ({ page }) => {
        const headers = await login(page, superAdmin);
        const name = `V113-Anteil-${Date.now()}`;
        const asset = await createAsset(page, headers, name, 100, year);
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
        expect(await businessUseCents(page, headers, asset.id, year)).toBe(44000);

        const assetsResponse = await page.request.get('/api/management/ea/assets', { headers });
        expect(assetsResponse.ok()).toBe(true);
        const assetsBody = await assetsResponse.json() as { assets: Array<{ id: number; business_share: number; scope: string }> };
        const persisted = assetsBody.assets.find((candidate) => candidate.id === asset.id);
        expect(persisted?.business_share).toBe(55);
        expect(persisted?.scope).toBe('business');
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
            const headers = await login(page, superAdmin);
            const suffix = Date.now();
            const privateName = `V385-NE-${suffix}`;
            const businessName = `V385-BUS-${suffix}`;
            const privateAsset = await createAsset(page, headers, privateName, 0, year);
            expect(privateAsset.scope).toBe('nutzungseinlage');
            const businessAsset = await createAsset(page, headers, businessName, 100, year);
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
});
