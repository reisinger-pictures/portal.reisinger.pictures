import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #245/#246: two reachable-state regressions of the asset directory.
 *
 * #245 — the status badge of a private asset is an action, not dead text. The
 * backend writes the Beleg der Nutzungseinlage together with every private plan row (D-85),
 * so an ungrouped private asset in the real API always has one; the fixture
 * below checks that condition instead of pretending the badge says „offen".
 * The E2E therefore proves the status cell is the entry point to the guided
 * Beleg der Nutzungseinlage dialog and that a row without a plan year shows only the factual
 * reason. The exact „Beleg der Nutzungseinlage offen" branch needs a legacy/inconsistent row
 * and is covered by the EaAssetsPanel unit test.
 *
 * #246/#386 — „Aus Vorjahr übernehmen" is disabled in an empty directory and
 * without a previous-year row in the shown directory, and says why.
 * Assets are brand-wide, not per user, so an isolated user alone does not
 * guarantee an empty directory in the shared CI shards. AN-25: the two
 * branches are separate tests, each skipping only when its own API-derived
 * precondition is absent; the authoritative local pin is the EaAssetsPanel
 * Vitest case. No brand isolation exists for EA assets, so a guaranteed
 * empty-directory E2E is not claimed here.
 *
 * All locators stay scoped to <main> and to the asset's own row (D-10).
 * Navigation is SPA-only; the E2E suite is a CI gate on this host (RAM policy).
 */
