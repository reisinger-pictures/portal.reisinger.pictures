import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Wave D — cross-panel regressions in the EAR cockpit.
 *
 * #248: the vehicle select in `EaTravelPanel` is driven by a reference that can
 * arrive after mount (tab switch, reload). RHF keeps its own field value, so a
 * late reference used to leave the select visually empty while the calculation
 * silently fell back to the first vehicle. The select must show a value from
 * the reference and the calculate button must agree — without changing the
 * calculation itself.
 *
 * #250: an application belongs to the whole business year. The panel says so,
 * the create form has no month control and the POST payload stays year-only.
 *
 * #258: the reconciliation status must say "berücksichtigte Buchungen", and the
 * KZ 9225 exclusion clause only belongs in the status when something was
 * actually excluded. In UV mode `sv_excluded_cents` is 0 even with a booked
 * 9225 entry, so the clause must disappear. Both branches are driven by a
 * READ-ONLY analytics response fixture (`page.route`): the E2E brand is shared
 * by both CI workers and `ea_sv_mode` is global, so writing settings would race
 * with concurrent specs. Only `sv_excluded_cents` is overridden in the browser's
 * real response — nothing is persisted.
 *
 * D-10: every panel locator is scoped to `<main>`; the tab strip is its sibling.
 * SPA navigation happens through tab clicks, never `page.goto`. A hard
 * `page.reload()` is used only to clear SWR's cache (the same pattern as
 * `ea-month-close.spec.ts`).
 */

/** The tab strip overflows on narrow viewports; bring the tab into view first. */
async function openTab(page: Page, name: string): Promise<void> {
    const tab = page.getByRole('tab', { name, exact: true });
    await tab.scrollIntoViewIfNeeded();
    await tab.click();
}

