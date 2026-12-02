import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #101: at desktop/tablet width the asset directory must fit its own container.
 * The regression was a private asset whose long status text and stacked
 * actions pushed the table wider than the panel, so the last column ("Belege")
 * was only reachable by scrolling sideways.
 *
 * jsdom applies no layout, so a Vitest case cannot see this: the table's
 * clientWidth/scrollWidth are both 0 there. This spec measures the rendered
 * box at 864 px in a real browser: the overflow container around the table has
 * no horizontal overflow, and the "Belege" header ends inside that container.
 * The width budget is a measured property of the built CSS, not a literal
 * asserted here — CI re-measures the geometry on every run. Narrower desktop
 * widths remain a separate, already documented follow-up and are not part of
 * this pin.
 *
 * Locators stay scoped to <main> and the asset's own row (D-10).
 */
test.describe('EAR Anlagentabelle ohne horizontalen Überlauf (#101)', () => {
    test.use({ viewport: {width: 864, height: 1024} });

    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        test.skip(
            test.info().project.name !== 'Desktop Chrome',
            'Der Viewport ist auf 864×1024 gepinnt; der Mobile-Lauf wäre dasselbe Duplikat.',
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

    test('hält Tabelle und Beleg-Spalte bei 864 px im Container',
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

            const geometry = await table.evaluate((element) => {
                // Die Tabelle sitzt in `.mt-3.md:overflow-x-auto`; im Desktop-
                // Band ist `overflow-x: auto` aktiv, also ist dieser Container
                // die Messgrenze für „kein Seitwärts-Scrollen".
                const container = element.closest('div[class*="overflow-x-auto"]') as HTMLElement | null;
                const header = Array.from(element.querySelectorAll('th'))
                    .find((cell) => cell.textContent?.trim() === 'Belege') as HTMLElement | undefined;
                const containerRect = container?.getBoundingClientRect();
                const headerRect = header?.getBoundingClientRect();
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
                    headerText: header?.textContent?.trim() ?? null,
                    headerRight: headerRect?.right ?? null,
                    containerRight: containerRect?.right ?? null,
                    columns,
                };
            });

            expect(geometry.hasContainer, 'overflow container fehlt').toBe(true);
            expect(geometry.headerText).toBe('Belege');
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

            // Die letzte Spalte endet innerhalb des sichtbaren Containers.
            expect(geometry.headerRight).not.toBeNull();
            expect(geometry.containerRight).not.toBeNull();
            expect(geometry.headerRight!,
                'Belege-Spalte liegt rechts außerhalb des sichtbaren Containers')
                .toBeLessThanOrEqual(geometry.containerRight! + 1);

            // Zusätzlich: der Header ist im Viewport sichtbar und trägt den
            // erwarteten Namen. Auf der langen Seite liegt die Tabelle nach dem
            // Aufbau vertikal außerhalb des Viewports; der Header wird deshalb
            // selbst in den sichtbaren Bereich gescrollt, damit die Prüfung
            // seine Sichtbarkeit misst und nicht die Scroll-Position nach dem
            // Aufbau.
            const receiptsHeader = main.getByRole('columnheader', {name: 'Belege'});
            await receiptsHeader.scrollIntoViewIfNeeded();
            await expect(receiptsHeader).toBeInViewport();
        });
});