test.describe('EAR Anlagegut-Aktionen und Leerzustand (#245, #246)', {lock: [...new Set(['ea-month-2026-12', `ea-month-${new Date().getUTCFullYear()}-12`])]}, () => {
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
        await new AuthHelper(page).login(superAdmin.email);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createPrivateAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
        purchaseDate: string,
        usefulLifeYears: number,
    ): Promise<{id: number; scope: string}> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: purchaseDate,
                cost_cents: 240000,
                useful_life_years: usefulLifeYears,
                business_share: 30,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
        return (await response.json() as {asset: {id: number; scope: string}}).asset;
    }

    async function openPrivateAssets(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
        await page.getByRole('tab', {name: 'Nutzungseinlagen', exact: true}).click();

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Nutzungseinlagen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    /** #387: cards only at every width (D-10). */
    function visibleAsset(main: Locator, name: string): Locator {
        return main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
            .locator('article:visible')
            .filter({hasText: name})
            .first();
    }

    test('macht die Beleg der Nutzungseinlage-Aktion aus der Statuszelle erreichbar (#245)',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const stamp = Date.now();
            const name = `E2E-Statusaktion-${stamp}`;
            const missingYearName = `E2E-OhneJahr-${stamp}`;
            const asset = await createPrivateAsset(page, headers, name, '2026-01-15', 3);
            expect(asset.scope).toBe('nutzungseinlage');
            // D-130: die Nutzungsdauer bestimmt nur die Jahresrate (240000 / 2 =
            // 120000 ct); der Beleg der Nutzungseinlage ist 30 % davon = 36000 ct je Jahr. Der
            // Plan endet, sobald die Belege der Nutzungseinlage die Kosten erreicht haben —
            // nach sieben Jahren 2018–2024. 2026 hat deshalb keine Zeile und
            // bleibt der sachliche Hinweis ohne Badge (Akzeptanz #245/#217).
            const shortLived = await createPrivateAsset(page, headers, missingYearName, '2018-01-15', 2);
            expect(shortLived.scope).toBe('nutzungseinlage');

            // Realer Datenstand: der Beleg der Nutzungseinlage entsteht mit dem Plan (D-85).
            // Die Prüfung beschreibt die Fixture, statt eine leere Zelle zu
            // behaupten, die die API gar nicht erzeugt. #384: die Nummer folgt
            // erst mit der Abschlussvorbereitung — die Detail-Aktion (#245) ist
            // deshalb erst danach eine Schaltfläche mit Nummer.
            const planResponse = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, {headers});
            expect(planResponse.ok(), await planResponse.text()).toBe(true);
            const planBody = await planResponse.json() as {
                asset: {years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>};
            };
            const beforePreparation = planBody.asset.years.find((row) => row.year === 2026);
            expect(beforePreparation?.nutzungseinlage_beleg_no).toBeNull();

            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year: 2026},
            });
            expect(prepared.status(), await prepared.text()).toBe(200);
            const preparedPlanResponse = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, {headers});
            expect(preparedPlanResponse.ok(), await preparedPlanResponse.text()).toBe(true);
            const preparedPlanBody = await preparedPlanResponse.json() as {
                asset: {years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>};
            };
            const currentYear = preparedPlanBody.asset.years.find((row) => row.year === 2026);
            expect(currentYear?.nutzungseinlage_beleg_no).toMatch(/^NE-2026-\d+$/);

            const main = await openPrivateAssets(page);
            const row = visibleAsset(main, name);
            await expect(row).toBeVisible({timeout: 20_000});
            const shortRow = visibleAsset(main, missingYearName);
            await expect(shortRow).toBeVisible({timeout: 20_000});

            // Der Status ist eine Schaltfläche und damit per Maus und Tastatur
            // erreichbar; die Einzelheiten stehen weiter im title.
            const badge = row.getByTestId('ea-asset-status-action');
            await expect(badge).toHaveAttribute('type', 'button');
            await expect(badge).toHaveAttribute('title', /Theoretische AfA.*Nutzung.*Beleg der Nutzungseinlage/);
            await expect(badge).toHaveText(`Beleg der Nutzungseinlage ${currentYear?.nutzungseinlage_beleg_no ?? ''}`);
            await badge.click();

            // #377: der Klick in der Statuszelle führt nur noch in die lesende
            // Ansicht. Es gibt keinen Bearbeiten-Schritt und kein manuelles
            // Buchungsformular mehr — Beleg und Buchung entstehen automatisch.
            const detail = main.getByTestId('ea-nutzungseinlage-beleg-detail-dialog');
            await expect(detail).toBeVisible();
            await expect(detail.getByRole('heading', {
                name: `Beleg der Nutzungseinlage ${currentYear?.nutzungseinlage_beleg_no ?? ''}`,
            })).toBeVisible();
            await expect(detail.getByTestId('ea-nutzungseinlage-beleg-detail-edit')).toHaveCount(0);
            await expect(main.getByTestId('ea-nutzungseinlage-beleg-dialog')).toHaveCount(0);
            await detail.getByRole('button', {name: 'Schließen'}).click();

            // Ohne AfA-Zeile im Jahr bleibt es beim sachlichen Hinweis: kein
            // Badge, keine Handlungsaufforderung (Akzeptanz #245/#217).
            const status = shortRow.getByTestId('ea-asset-status');
            await expect(status.getByText('keine AfA-Zeile für 2026')).toBeVisible();
            await expect(shortRow.getByTestId('ea-asset-status-badge')).toHaveCount(0);

            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            await expect(row.getByRole('button', {name: 'Nutzungseinlage buchen'})).toHaveCount(0);
            await expect(row.getByRole('button', {name: 'Beleg der Nutzungseinlage erzeugen'})).toHaveCount(0);
            await expect(panel).toHaveText(/entstehen automatisch im Hintergrund/);
            await expect(panel).not.toHaveText(/Nutzungseinlage buchen/);
        });

    // #372/#377 in save-on-input form (Owner 2026-12-10, #387): the share
    // change itself creates the automatic Nutzungseinlage in the backend —
    // no manual booking step and no simulation preview any more. The card
    // shows the save state and the persisted share proves the write.
    test('speichert nach einer Anteilsänderung ohne manuelle Buchung und zeigt „Gespeichert" in der Karte (#372, #377)',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const name = `E2E-Automatik-${Date.now()}`;
            const year = new Date().getUTCFullYear();
            const asset = await createPrivateAsset(page, headers, name, `${year}-01-01`, 3);

            const main = await openPrivateAssets(page);
            const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));
            const row = visibleAsset(main, name);
            await expect(row).toBeVisible({timeout: 20_000});

            const share = row.getByTestId('ea-asset-share-input');
            // AN-24: ausdrücklich auf das Feld warten, nicht nur auf die Karte.
            await expect(share).toBeVisible({timeout: 20_000});
            await share.fill('50');
            await expect(row.getByRole('button', {name: 'Nutzungseinlage buchen'})).toHaveCount(0);
            await expect(row.getByRole('button', {name: 'Beleg der Nutzungseinlage erzeugen'})).toHaveCount(0);

            // AN-06: der gültige Entwurf liest „Speichern folgt …", bis der
            // Debounce feuert — danach „Gespeichert".
            await expect(row.getByTestId('ea-asset-share-state'))
                .toContainText('Speichern folgt', {timeout: 5_000});
            await expect(row.getByTestId('ea-asset-share-state'))
                .toContainText('Gespeichert', {timeout: 15_000});
            await expect(main.getByTestId('ea-share-simulation-preview')).toHaveCount(0);

            const assetsResponse = await page.request.get('/api/management/ea/assets', {headers});
            expect(assetsResponse.ok()).toBe(true);
            const assetsBody = await assetsResponse.json() as {assets: Array<{id: number; business_share: number}>};
            expect(assetsBody.assets.find((candidate) => candidate.id === asset.id)?.business_share).toBe(50);

            // NE-08: die Automatik läuft serverseitig — nach der
            // Anteilsänderung trägt die Jahreszeile des laufenden Jahres den angelegten
            // Beleg und die gebuchte Ausgabe (ea_entry_id), ohne dass die
            // UI einen Buchungsschritt anbietet.
            await expect.poll(async () => {
                const planResponse = await page.request.get(`/api/management/ea/assets/${asset.id}/plan`, {headers});
                if (!planResponse.ok()) return false;
                const planBody = await planResponse.json() as {
                    asset: {years: Array<{
                        year: number;
                        ea_entry_id: number | null;
                        nutzungseinlage_beleg_created_at: string | null;
                    }>};
                };
                const currentRow = planBody.asset.years.find((candidate) => candidate.year === year);
                return currentRow?.ea_entry_id !== null && currentRow?.ea_entry_id !== undefined
                    && currentRow?.nutzungseinlage_beleg_created_at !== null;
            }, {timeout: 20_000}).toBe(true);
        });

    // AN-25: Leer- und Vorjahresgrund sind getrennte Tests mit je eigener
    // Vorbedingung. Güter gehören zur Marke, nicht zum User; die CI-Shards
    // teilen dieselbe Datenbank mit parallelen admin/ea-Specs. Fremde Güter
    // werden nicht angefasst — erfüllt eine Vorbedingung kein Lauf, skippt
    // nur dieser eine Test mit genanntem Grund; der andere Zweig läuft
    // trotzdem (vorher hat ein voller Brand beide Zweige übersprungen).
    test('deaktiviert „Aus Vorjahr übernehmen" im leeren Verzeichnis (#246)',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);

            const before = await page.request.get('/api/management/ea/assets?scope=nutzungseinlage', {headers});
            expect(before.ok(), await before.text()).toBe(true);
            const existing = await before.json() as {assets: Array<{id: number}>};
            test.skip(
                existing.assets.length > 0,
                'brand-wide directory is shared with parallel EA specs; #246 empty state is pinned by EaAssetsPanel Vitest',
            );

            const main = await openPrivateAssets(page);
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            await expect(panel.getByText(/keine Anlagen erfasst/)).toBeVisible({timeout: 20_000});

            const carryOver = panel.getByTestId('ea-carry-over');
            await expect(carryOver).toBeDisabled();
            await expect(carryOver).toHaveAttribute('aria-describedby', 'ea-carry-over-hint');
            const reason = panel.getByTestId('ea-carry-over-empty-reason');
            await expect(reason).toBeVisible();
            await expect(reason).toContainText('keine Güter, für die das Vorjahr übernommen werden könnte');
            await expect(panel.getByTestId('ea-carry-over-hint')).toContainText('Aus Vorjahr übernehmen');
        });

    test('deaktiviert „Aus Vorjahr übernehmen" ohne Vorjahreszeile mit Vorjahresgrund (#386, AN-25)',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);

            // Vorbedingung dieses Zweigs: kein Nutzungseinlagen-Gut der
            // Marke trägt eine Zeile aus 2025 (sonst wäre der Button
            // berechtigt frei). Parallele Specs können das zwischen
            // Prüfung und Anzeige verändern — dann skippt nur dieser Test.
            const before = await page.request.get('/api/management/ea/assets?scope=nutzungseinlage', {headers});
            expect(before.ok(), await before.text()).toBe(true);
            const existing = await before.json() as {
                assets: Array<{years?: Array<{year: number}>}>;
            };
            const hasPreviousYearRow = existing.assets.some(
                (asset) => asset.years?.some((row) => row.year === 2025) ?? false,
            );
            test.skip(
                hasPreviousYearRow,
                'shared brand already has a 2025 Nutzungseinlage row from parallel specs; the carry-over button is legitimately enabled',
            );

            // #386: ein neu angelegtes Gut ohne Vorjahreszeile (Kauf 2026,
            // Paneljahr 2026) schaltet den Button nicht frei — der
            // Vorjahresgrund erscheint statt des Leergrunds.
            const name = `E2E-Leerzustand-${Date.now()}`;
            const created = await createPrivateAsset(page, headers, name, '2026-01-15', 3);
            expect(created.scope).toBe('nutzungseinlage');

            const main = await openPrivateAssets(page);
            const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
            await expect(visibleAsset(main, name)).toBeVisible({timeout: 20_000});
            await expect(panel.getByTestId('ea-carry-over-empty-reason')).toHaveCount(0);
            await expect(panel.getByTestId('ea-carry-over')).toBeDisabled();
            const noPreviousYear = panel.getByTestId('ea-carry-over-no-previous-year-reason');
            await expect(noPreviousYear).toBeVisible();
            await expect(noPreviousYear).toContainText('Für dieses Verzeichnis gibt es kein Vorjahr');
            await expect(noPreviousYear).toContainText('2025');
        });
});
