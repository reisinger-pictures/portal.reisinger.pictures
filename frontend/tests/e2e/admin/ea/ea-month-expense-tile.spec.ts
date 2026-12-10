import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #253 — die KPI-Kachel „Ausgaben" und die Prüfung „Betriebsausgaben gegen
 * E1A" müssen denselben Journalbetrag zeigen. Der Monat wird über die API
 * mit einer Buchung versehen; die Ansicht wird anschließend über die echten
 * UI-Selektoren geöffnet. Alle Panel-Locators bleiben auf <main> gescoped
 * (D-10), die Monatskarten liegen in der <aside>-Landmarke.
 *
 * Desktop only: seit #404 trägt kein Fiktivjahr mehr. Buchungsjahr 2026,
 * Monat Oktober exklusiv hier (der Abschluss läuft im Februar); die
 * unbelegte Fixture-Buchung löscht der afterEach, damit der Oktober für
 * `ea-month-pdf-feedback.spec.ts` (danach) und die Signatur-Uploads
 * (belegte Buchungen) sauber bleibt.
 */
test.describe('EAR Monat — Ausgaben-Kachel gleicht der BA-ART-Prüfung (#253)', {lock: 'ea-month-2026-10'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.skip(({ isMobile }) => isMobile, 'Desktop-Spezifikation: der Oktober 2026 ist exklusiv hier');

    const year = 2026;
    const month = 10;
    let fixtureEntryId: number | null = null;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        fixtureEntryId = null;
    });

    test.afterEach(async ({ page }) => {
        try {
            if (fixtureEntryId !== null) {
                const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
                const removed = await page.request.delete(`/api/management/ea/entries/${fixtureEntryId}`, { headers });
                expect(removed.ok(), `Kachel-Fixture-Buchung nicht entfernt: ${await removed.text()}`).toBe(true);
            }
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function openMonth(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        // Same order as ea-month-close.spec.ts (a proven flow): open the month
        // tab first, then select the year and assert that the selector kept it,
        // and only then pick the month.
        await page.getByRole('tab', { name: 'Monat', exact: true }).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Monatsabschluss', exact: true }))
            .toBeVisible({ timeout: 30_000 });

        const yearSelect = page.getByRole('combobox', { name: 'Jahr', exact: true });
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        const rail = page.getByRole('complementary', { name: 'Monate' });
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
        // The cockpit heading names the effective month/year. Without it a
        // silent year fallback would leave the assertions below on an empty
        // month and only fail on the amount.
        await expect(main.getByRole('heading', { name: `Oktober ${year}`, exact: true }))
            .toBeVisible();
        return main;
    }

    test('zeigt den Journalbetrag der Prüfung in der Kachel', { tag: ['@regression', '@feature:ea-month'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };

        const entry = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: year,
                month,
                day: 15,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                description: 'E2E Ausgaben-Kachel',
                business_share: 100,
                amount_cents: 1990,
                receipt_no: `E2E-TILE-${Date.now()}`,
            },
        });
        expect(entry.status(), await entry.text()).toBe(201);
        fixtureEntryId = (await entry.json() as { entry: { id: number } }).entry.id;

        const main = await openMonth(page);
        // The exclusive year/month carries exactly this booking, so the tile must
        // show its journal amount — not "0,00 €" and not the AfA-reduced sum.
        // `toHaveText` polls: the panel first renders its zero defaults while
        // the month request is in flight.
        const tile = main.getByTestId('ea-month-total-expense');
        await expect(tile).toHaveText(/19,90\s?€/);

        // The check list item carries the reconciliation message; the euro
        // amount in it is the journal total the check compares against.
        const checkItem = main.locator('li', { hasText: 'Betriebsausgaben gegen E1A' });
        await expect(checkItem).toHaveCount(1);
        // In the fresh year/month the check reconciles; a failing check names
        // the delta first, so only the passing form has one unambiguous amount.
        await expect(checkItem).toContainText('stimmt überein');
        const checkText = (await checkItem.textContent()) ?? '';
        const amount = checkText.match(/\d[\d.]*,\d{2}\s?€/);
        expect(amount, `Kein Betrag in „${checkText}" gefunden`).not.toBeNull();
        // Der Server trennt mit einem normalen Leerzeichen, die Kachel mit
        // U+00A0 — nur die Interpunktion wird verglichen, nicht der Spaces.
        const tileText = (await tile.textContent()) ?? '';
        expect(tileText.replace(/\s/g, '')).toBe(amount?.[0].replace(/\s/g, ''));
    });
});
