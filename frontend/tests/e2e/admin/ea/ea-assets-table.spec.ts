import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #101: at desktop width the asset directory must fit its own container.
 * The regression was a private asset whose long status text and stacked
 * actions pushed the table wider than the panel, so its last column was only
 * reachable by scrolling sideways. Since #373/#377 the receipt assignment lives
 * in a full-width sub-row below each asset instead of a "Belege" column.
 *
 * jsdom applies no layout, so a Vitest case cannot see this: the table's
 * clientWidth/scrollWidth are both 0 there. This spec measures the rendered
 * box at 1536 px in a real browser — the smallest `2xl` width at which the
 * table renders. Below `2xl` the asset cards replace the table, so the table
 * is deliberately not measured there. The overflow container around the table
 * has no horizontal overflow, and the receipt sub-row ends inside it.
 * The width budget is a measured property of the built CSS, not a literal
 * asserted here — CI re-measures the geometry on every run.
 *
 * Locators stay scoped to <main> and the asset's own row (D-10).
 */
test.describe('EAR Anlagentabelle ohne horizontalen Überlauf (#101)', () => {
    test.use({ viewport: {width: 1536, height: 1024} });

    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        test.skip(
            test.info().project.name !== 'Desktop Chrome',
            'Der Viewport ist auf 1536×1024 gepinnt; der Mobile-Lauf wäre dasselbe Duplikat.',
        );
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

    /**
     * A private asset is the reported worst case: it carries the Beleg der Nutzungseinlage
     * status badge plus the full action column at the narrow end of the
     * desktop layout.
     */
    async function createPrivateAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
    ): Promise<void> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `R-${name}`,
                supplier: 'Lieferant',
                purchase_date: '2026-01-15',
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 30,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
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

    test('hält Tabelle und Beleg-Zeile bei 1536 px im Container',
        {tag: ['@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const name = `E2E-Tabelle-${Date.now()}`;
            await createPrivateAsset(page, headers, name);

            const main = await openPrivateAssets(page);
            const row = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
                .locator('article:visible, tr:visible')
                .filter({hasText: name})
                .first();
            await expect(row).toBeVisible({timeout: 20_000});

            const table = main.getByTestId('ea-assets-table');
            await expect(table).toBeVisible();

            // #373/#377: die Beleg-Zuordnung steht in einer eigenen Zeile direkt
            // nach der Asset-Zeile, nicht mehr in einer "Belege"-Spalte.
            const receiptRow = row.locator('xpath=following-sibling::tr[1]');
            // Die Liste ist ohne angehängten Beleg leer und damit ohne Box —
            // geprüft wird ihre Präsenz, der Picker ist immer sichtbar.
            await expect(receiptRow.getByTestId('ea-asset-documents')).toHaveCount(1);
            await expect(receiptRow.getByRole('combobox')).toBeVisible();
            const attachButton = receiptRow.getByRole('button', {name: 'Beleg anhängen'});
            await expect(attachButton).toBeVisible();
            await expect(main.getByRole('columnheader', {name: 'Belege'})).toHaveCount(0);

            const geometry = await table.evaluate((element, assetName) => {
                // Die Tabelle sitzt in `.mt-3.md:overflow-x-auto`; im Desktop-
                // Band ist `overflow-x: auto` aktiv, also ist dieser Container
                // die Messgrenze für „kein Seitwärts-Scrollen".
                const container = element.closest('div[class*="overflow-x-auto"]') as HTMLElement | null;
                const assetRow = Array.from(element.querySelectorAll('tbody tr'))
                    .find((candidate) => candidate.textContent?.includes(assetName)) as HTMLTableRowElement | undefined;
                const documentsRow = assetRow?.nextElementSibling as HTMLTableRowElement | null;
                const containerRect = container?.getBoundingClientRect();
                const documentsRight = documentsRow?.getBoundingClientRect().right ?? null;
                // Bei einem erneuten Überlauf nennt die Assertions-Nachricht
                // die Spalte, die den Haushalt sprengt, statt nur zwei Zahlen.
                const columns = Array.from(element.querySelectorAll('thead th')).map((cell) => ({
                    label: cell.textContent?.trim() ?? '',
                    width: (cell as HTMLElement).getBoundingClientRect().width,
                }));

                return {
                    hasContainer: container !== null,
                    containerClientWidth: container?.clientWidth ?? 0,
                    containerScrollWidth: container?.scrollWidth ?? 0,
                    tableClientWidth: element.clientWidth,
                    tableScrollWidth: element.scrollWidth,
                    hasDocumentsRow: documentsRow !== null && documentsRow !== undefined,
                    documentsRight,
                    containerRight: containerRect?.right ?? null,
                    columns,
                };
            }, name);

            expect(geometry.hasContainer, 'overflow container fehlt').toBe(true);
            expect(geometry.hasDocumentsRow, 'Beleg-Zeile fehlt in der Tabelle').toBe(true);
            // Die Messung ist nur aussagekräftig, wenn der Container Breite hat.
            expect(geometry.containerClientWidth).toBeGreaterThan(0);
            expect(geometry.tableClientWidth).toBeGreaterThan(0);

            // Kein horizontaler Überlauf — weder im Scroll-Container noch in
            // der Tabelle selbst.
            expect(geometry.containerScrollWidth,
                `Anlagentabelle läuft im Container horizontal über: ${JSON.stringify(geometry.columns)}`)
                .toBeLessThanOrEqual(geometry.containerClientWidth + 1);
            expect(geometry.tableScrollWidth,
                'Anlagentabelle ist breiter als ihre eigene Box')
                .toBeLessThanOrEqual(geometry.tableClientWidth + 1);

            // Die Beleg-Zeile endet innerhalb des sichtbaren Containers — der
            // Nachfolger der alten Prüfung, dass die letzte Spalte im Container
            // endet.
            expect(geometry.documentsRight).not.toBeNull();
            expect(geometry.containerRight).not.toBeNull();
            expect(geometry.documentsRight!,
                'Beleg-Zeile liegt rechts außerhalb des sichtbaren Containers')
                .toBeLessThanOrEqual(geometry.containerRight! + 1);

            // Zusätzlich: die Beleg-Zeile ist im Viewport sichtbar. Auf der
            // langen Seite liegt die Tabelle nach dem Aufbau vertikal außerhalb
            // des Viewports; die Zeile wird deshalb selbst in den sichtbaren
            // Bereich gescrollt, damit die Prüfung ihre Sichtbarkeit misst und
            // nicht die Scroll-Position nach dem Aufbau.
            await attachButton.scrollIntoViewIfNeeded();
            await expect(attachButton).toBeInViewport();
        });
});
