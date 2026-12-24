import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * Regression pin: the contract list table used `w-full` only, so its columns
 * shrank on a phone and the "Erstellt" date was clipped at the
 * viewport edge instead of scrolling inside the existing `overflow-x-auto`
 * container. Measured at the reported mobile width: the table is genuinely
 * wider than its container and the date is fully revealed after scrolling.
 * The viewport comes from test.use() — page.setViewportSize() is forbidden by
 * the E2E lint rules. All locators are scoped to <main>.
 */
test.describe('Contract list horizontal scroll on mobile', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        test.skip(
            test.info().project.name !== 'Mobile Chrome',
            'Viewport is pinned to 390×844; the Desktop run would duplicate the same measurement.',
        );
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Erstellt-Spalte ist per horizontalem Scroll erreichbar', { tag: ['@regression', '@mobile'] }, async ({ page, request }) => {
        const cookie = await helper.loginAs(superAdmin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                terms_html: `<p>Mobile Tabelle ${suffix}</p>`,
                items: [{ type: 'item', description: `Shooting ${suffix}`, qty: 1, price: 10000, notes: '' }],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { contract } = await createRes.json() as { contract: { id: string } };
        helper.trackContract(contract.id);

        await new AuthHelper(page).login(superAdmin.email);
        await new SidebarHelper(page).navigateTo('Verträge');

        const main = page.locator('main');
        const table = main.getByRole('table').filter({
            has: page.getByRole('columnheader', { name: 'Erstellt', exact: true }),
        });
        await expect(table).toBeVisible();
        // Party roles are fixed since #508 and cannot identify a contract;
        // the row carries the contract id from the create response.
        await expect(table.getByTestId(`contract-row-${contract.id}`)).toBeVisible();

        const overflow = await table.evaluate((element) => {
            const container = element.parentElement as HTMLElement;
            return {
                hasOverflowContainer: container?.classList.contains('overflow-x-auto') ?? false,
                tableScrollWidth: element.scrollWidth,
                containerClientWidth: container?.clientWidth ?? 0,
                containerScrollWidth: container?.scrollWidth ?? 0,
            };
        });
        expect(overflow.hasOverflowContainer).toBe(true);
        expect(overflow.containerClientWidth).toBeGreaterThan(0);
        expect(overflow.tableScrollWidth, 'Die Tabelle muss breiter als ihr Scroll-Container sein.')
            .toBeGreaterThan(overflow.containerClientWidth);
        expect(overflow.containerScrollWidth, 'Der Container muss tatsächlich horizontal scrollen.')
            .toBeGreaterThan(overflow.containerClientWidth);

        const revealed = await table.evaluate((element) => {
            const container = element.parentElement as HTMLElement;
            container.scrollLeft = container.scrollWidth;
            // #531: Titel, Kunde(n), Summe, Status, Typ, Erstellt, Aktionen.
            const dateCell = element.querySelector('tbody tr td:nth-child(6)') as HTMLElement | null;
            const cellRect = dateCell?.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            return {
                scrollLeft: container.scrollLeft,
                date: dateCell?.textContent?.trim() ?? '',
                cellLeft: cellRect?.left ?? 0,
                cellRight: cellRect?.right ?? 0,
                containerLeft: containerRect.left,
                containerRight: containerRect.right,
            };
        });
        expect(revealed.scrollLeft).toBeGreaterThan(0);
        expect(revealed.date).toMatch(/^\d{1,2}\.\d{1,2}\.\d{4}$/);
        expect(revealed.cellLeft).toBeGreaterThanOrEqual(revealed.containerLeft - 1);
        expect(revealed.cellRight, 'Die Erstellt-Spalte bleibt rechts abgeschnitten.')
            .toBeLessThanOrEqual(revealed.containerRight + 1);
    });
});
