import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #262: a receipt number used by more than one booking is marked `mehrfach (n)`
 * on every affected row — in the desktop Buchungen table and in the compact
 * mobile cards. The count spans both directions, so the two rows of a
 * Leistungstausch (D-115) share one marker as well.
 *
 * The EA year picker offers only the years the server actually knows
 * (pinned/bookable/active/current). Each test reads those `<select>` options
 * after the page boots, chooses the largest one and writes its bookings into
 * that year through the real entries/leistungstausch API — no invented year,
 * no invented backend rule. Bookings are brand-wide, so other specs' rows can
 * share the chosen year; every row assertion below is scoped to the unique
 * receipts created here. The marker count itself is computed by the panel
 * across the whole year, which is exactly the behaviour under test.
 *
 * Panel locators stay inside <main> (D-10), the year selector inside <header>.
 *
 * Flaky history (CI 48877714936) — file:
 * frontend/tests/e2e/admin/ea/ea-entries-receipt-multiple.spec.ts
 * - "zählt über beide Richtungen, auch beim Leistungstausch (D-115)"
 *   Cause: first-attempt API create returned 422 instead of 201, retry green;
 *   the response body (= cause) was not logged at the time — the helpers now
 *   attach it as the expect message.
 */
test.describe('EAR mehrfach verwendete Belegnummern (#262)', {lock: 'ea-month-2026-05'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};
    let year: number;

    const month = 5;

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

    /** Choose the largest year that is really present in the banner `<select>`. */
    async function bootBuchungen(page: Page): Promise<Record<string, string>> {
        const headers = await login(page);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect).toBeVisible();
        const options = await yearSelect.evaluate((element) =>
            Array.from((element as HTMLSelectElement).options)
                .map((option) => Number(option.value))
                .filter((candidate) => Number.isInteger(candidate) && candidate > 0),
        );
        expect(options.length).toBeGreaterThan(0);
        year = Math.max(...options);
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        await page.getByRole('tab', {name: 'Buchungen'}).click();
        await expect(page.getByRole('main').getByRole('heading', {name: 'Buchungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        // #264: the fixtures live in May; the year scope keeps them visible.
        await page.getByRole('main').getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
        return headers;
    }

    /** The API writes bypass SWR; a reload refetches the chosen year's rows. */
    async function reloadBuchungen(page: Page): Promise<Locator> {
        await page.reload();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Buchungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        await expect(page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true}))
            .toHaveValue(String(year));
        return main;
    }

    async function createExpense(page: Page, headers: Record<string, string>, receipt: string): Promise<void> {
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 1,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                description: 'E2E mehrfach verwendete Belegnummer',
                receipt_no: receipt,
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    async function createBarter(page: Page, headers: Record<string, string>, receipt: string): Promise<void> {
        const response = await page.request.post('/api/management/ea/leistungstausch', {
            headers,
            data: {
                year,
                month,
                day: 1,
                description: 'E2E Leistungstausch',
                receipt_no: receipt,
                income: {type: 'Leistungstausch', amount_cents: 25000, business_share: 100},
                expense: {type: 'Leistungstausch', amount_cents: 25000, business_share: 100},
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    /** Die Zeile/Karte, die am jeweiligen Viewport tatsächlich gerendert wird. */
    function visibleRows(main: Locator, receipt: string): Locator {
        return main.locator('#ea-buchungen')
            .locator('article:visible, tr:visible')
            .filter({hasText: receipt});
    }

    test.describe('Buchungstabelle', () => {
        test.skip(({isMobile}) => isMobile, 'Die Buchungstabelle ist unterhalb von md ausgeblendet.');

        test('kennzeichnet jede Buchung mit identischer Belegnummer',
            {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
                const headers = await bootBuchungen(page);
                const unique = `E2E-EINZEL-${Date.now()}`;
                // Drei Buchungen tragen dieselbe Nummer; das Pendant bleibt unmarkiert.
                const repeated = `E2E-GLEICH-${Date.now()}`;
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, unique);

                const main = await reloadBuchungen(page);
                const table = main.getByTestId('ea-entries-section-expense').locator('table:visible');
                await expect(table).toBeVisible();

                const markedRows = table.getByRole('row').filter({hasText: repeated});
                await expect(markedRows).toHaveCount(3);
                for (let index = 0; index < 3; index += 1) {
                    const badge = markedRows.nth(index).getByTestId('ea-entry-receipt-multiple');
                    await expect(badge).toHaveText('mehrfach (3)');
                    await expect(badge).toHaveAttribute('title', `Beleg ${repeated} ist auf 3 Buchungen verwendet.`);
                }

                const uniqueRow = table.getByRole('row').filter({hasText: unique});
                await expect(uniqueRow).toHaveCount(1);
                await expect(uniqueRow.getByTestId('ea-entry-receipt-multiple')).toHaveCount(0);
            });
    });

    test.describe('Kompakte Karten', () => {
        test.skip(({isMobile}) => !isMobile, 'Die kompakten Karten werden nur unter md gerendert.');

        test('kennzeichnet jede Buchung mit identischer Belegnummer',
            {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
                const headers = await bootBuchungen(page);
                const repeated = `E2E-KARTEN-${Date.now()}`;
                const unique = `E2E-KARTEN-EINZEL-${Date.now()}`;
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, repeated);
                await createExpense(page, headers, unique);

                const main = await reloadBuchungen(page);
                const section = main.getByTestId('ea-entries-section-expense');
                const cards = section.locator('article:visible').filter({hasText: repeated});
                await expect(cards).toHaveCount(3);
                for (let index = 0; index < 3; index += 1) {
                    const badge = cards.nth(index).getByTestId('ea-entry-receipt-multiple');
                    await expect(badge).toBeVisible();
                    await expect(badge).toHaveText('mehrfach (3)');
                }

                const uniqueCard = section.locator('article:visible').filter({hasText: unique});
                await expect(uniqueCard).toHaveCount(1);
                await expect(uniqueCard.getByTestId('ea-entry-receipt-multiple')).toHaveCount(0);
            });
    });

    test('zählt über beide Richtungen, auch beim Leistungstausch (D-115)',
        {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
            const headers = await bootBuchungen(page);
            const receipt = `E2E-LT-MEHRFACH-${Date.now()}`;
            await createBarter(page, headers, receipt);

            const main = await reloadBuchungen(page);
            const rows = visibleRows(main, receipt);
            await expect(rows).toHaveCount(2, {timeout: 20_000});
            for (const row of [rows.filter({hasText: 'Einnahme'}), rows.filter({hasText: 'Ausgabe'})]) {
                await expect(row).toHaveCount(1);
                const badge = row.getByTestId('ea-entry-receipt-multiple');
                await expect(badge).toBeVisible();
                await expect(badge).toHaveText('mehrfach (2)');
                await expect(badge).toHaveAttribute('title', `Beleg ${receipt} ist auf 2 Buchungen verwendet.`);
            }
        });
});
