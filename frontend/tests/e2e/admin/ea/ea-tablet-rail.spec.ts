import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Regression pin for #167: between `md` (768 px) and `lg` (1024 px) the twelve
 * month cards stacked above `<main>`, so at 864 px no target content was in the
 * first viewport. The #155 collapse only covered the phone band.
 *
 * The rail now collapses below `lg` as well, which also keeps the taller
 * month cards of #182 from pushing the content down. The phone fix stays as it
 * was; this spec pins the tablet band at the reported width.
 */
test.describe('EAR-Cockpit im Tablet-Band 864 px (#167)', () => {
    test.use({ viewport: { width: 864, height: 1024 } });

    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        test.skip(
            test.info().project.name !== 'Desktop Chrome',
            'Der Viewport ist auf 864×1024 gepinnt; der Mobile-Lauf wäre dasselbe Duplikat.',
        );
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('lässt den Inhalt bei 864 px im ersten Viewport beginnen', { tag: ['@feature:ea-tablet-rail'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const monthRail = page.getByRole('complementary', { name: 'Monate' });
        const toggle = monthRail.getByTestId('ea-months-toggle');
        const main = page.getByRole('main');

        // Wie auf dem Telefon: eine Zusammenfassungszeile statt zwölf Karten.
        await expect(toggle).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeHidden();

        // Der Zielinhalt beginnt im ersten Viewport, ohne Scrollen.
        await expect(main).toBeInViewport();
        await expect(main.getByText('Monatsübersicht', { exact: true })).toBeInViewport();
        await expect(main.getByRole('heading', { name: 'Buchungen', level: 2 })).toBeInViewport();

        // Aufgeklappt nennt jede Karte Saldo, Einnahmen und Ausgaben (#182).
        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        const activeCard = monthRail.locator('button[aria-pressed="true"]');
        await expect(activeCard).toHaveCount(1);
        await expect(activeCard.getByText('Saldo', { exact: true })).toBeVisible();
        await expect(activeCard.getByText('Einnahmen', { exact: true })).toBeVisible();
        await expect(activeCard.getByText('Ausgaben', { exact: true })).toBeVisible();

        // Nach einer Monatswahl klappt die Leiste wieder zu und der Inhalt steht
        // erneut im ersten Viewport — die Liste schiebt ihn nicht dauerhaft weg.
        await monthRail.getByTestId('ea-month-option-3').click();
        await expect(page).toHaveURL(/monat=3(?:&|$)/);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeHidden();
        await expect(main.getByText('Monatsübersicht', { exact: true })).toBeInViewport();
    });
});
