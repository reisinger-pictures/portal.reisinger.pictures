import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #257 — das Datumsfeld des Stundenbuchs folgt dem Cockpit-Monat auch dann,
 * wenn der Monat innerhalb der Seite gewechselt wird. Der Pfad über die
 * Monatskarten muss zum selben Datum führen wie ein direkter URL-Aufruf.
 *
 * Der Vergleich läuft über die drei sichtbaren Quellen desselben Zustands:
 * URL-Parameter, Monatsüberschrift im <main> und Datumsfeld im <main>. Die
 * Monatskarten stehen in der <aside>-Landmarke und werden dort adressiert
 * (D-10). Der Tag ist bewusst nicht gepinnt: im laufenden Monat schlägt das
 * Formular den heutigen Tag vor, in allen anderen den 1.
 */
test.describe('EAR Stundenbuch — Datum folgt dem Monat (#257)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function selectMonth(page: Page, month: number): Promise<void> {
        const rail = page.getByRole('complementary', { name: 'Monate' });
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
    }

    test('wechselt 12 → 9 → 12 ohne Reload und übernimmt den Monat in das Datum',
        { tag: ['@regression', '@feature:ea-hours'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', { name: 'Monat', exact: true }).click();

            const main = page.getByRole('main');
            await expect(main.getByRole('heading', { name: 'Stundenbuch', exact: true }))
                .toBeVisible({ timeout: 30_000 });
            const date = main.getByLabel('Datum');
            const year = (await date.inputValue()).slice(0, 4);

            async function expectMonth(month: number, name: string): Promise<void> {
                await expect(page).toHaveURL(new RegExp(`[?&]monat=${month}(?:&|$)`));
                await expect(main.getByRole('heading', { name: `${name} ${year}`, exact: true }))
                    .toBeVisible();
                await expect(date).toHaveValue(
                    new RegExp(`^${year}-${String(month).padStart(2, '0')}-\\d{2}$`),
                );
            }

            await selectMonth(page, 12);
            await expectMonth(12, 'Dezember');

            await selectMonth(page, 9);
            await expectMonth(9, 'September');

            await selectMonth(page, 12);
            await expectMonth(12, 'Dezember');
        });
});
