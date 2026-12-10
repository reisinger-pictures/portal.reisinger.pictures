import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #112/#377: the status cell of a private asset stays a short Beleg der Nutzungseinlage badge. A
 * click opens the read-only detail view with the PDF preview. Since #377 the
 * panel offers no form and no manual booking: changing the percentage creates
 * and books the Beleg in the background.
 *
 * The private asset is created through the real endpoint, because creating the
 * auto-generated Beleg der Nutzungseinlage is backend behaviour (#101) and the subject here is
 * the detail dialog. Locators stay scoped to <main> and to the asset's own
 * card (D-10); since #387 the card is the only markup at every width.
 */
test.describe('EAR Beleg der Nutzungseinlage — Read-Only-Details mit PDF-Vorschau (#112)', () => {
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

    async function createPrivateAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
    ): Promise<{id: number}> {
        const response = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                name,
                invoice_no: `EB-${name}`,
                supplier: 'Lieferant',
                purchase_date: '2026-01-15',
                cost_cents: 240000,
                useful_life_years: 3,
                business_share: 30,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
        return (await response.json() as {asset: {id: number}}).asset;
    }

    /**
     * #267/#384: die Nummer des Belegs der Nutzungseinlage kommt aus einer
     * gemeinsamen Reihe je Brand und Jahr und entsteht erst in der
     * Abschlussvorbereitung. Der Test darf sie deshalb nicht aus der Asset-ID
     * ableiten, sondern liest sie aus der Jahreszeile, die der Server nach der
     * Vorbereitung geschrieben hat.
     */
    async function nutzungseinlageBelegNumberOf(
        page: Page,
        headers: Record<string, string>,
        assetId: number,
    ): Promise<string> {
        const prepared = await page.request.post('/api/management/ea/closing-preparation', {
            headers,
            data: {year: 2026},
        });
        expect(prepared.status(), await prepared.text()).toBe(200);
        // Eine Einzelabfrage gibt es nur für PUT/DELETE; die Liste liefert die
        // Jahreszeilen mit der vergebenen Nummer. Ohne Filter, weil der
        // Private-Status je nach Anlageweg an `scope` oder `is_nutzungseinlage`
        // hängt und der Filter sonst das eben angelegte Gut ausblendet.
        const response = await page.request.get('/api/management/ea/assets', {headers});
        expect(response.status(), await response.text()).toBe(200);
        const {assets} = await response.json() as {
            assets: Array<{id: number; years: Array<{year: number; nutzungseinlage_beleg_no: string | null}>}>;
        };
        const asset = assets.find((row) => row.id === assetId);
        expect(asset, 'Das angelegte Anlagegut steht in der Liste').toBeDefined();
        const year = (asset?.years ?? []).find((row) => row.year === 2026);
        expect(year?.nutzungseinlage_beleg_no).toMatch(/^NE-2026-\d{3,}$/);
        if (year?.nutzungseinlage_beleg_no === null || year?.nutzungseinlage_beleg_no === undefined) {
            throw new Error('Die Jahreszeile trägt keine Nummer des Belegs der Nutzungseinlage.');
        }
        return year.nutzungseinlage_beleg_no;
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

    /** The asset's card (#387: cards only at every viewport). */
    function visibleAsset(main: Locator, name: string): Locator {
        return main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
            .locator('article:visible')
            .filter({hasText: name})
            .first();
    }

    test('öffnet aus dem Status-Badge nur die lesende Vorschau ohne Formular (#377)',
        {tag: ['@feature:ea']}, async ({page}) => {
            const headers = await login(page);
            const name = `E2E-Beleg der Nutzungseinlage-${Date.now()}`;
            const asset = await createPrivateAsset(page, headers, name);
            const nutzungseinlageBelegNo = await nutzungseinlageBelegNumberOf(page, headers, asset.id);

            const main = await openPrivateAssets(page);
            const row = visibleAsset(main, name);
            await expect(row).toBeVisible({timeout: 20_000});

            // #101: die Statuszelle bleibt ein kurzes Badge; die Details stehen
            // im Titel und im Dialog.
            const badge = row.getByRole('button', {name: `Beleg der Nutzungseinlage ${nutzungseinlageBelegNo}`});
            await expect(badge).toBeVisible();
            await badge.click();

            const detail = main.getByTestId('ea-nutzungseinlage-beleg-detail-dialog');
            await expect(detail).toBeVisible();
            await expect(detail.getByRole('heading', {name: `Beleg der Nutzungseinlage ${nutzungseinlageBelegNo}`})).toBeVisible();

            const values = detail.getByTestId('ea-nutzungseinlage-beleg-detail-values');
            await expect(values).toContainText('Theoretische AfA');
            await expect(values).toContainText('Betriebliche Nutzung');
            await expect(values).toContainText('Beleg der Nutzungseinlage');
            await expect(values).toContainText('Erstellt am');

            // Read-only: die Vorschau ist da, es gibt kein Eingabefeld.
            const preview = detail.getByTestId('ea-nutzungseinlage-beleg-detail-preview');
            await expect(preview).toHaveAttribute('src', /\/api\/management\/ea\/pdf\/nutzungseinlage_beleg\?/);
            await expect(preview).toHaveAttribute('title', /Vorschau des Belegs der Nutzungseinlage/);
            await expect(preview).toBeVisible();
            await expect(detail.locator('input, select, textarea')).toHaveCount(0);

            // #377: rein lesend — kein Bearbeiten-Schritt und kein manuelles
            // Buchungsformular. Der Beleg entsteht beim Anteilwechsel automatisch.
            await expect(detail.getByTestId('ea-nutzungseinlage-beleg-detail-edit')).toHaveCount(0);
            await expect(main.getByTestId('ea-nutzungseinlage-beleg-dialog')).toHaveCount(0);
            await expect(main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]'))
                .toHaveText(/automatisch im Hintergrund/);
        });
});
