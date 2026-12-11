import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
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
        await expect(activeCard.getByText('Ausgaben betrieblich', { exact: true })).toBeVisible();

        // Nach einer Monatswahl klappt die Leiste wieder zu und der Inhalt steht
        // erneut im ersten Viewport — die Liste schiebt ihn nicht dauerhaft weg.
        await monthRail.getByTestId('ea-month-option-3').click();
        await expect(page).toHaveURL(/monat=3(?:&|$)/);
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeHidden();
        await expect(main.getByText('Monatsübersicht', { exact: true })).toBeInViewport();
    });

    // BE-12: im Tablet-Band zeigt das Buchungen-Panel die Kartenansicht (kein
    // horizontal scrollbares Tabellen-Band), und der Buchungsdialog hält
    // Kopf und Fuß sticky im ersten Viewport.
    test('zeigt Buchungen als Karten und den Dialog-Fuß im ersten Viewport (BE-12)',
        { tag: ['@feature:ea-tablet-rail', '@regression'] }, async ({ page }) => {
            const superAdmin = await helper.createIsolatedUser('super_admin');
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            await new SidebarHelper(page).navigateTo('EA Rechnung');

            // Größtes angebotenes Jahr lesen statt eines zu erfinden (Muster aus
            // ea-entries-receipt-multiple.spec.ts) und eine Mai-Buchung per API
            // anlegen; Reload holt sie frisch in die Liste.
            const yearSelect = page.getByRole('banner').getByRole('combobox', { name: 'Jahr', exact: true });
            await expect(yearSelect).toBeVisible();
            const options = await yearSelect.evaluate((element) =>
                Array.from((element as HTMLSelectElement).options)
                    .map((option) => Number(option.value))
                    .filter((candidate) => Number.isInteger(candidate) && candidate > 0),
            );
            expect(options.length).toBeGreaterThan(0);
            const year = Math.max(...options);
            await yearSelect.selectOption(String(year));
            await expect(yearSelect).toHaveValue(String(year));

            const receipt = `E2E-TABLET-${Date.now()}`;
            const created = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year, month: 5, day: 1, direction: 'expense', kind_type: 'Software',
                    category: 'Software', business_share: 100, amount_cents: 10000,
                    description: 'E2E Tablet-Karte', receipt_no: receipt,
                },
            });
            expect(created.status()).toBe(201);

            await page.getByRole('tab', { name: 'Buchungen' }).click();
            const main = page.getByRole('main');
            await expect(main.getByRole('heading', { name: 'Buchungen', exact: true }))
                .toBeVisible({ timeout: 30_000 });
            await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
            await page.reload();
            await expect(main.getByRole('heading', { name: 'Buchungen', exact: true }))
                .toBeVisible({ timeout: 30_000 });

            // BE-12: bei 864 px ist die Karte sichtbar, die Tabelle ausgeblendet.
            const section = main.getByTestId('ea-entries-section-expense');
            await expect(section.locator('article:visible').filter({ hasText: receipt })).toHaveCount(1);
            await expect(section.locator('table:visible')).toHaveCount(0);

            await main.getByRole('button', { name: '+ Ausgabe' }).click();
            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog).toBeVisible();
            const dialogBox = await dialog.boundingBox();
            expect(dialogBox).not.toBeNull();
            expect(dialogBox!.width).toBeLessThanOrEqual(864 - 32);

            // Sticky Fuß: Speichern ist ohne Scrollen im Viewport (1024 px hoch).
            const save = dialog.getByRole('button', { name: 'Buchung speichern' });
            await expect(save).toBeInViewport();

            await dialog.getByRole('button', { name: 'Schließen' }).click();
            await expect(dialog).toHaveCount(0);
        });
});