/** de-DE amount with two decimals, without the symbol (NBSP precedes € in the UI). */
const euroText = (cents: number): string =>
    (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

test.describe('EA cross-panel wording and consistency (#248/#250/#258)', () => {
    let helper: E2ESessionHelper;
    let user: { email: string; password: string; id: string };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        // Super-admin reaches every EA tab used by the three specs; #258 is now
        // read-only and writes no shared settings.
        user = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('zeigt nach Tab-Wechsel und Reload ein Fahrzeug aus der Referenz und lässt den Button aktiv (#248)',
        { tag: ['@regression'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);

            await auth.login(user.email, user.password);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await openTab(page, 'Reisen');
            await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();

            const vehicle = main.getByLabel('Fahrzeug');
            await expect(vehicle.locator('option').first()).toBeAttached();
            // #235 sorts the visible options alphabetically, so the first option
            // is no longer the calculation default. Read the API-first vehicle
            // from the same reference endpoint the panel uses; #248 requires the
            // select value to match that default, not the display order.
            const referenceResponse = await page.request.get('/api/management/ea/reference');
            expect(referenceResponse.ok()).toBe(true);
            const reference = await referenceResponse.json() as {vehicle_types?: {name: string}[]};
            const firstVehicle = reference.vehicle_types?.[0]?.name ?? '';
            expect(firstVehicle, 'the reference must provide at least one vehicle').not.toBe('');
            await expect(vehicle).toHaveValue(firstVehicle);

            await main.getByLabel('Kilometer').fill('120');
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            const calculate = main.getByRole('button', { name: 'Reisekosten berechnen' });
            await expect(calculate).toBeEnabled();
            await expect(main.getByTestId('ea-travel-calculate-blocker')).toHaveCount(0);

            await calculate.click();
            await expect(main.getByTestId('ea-travel-result')).toBeVisible();
            const totalBefore = (await main.getByTestId('ea-travel-total').innerText()).trim();

            // A tab switch remounts the panel; the reference arrives from SWR.
            await openTab(page, 'Anträge');
            await expect(main.getByRole('heading', { name: 'Anträge', exact: true })).toBeVisible();
            await openTab(page, 'Reisen');
            await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();
            await expect(vehicle.locator('option').first()).toBeAttached();
            await expect(vehicle).toHaveValue(firstVehicle);
            await main.getByLabel('Kilometer').fill('120');
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            await expect(calculate).toBeEnabled();
            await expect(main.getByTestId('ea-travel-calculate-blocker')).toHaveCount(0);

            // A reload clears SWR: this is the late-reference case the fix targets.
            await page.reload();
            await expect(main).toBeVisible();
            await openTab(page, 'Reisen');
            await expect(main.getByRole('heading', { name: 'Reisekosten', exact: true })).toBeVisible();
            await expect(vehicle.locator('option').first()).toBeAttached();
            await expect(vehicle).toHaveValue(firstVehicle);
            await main.getByLabel('Kilometer').fill('120');
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            await expect(calculate).toBeEnabled();
            await expect(main.getByTestId('ea-travel-calculate-blocker')).toHaveCount(0);
            await expect(main.getByText('Bitte ein Fahrzeug auswählen.')).toHaveCount(0);

            // No calculation change: the same inputs with the same visible
            // vehicle yield the same total after the reference arrived late.
            await calculate.click();
            await expect(main.getByTestId('ea-travel-result')).toBeVisible();
            expect((await main.getByTestId('ea-travel-total').innerText()).trim()).toBe(totalBefore);
        });

    test('nennt den Jahresbezug, bietet keinen Monat im Formular und speichert ohne Monat (#250)',
        { tag: ['@regression'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);

            await auth.login(user.email, user.password);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await openTab(page, 'Anträge');
            await expect(main.getByRole('heading', { name: 'Anträge', exact: true })).toBeVisible();

            const scope = main.getByTestId('ea-applications-year-scope');
            await expect(scope).toContainText('Anträge für 2026');
            await expect(scope).toContainText(
                'Ein Antrag gilt für das ganze Wirtschaftsjahr, nicht für einen einzelnen Monat.',
            );
            await expect(main.getByText('Er wird dem Wirtschaftsjahr 2026 zugeordnet, keinem einzelnen Monat.'))
                .toBeVisible();

            // The month rail lives in <aside>, so a month control inside <main>
            // would have to come from the create form itself.
            await expect(main.getByLabel(/Monat/)).toHaveCount(0);
            await expect(main.getByLabel('Art')).toBeVisible();
            await expect(main.getByLabel('Betreff')).toBeVisible();
            await expect(main.getByLabel('Notiz')).toBeVisible();

            const subject = `E2E-JAHRESANTRAG-${Date.now()}`;
            const saveRequest = page.waitForRequest((request) =>
                request.method() === 'POST'
                && new URL(request.url()).pathname === '/api/management/ea/applications');
            await main.getByLabel('Art').selectOption('frist');
            await main.getByLabel('Betreff').fill(subject);
            await main.getByRole('button', { name: 'Antrag speichern' }).click();

            const payload = (await saveRequest).postDataJSON() as Record<string, unknown>;
            expect(payload).toMatchObject({ year: 2026, type: 'frist', subject, note: null });
            expect(payload).not.toHaveProperty('month');
            await expect(main.getByRole('row').filter({ hasText: subject })).toBeVisible();
        });

    test('nennt nur berücksichtigte Buchungen und den 9225-Hinweis genau bei Ausschluss (#258)',
        { tag: ['@regression'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);

            await auth.login(user.email, user.password);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await openTab(page, 'Auswertungen');
            const panel = main.getByTestId('ea-project-analytics-panel');
            const status = panel.getByRole('status').filter({ hasText: 'Abgleich Projekte' });
            const svRow = panel.locator('dl > div').filter({ hasText: 'SV-Bereinigung (KZ 9225)' });
            await expect(status).toBeVisible({ timeout: 20_000 });
            await expect(status).toContainText('alle berücksichtigten Buchungen und Stunden sind erfasst');
            await expect(status).not.toContainText('alle Buchungen und Stunden');

            // Read-only: the shared E2E brand's `ea_sv_mode` is global, so the
            // two branches must come from a response fixture, never a settings
            // write. The real analytics JSON is fetched by the route handler;
            // only `sv_excluded_cents` is replaced. No booking is created.
            const analyticsUrl = '/api/management/ea/analytics/by-project?year=2026';
            const realResponse = await page.request.get(analyticsUrl, {
                headers: { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' },
            });
            expect(realResponse.ok(), `Analytics read failed: ${await realResponse.text()}`).toBeTruthy();
            const realJson = await realResponse.json() as Record<string, unknown>;
            const realExcluded = typeof realJson['sv_excluded_cents'] === 'number' ? realJson['sv_excluded_cents'] : 0;
            // Keep the seeded exclusion when there is one, otherwise supply a
            // positive value so the branch is always exercised.
            const exclusionCents = realExcluded > 0 ? realExcluded : 3000;

            let excludedCentsOverride = exclusionCents;
            await page.route('**/api/management/ea/analytics/by-project*', async (route) => {
                const response = await route.fetch();
                const json = await response.json() as Record<string, unknown>;
                await route.fulfill({
                    response,
                    contentType: 'application/json',
                    body: JSON.stringify({ ...json, sv_excluded_cents: excludedCentsOverride }),
                });
            });

            // Branch 1 — something was excluded: the clause belongs in the status.
            await page.reload();
            await expect(main).toBeVisible();
            await openTab(page, 'Auswertungen');
            await expect(status).toBeVisible({ timeout: 20_000 });
            await expect(status).toContainText(
                'Die SV-Bereinigung (KZ 9225) ist nicht in der Projektsumme enthalten.',
            );
            await expect(svRow).toContainText(euroText(exclusionCents));

            // Branch 2 — UV mode value: nothing excluded, so the same clause
            // would be false. Only the reported figure changes in the fixture.
            excludedCentsOverride = 0;
            await page.reload();
            await expect(main).toBeVisible();
            await openTab(page, 'Auswertungen');
            await expect(status).toBeVisible({ timeout: 20_000 });
            await expect(status).toContainText('alle berücksichtigten Buchungen und Stunden sind erfasst');
            await expect(status).not.toContainText('SV-Bereinigung (KZ 9225)');
            await expect(svRow).toContainText(euroText(0));
        });
});
