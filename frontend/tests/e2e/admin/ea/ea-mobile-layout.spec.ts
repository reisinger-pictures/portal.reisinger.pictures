import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Regression pin for #155 (UX-03): at 390×844 the EAR cockpit pushed its
 * content off the screen.
 *
 * Reported defects, each measured below:
 *  - the `<h1>` wrapped to three lines,
 *  - the tab strip clipped at "Anlagen…" with no hint that it scrolls,
 *  - twelve month cards filled the viewport before `<main>`.
 *
 * jsdom applies no CSS, so the Vitest spec can only inspect class lists. This
 * spec measures the rendered layout at the reported viewport. The viewport is
 * pinned here, so the Desktop project is skipped instead of re-running the
 * same measurement with a desktop user agent.
 *
 * `macht jeden Tab über die sichtbare Scroll-Affordanz erreichbar` was reported
 * as flaky (CI run 46301164650, Mobile EA/Public) and is fixed at the cause
 * instead of a longer timeout: the strip scrolls smoothly, and the retry loop
 * clicked again after the first animation frame, which restarted the animation
 * from the current offset. Six clicks moved the strip by 296 of 918 px. The
 * loop now waits for the offset to settle after each click; the product code is
 * unchanged, the arrows work as specified.
 */
test.describe('EAR-Cockpit auf 390×844 (#155)', () => {
    test.use({ viewport: { width: 390, height: 844 } });

    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        test.skip(
            test.info().project.name !== 'Mobile Chrome',
            'Der Viewport ist auf 390×844 gepinnt; der Desktop-Lauf wäre dasselbe Duplikat.',
        );
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('hält Titel und Inhalt im ersten Viewport', { tag: ['@feature:ea', '@mobile'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        // Der Titel belegte drei Zeilen. Gemessen wird die gerenderte Höhe gegen
        // die berechnete Zeilenhöhe; ein `normal`-Wert ergäbe NaN und ließe die
        // Assertion bewusst scheitern statt stillschweigend durchzugehen.
        const heading = page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 });
        await expect(heading).toBeVisible();
        const renderedLines = await heading.evaluate((element) => {
            const style = getComputedStyle(element);
            return element.getBoundingClientRect().height / parseFloat(style.lineHeight);
        });
        expect(renderedLines).toBeLessThanOrEqual(2.1);

        // Vorher füllten zwölf Monatskarten den Viewport, bevor überhaupt Inhalt
        // begann. Jetzt muss `<main>` samt Monatsüberschrift ohne Scrollen
        // sichtbar sein.
        const main = page.getByRole('main');
        await expect(main).toBeInViewport();
        await expect(main.getByText('Monatsübersicht', { exact: true })).toBeInViewport();
    });

    test('macht jeden Tab über die sichtbare Scroll-Affordanz erreichbar', { tag: ['@feature:ea', '@mobile'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const tablist = page.getByRole('tablist');
        await expect(tablist).toBeVisible();

        const forward = page.getByRole('button', { name: 'Weitere Bereiche anzeigen' });
        const back = page.getByRole('button', { name: 'Vorherige Bereiche anzeigen' });

        // Beide Pfeile sind eingehängt, solange die Leiste überläuft. Am Rand
        // werden sie `aria-disabled` statt entfernt: die Leiste behält ihre
        // Breite, und der Tastaturfokus fällt am Rand nicht weg.
        await expect(forward).toBeVisible();
        await expect(back).toBeVisible();
        await expect(back).toHaveAttribute('aria-disabled', 'true');
        await expect(forward).not.toHaveAttribute('aria-disabled', 'true');

        const stripWidth = (await tablist.boundingBox())?.width ?? 0;
        expect(stripWidth).toBeGreaterThan(0);

        const scrollLeft = () => tablist.evaluate((element) => element.scrollLeft);

        /**
         * The strip scrolls smoothly, so a click while the previous animation is
         * still running restarts it from the current offset and only creeps
         * forward. Measured on CI (Mobile EA/Public: 296 of 918 px after six
         * clicks) and reproduced locally on the same tree, so this is a defect of
         * the test's timing, not of the affordance: the assertions below must
         * wait for the offset to stand still before the next click.
         */
        const waitForScrollToSettle = async () => {
            let previous = -1;
            await expect.poll(async () => {
                const current = await scrollLeft();
                const settled = current === previous;
                previous = current;
                return settled;
            }, {message: 'die Tab-Leiste hörte nicht auf zu scrollen'}).toBe(true);
        };

        await forward.click();
        await expect.poll(scrollLeft).toBeGreaterThan(0);
        await waitForScrollToSettle();

        // Kein Breitensprung beim Blättern, und der Rückweg ist bedienbar.
        expect((await tablist.boundingBox())?.width ?? 0).toBe(stripWidth);
        await expect(back).not.toHaveAttribute('aria-disabled', 'true');

        // Der letzte Tab ist allein über die Affordanz erreichbar — ohne den
        // automatischen Scroll, den Playwright beim Klicken selbst ausführt.
        const lastTab = page.getByRole('tab', { name: 'Einstellungen', exact: true });
        const isLastTabRevealed = () => lastTab.evaluate((element) => {
            const tab = element.getBoundingClientRect();
            const strip = element.parentElement?.getBoundingClientRect();
            if (!strip) return false;
            return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
        });

        // Six settled steps of 0.8 × clientWidth (222 px of 918 px overrun at
        // 390 px) reach the end of the strip with room to spare.
        for (let attempt = 0; attempt < 6; attempt += 1) {
            if (await isLastTabRevealed()) break;
            if (await forward.getAttribute('aria-disabled') === 'true') break;
            const before = await scrollLeft();
            await forward.click();
            await expect.poll(scrollLeft).not.toBe(before);
            await waitForScrollToSettle();
        }
        // Die Schleife misst vor dem letzten Klick; deshalb wird der Stand nach
        // dem Blättern neu abgefragt statt den Schleifenwert zu behaupten.
        await expect.poll(isLastTabRevealed, {
            message: 'der letzte Tab blieb außerhalb der sichtbaren Leiste',
        }).toBe(true);

        await lastTab.click();
        await expect(page).toHaveURL(/bereich=einstellungen(?:&|$)/);
        await expect(page.getByRole('main').getByRole('heading', { name: 'Unternehmensdaten' }))
            .toBeVisible({ timeout: 20_000 });
    });

    test('startet die Monatsliste eingeklappt und öffnet sie auf Wunsch', { tag: ['@feature:ea', '@mobile'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const monthRail = page.getByRole('complementary', { name: 'Monate' });
        const toggle = monthRail.getByTestId('ea-months-toggle');
        await expect(toggle).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeHidden();

        await toggle.click();
        await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeVisible();
        await expect(monthRail.getByTestId('ea-month-option-12')).toBeVisible();

        // Die Auswahl aus der aufgeklappten Liste wirkt weiter wie zuvor auf die
        // URL und die Monatsübersicht; danach klappt die Leiste wieder zu, damit
        // die Liste den Inhalt nicht erneut nach unten schiebt.
        await monthRail.getByTestId('ea-month-option-3').click();
        await expect(page).toHaveURL(/monat=3(?:&|$)/);
        await expect(page.getByRole('main').getByRole('heading', { name: /^März \d{4}$/ })).toBeVisible();
        await expect(toggle).toHaveAttribute('aria-expanded', 'false');
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeHidden();
    });

    test('zeigt Wareneingänge und gespeicherte Reisen als schmale Karten', { tag: ['@feature:ea', '@mobile'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', {name: 'Reisen', exact: true}).click();
        await expect(main.getByRole('heading', {name: 'Reisekosten', exact: true})).toBeVisible();
        await expect(main.getByLabel('Fahrzeug').locator('option').first()).toBeAttached();
        await main.getByLabel('Kilometer').fill('120');
        await main.getByLabel('Reisetage', {exact: true}).fill('2');
        await main.getByRole('button', {name: 'Reisekosten berechnen'}).click();
        await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();

        const tripReceipt = `E2E-MOBILE-TRIP-${Date.now()}`;
        await main.getByLabel('Belegnummer', {exact: true}).fill(tripReceipt);
        await main.getByRole('button', {name: 'Reise speichern', exact: true}).click();
        const tripCards = main.getByTestId('ea-travel-cards');
        await expect(tripCards).toBeVisible();
        await expect(tripCards).toContainText(tripReceipt);
        await expect(main.getByTestId('ea-travel-desktop-list')).toBeHidden();

        await page.getByRole('tab', {name: 'Wareneingang', exact: true}).click();
        const referenceResponse = await page.request.get('/api/management/ea/reference');
        expect(referenceResponse.ok()).toBe(true);
        const reference = await referenceResponse.json() as {expense_kinds: unknown[]};
        expect(reference.expense_kinds.length).toBeGreaterThan(0);
        await expect(main.getByRole('heading', {name: 'Wareneingang', exact: true})).toBeVisible();
        // No `exact: true`: a wrapped select's accessible name includes the
        // selected option's text ("Ausgaben-Art —"), so exact matching never
        // resolves the control at all — the 20 s wait in CI 48744236823 timed
        // out on the locator, not on the reference load (the travel flow above
        // already proved `useEaReference` delivered `vehicle_types`, and
        // ea-receipt-nowrap.spec.ts selects this same control without exact).
        const kind = main.getByLabel('Ausgaben-Art');
        // The API diagnostic above proves the kinds exist; reaching the select
        // is the panel's own SWR reference load (`useEaReference`), which is
        // asynchronous like the heading waits in this spec (20 s there). The
        // 5 s default expired in CI (48720670311) while the endpoint already
        // answered — the options render with the reference data, not with the
        // warehouse list that gates the heading.
        await expect(kind.locator('option').nth(1)).toBeAttached({timeout: 20_000});
        const warehouseReceipt = `E2E-MOBILE-WEB-${Date.now()}`;
        await main.getByLabel('Tag', {exact: true}).fill('1');
        await main.getByLabel('Betrag (€)', {exact: true}).fill('12,50');
        await main.getByLabel('Beschreibung', {exact: true}).fill('Mobiler Wareneingang');
        await main.getByLabel('Lieferant', {exact: true}).fill('E2E Lieferant');
        await main.getByLabel('Belegnummer', {exact: true}).fill(warehouseReceipt);
        await kind.selectOption({index: 1});
        await main.getByRole('button', {name: 'Wareneingang speichern'}).click();

        const warehouseCards = main.getByTestId('ea-warehouse-cards');
        await expect(warehouseCards).toBeVisible();
        await expect(warehouseCards).toContainText(warehouseReceipt);
        await expect(warehouseCards).toContainText('12,50');
        await expect(main.getByTestId('ea-warehouse-desktop-list')).toBeHidden();
    });
});
