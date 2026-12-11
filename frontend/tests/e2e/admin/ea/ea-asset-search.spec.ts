import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * AN-01 (#410): das Anlagenverzeichnis ist durchsuchbar und sortierbar.
 * Zwei Güter mit zeitgestempelten Namen werden per API angelegt; die Suche
 * läuft über den eindeutigen Namensstamm, sodass andere Güter des geteilten
 * Brands die Aussagen nicht verwässern. Alle Locatoren sind über <main> und
 * das Panel des Verzeichnisses gescoped (D-10); Navigation nur über die UI.
 */
test.describe('EAR Anlagenverzeichnis — Suche und Sortierung (AN-01)', () => {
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

    async function createBusinessAsset(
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
                business_share: 100,
                method: 'linear',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    function businessPanel(main: Locator): Locator {
        return main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
    }

    test('filtert nach Name, sortiert und setzt die Suche über den Leer-Treffer zurück',
        {tag: ['@regression', '@feature:ea-assets']}, async ({page}) => {
            const headers = await login(page);
            const stamp = Date.now();
            // Der Stempel steht VOR dem Namensteil, damit `E2E-Suche-<stamp>`
            // wirklich ein gemeinsames Präfix beider Güter ist. Mit dem Stempel
            // am Ende traf die Sammelsuche in Zeile 84 keinen Namen mehr
            // (0 statt 2 Treffer), obwohl beide Karten gerendert waren.
            const zeta = `E2E-Suche-${stamp}-Zeta`;
            const alpha = `E2E-Suche-${stamp}-Alpha`;
            await createBusinessAsset(page, headers, zeta);
            await createBusinessAsset(page, headers, alpha);

            const main = page.getByRole('main');
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
            // `businessPanel` ist bereits das Panel selbst (Testid + data-scope am
            // selben Element); ein zweites getByTestId suchte einen nicht
            // existierenden Nachfahren (CI 48601226862).
            const panel = businessPanel(main);
            await expect(panel).toBeVisible();

            const search = panel.getByTestId('ea-asset-search');
            await search.fill(alpha);
            await expect(panel.locator('article:visible').filter({hasText: alpha})).toHaveCount(1, {timeout: 15_000});
            await expect(panel.locator('article:visible').filter({hasText: zeta})).toHaveCount(0);
            expect(await panel.getByTestId('ea-asset-search-count').textContent())
                .toContain('1 von');

            // Sortierung wirkt auf der gefilterten Menge (hier: beide Treffer).
            // #435: der Standard ist „Name A–Z" (Wert `default`).
            await search.fill(`E2E-Suche-${stamp}`);
            await expect(panel.locator('article:visible')).toHaveCount(2, {timeout: 15_000});
            await panel.getByTestId('ea-asset-sort').selectOption('default');
            const headings = panel.locator('article:visible h3');
            await expect(headings.first()).toBeVisible();
            expect(await headings.nth(0).textContent()).toBe(alpha);
            expect(await headings.nth(1).textContent()).toBe(zeta);

            // Kein Treffer ist vom leeren Verzeichnis unterschieden und zurücksetzbar.
            await search.fill(`E2E-Suche-gibtsnicht-${stamp}`);
            await expect(panel.getByTestId('ea-assets-search-empty')).toBeVisible({timeout: 15_000});
            await expect(panel.locator('article:visible')).toHaveCount(0);
            await panel.getByTestId('ea-asset-search-reset').click();
            await expect(search).toHaveValue('');
            await expect(panel.getByTestId('ea-assets-cards')).toBeVisible();
        });
});
