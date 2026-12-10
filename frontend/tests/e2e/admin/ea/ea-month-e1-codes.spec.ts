import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #252 — „E1A/E1B je Kennzahl" zeigt Einnahmen, Ausgaben und einen
 * vorzeichenbehafteten, farbigen Saldo. Die Buchungen entstehen über die API;
 * geprüft wird die echte Monatsansicht mit `<main>`-scoped Locators (D-10).
 *
 * Desktop only: das Buchungsjahr ist pro Lauf eindeutig, und der Monat
 * unterscheidet sich von `ea-month-close.spec.ts` (11) sowie
 * `ea-month-expense-tile.spec.ts` (10).
 */
test.describe('EAR Monat — E1-Kennzahlen mit Richtung und Vorzeichen (#252)', {lock: 'ea-month-2026-09'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.skip(({ isMobile }) => isMobile, 'Desktop-Spezifikation: der September 2026 ist exklusiv hier');

    // Seit #404 kein Fiktivjahr: 2026 exklusiv im September; die beiden
    // unbelegten Buchungen löscht der afterEach, damit der September für
    // `ea-signature-upload.spec.ts` (danach, Berichtigung) sauber bleibt.
    const year = 2026;
    const month = 9;
    const fixtureEntryIds: number[] = [];
    const incomeCents = 19900;
    const expenseCents = 7505;
    const profitCents = incomeCents - expenseCents;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        fixtureEntryIds.length = 0;
    });

    test.afterEach(async ({ page }) => {
        try {
            if (fixtureEntryIds.length > 0) {
                const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
                for (const id of fixtureEntryIds) {
                    const removed = await page.request.delete(`/api/management/ea/entries/${id}`, { headers });
                    expect(removed.ok(), `E1-Fixture-Buchung ${id} nicht entfernt: ${await removed.text()}`).toBe(true);
                }
            }
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function openMonth(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        // Proven flow from ea-month-close.spec.ts: open the month tab first,
        // then select the year and assert it stuck, and only then pick the month.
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
        await expect(main.getByRole('heading', { name: `September ${year}`, exact: true }))
            .toBeVisible();
        return main;
    }

    /** German euro text plus sign → whole cents, so the row saldi can be added. */
    function saldoCents(text: string): number {
        const match = text.replace(/\s/g, '').match(/^([+-]?)(\d[\d.]*),(\d{2})€$/);
        expect(match, `Kein Saldo in „${text}" gefunden`).not.toBeNull();
        const sign = match?.[1] === '-' ? -1 : 1;
        const whole = Number((match?.[2] ?? '0').replace(/\./g, ''));
        return sign * (whole * 100 + Number(match?.[3] ?? '0'));
    }

    test('zeigt Einnahme und Ausgabe je Kennzahl mit farbigem Saldo',
        { tag: ['@regression', '@feature:ea-e1-codes'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            const stamp = Date.now();

            const income = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: year, month, day: 12, direction: 'income',
                    kind_type: 'Dienstleistung', category: 'Dienstleistung', e1a_code: '9040',
                    description: 'E2E E1-Code Einnahme', business_share: 100,
                    amount_cents: incomeCents, receipt_no: `E2E-E1A-IN-${stamp}`,
                },
            });
            expect(income.status(), await income.text()).toBe(201);
            fixtureEntryIds.push((await income.json() as { entry: { id: number } }).entry.id);

            const expense = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: year, month, day: 13, direction: 'expense',
                    kind_type: 'Büromaterialien', category: 'Büromaterialien', e1a_code: '9230',
                    description: 'E2E E1-Code Ausgabe', business_share: 100,
                    amount_cents: expenseCents, receipt_no: `E2E-E1A-OUT-${stamp}`,
                },
            });
            expect(expense.status(), await expense.text()).toBe(201);
            fixtureEntryIds.push((await expense.json() as { entry: { id: number } }).entry.id);

            const main = await openMonth(page);

            const incomeRow = main.getByTestId('ea-e1-row-E1A-9040');
            await expect(incomeRow).toBeVisible();
            const incomeCells = await incomeRow.getByRole('cell').all();
            await expect(incomeCells[1]).toHaveText(/199,00/);
            await expect(incomeCells[2]).toHaveText('—');
            await expect(incomeCells[3]).toHaveClass(/text-emerald-700/);
            await expect(incomeCells[3]).toHaveText(/^\+199,00/);

            const expenseRow = main.getByTestId('ea-e1-row-E1A-9230');
            await expect(expenseRow).toBeVisible();
            const expenseCells = await expenseRow.getByRole('cell').all();
            await expect(expenseCells[1]).toHaveText('—');
            await expect(expenseCells[2]).toHaveText(/75,05/);
            await expect(expenseCells[3]).toHaveClass(/text-rose-700/);
            await expect(expenseCells[3]).toHaveText(/^-75,05/);

            // Die beiden Zeilen-Saldi ergeben genau den Wert, den die
            // ZA-Prüfung und die Kachel „Steuerlicher Gewinn" ausweisen.
            const incomeSaldo = (await incomeCells[3].textContent()) ?? '';
            const expenseSaldo = (await expenseCells[3].textContent()) ?? '';
            expect(saldoCents(incomeSaldo) + saldoCents(expenseSaldo)).toBe(profitCents);

            const za = main.locator('li', { hasText: 'Zwischenergebnis gegen E1A-Ergebnis' });
            await expect(za).toHaveCount(1);
            await expect(za).toContainText('stimmt überein');
            await expect(za).toContainText(/123,95/);

            const profit = main.getByText('Steuerlicher Gewinn', { exact: true })
                .locator('..').locator('dd');
            await expect(profit).toHaveText(/123,95/);
        });
});
