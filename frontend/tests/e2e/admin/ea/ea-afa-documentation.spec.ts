import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * F12 (#201)/D-133: the AfA column carries a permanently visible, compact hint
 * in the private directory because the explanatory sentence above the table
 * scrolls out of view. Since D-133 the hint names the booking date (the capped
 * business share is booked as an expense on 31 December); business assets share
 * the same AfA column but no longer need a separate documentation label.
 *
 * Locators stay scoped to <main> and the panel's own markup (D-10). The AfA
 * label is a table header from `md` and a card term below it, so the locator
 * follows the visible one instead of depending on a fixed viewport.
 */
test.describe('EAR AfA-Spalte — dauerhafter Hinweis auf die Ausgabe (#201, D-133)', () => {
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

    async function createAsset(
        page: Page,
        headers: Record<string, string>,
        name: string,
        businessShare: number,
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
                business_share: businessShare,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    async function openPrivateAssets(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Nutzungseinlagen', exact: true}).click();

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Nutzungseinlagen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
    }

    test('hält den Hinweis auf die Ausgabe an der AfA-Spalte sichtbar und lässt Tooltip und Kleinsatz stehen',
        {tag: ['@feature:ea-afa-documentation']}, async ({page}) => {
            const headers = await login(page);
            const privateName = `E2E-AfA-Doku-${Date.now()}`;
            await createAsset(page, headers, privateName, 30);
            await createAsset(page, headers, `E2E-AfA-Betrieb-${Date.now()}`, 100);

            const panel = await openPrivateAssets(page);
            const afaColumn = panel.locator('th:visible, dt:visible')
                .filter({hasText: 'AfA 2026'}).first();
            const badge = afaColumn.getByTestId('ea-afa-documentation-badge');
            await expect(badge).toBeVisible({timeout: 20_000});
            await expect(badge).toContainText('Ausgabe am 31.12.');
            await expect(badge).toHaveAttribute('title', /AfA-Ausgabe gebucht/);

            // Der vorhandene Tooltip und der Kleinsatz bleiben erhalten.
            const row = panel.locator('article:visible, tr:visible')
                .filter({hasText: privateName}).first();
            await expect(row).toBeVisible({timeout: 20_000});
            await expect(row.getByTestId('ea-asset-status-badge'))
                .toHaveAttribute('title', /Theoretische AfA.*Nutzung.*Beleg der Nutzungseinlage/);
            // #377: die Einleitung nennt die Höhe der Nutzungseinlage und die
            // automatische Entstehung von Beleg und Buchung — keine manuelle Aktion.
            const directoryIntro = panel.getByText(/Die Höhe der Nutzungseinlage wird linear abgeschrieben/);
            await expect(directoryIntro).toContainText('entstehen automatisch im Hintergrund');
            await expect(directoryIntro).not.toContainText('Nutzungseinlage buchen');
            await expect(directoryIntro).not.toContainText('AfA-Ausgabe');

            // Gebuchte betriebliche AfA ist gewinnwirksam: dort steht der Hinweis nicht.
            await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
            const business = page.getByRole('main')
                .locator('[data-testid="ea-assets-panel"][data-scope="business"]');
            await expect(business.getByRole('heading', {name: 'Anlagenverzeichnis', exact: true}))
                .toBeVisible();
            await expect(business.getByTestId('ea-afa-documentation-badge')).toHaveCount(0);
        });
});
