import { test, expect, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #182: every month card in the rail shows the month's balance, income and
 * expenses — not only on the bookings tab, where the rail is the selector for
 * the content below. The sign of the balance is a colour, never opacity alone
 * (#177), and all three values come from `business_amount_cents` per month.
 */
const signClass = (cents: number): RegExp =>
    cents < 0 ? /text-rose-700/ : (cents > 0 ? /text-emerald-700/ : /text-base-content/);

const centsOf = async (card: Locator, testId: RegExp): Promise<number> => {
    const attribute = await card.getByTestId(testId).getAttribute('data-cents');
    if (attribute === null) throw new Error('data-cents fehlt an der Monatskarte');
    return Number(attribute);
};

/** Labels, whole-cent values and the invariant balance = income − expense. */
async function expectMonthFigures(card: Locator): Promise<void> {
    await expect(card.getByText('Saldo', { exact: true })).toBeVisible();
    await expect(card.getByText('Einnahmen', { exact: true })).toBeVisible();
    await expect(card.getByText('Ausgaben', { exact: true })).toBeVisible();

    const income = await centsOf(card, /^ea-month-income-/);
    const expense = await centsOf(card, /^ea-month-expense-/);
    const balance = await centsOf(card, /^ea-month-balance-/);
    expect(Number.isInteger(income)).toBe(true);
    expect(Number.isInteger(expense)).toBe(true);
    expect(balance).toBe(income - expense);

    // Das Vorzeichen ist eine Farbe, keine reine Opacity-Darstellung (#177).
    await expect(card.getByTestId(/^ea-month-balance-/)).toHaveClass(signClass(balance));
}

test.describe('EA Monatskarten mit Saldo, Einnahmen und Ausgaben (#182)', () => {
    // 390×844: the phone viewport of #155/#177. The rail starts collapsed there,
    // so the test opens it before reading the cards.
    test.use({ viewport: { width: 390, height: 844 } });

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        test.skip(
            test.info().project.name !== 'Mobile Chrome',
            'Der Viewport ist auf 390×844 gepinnt; der Desktop-Lauf wäre dasselbe Duplikat.',
        );
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('zeigt die drei Werte in der Monatskarte auf jedem Tab', { tag: ['@feature:ea-month-cards', '@mobile'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const monthRail = page.getByRole('complementary', { name: 'Monate' });
        await monthRail.getByTestId('ea-months-toggle').click();
        await expect(monthRail.getByTestId('ea-month-option-1')).toBeVisible();

        // Der gewählte Monat trägt `aria-pressed`; seine Karte ist der Anker für
        // die Werte, unabhängig von der Monatsnummer im Deep-Link.
        const activeCard = monthRail.locator('button[aria-pressed="true"]');
        await expect(activeCard).toHaveCount(1);
        await expectMonthFigures(activeCard);

        for (const tab of ['Monat', 'Reisen', 'Belege', 'Buchungen']) {
            await page.getByRole('tab', { name: tab }).click();
            // Die Monatsleiste bleibt auf dem Telefon beim Tabwechsel offen, weil
            // nur eine Monatswahl sie wieder einklappt.
            await expect(monthRail.getByTestId('ea-month-option-1')).toBeVisible();
            await expectMonthFigures(activeCard);
        }

        // Jede der zwölf Karten trägt die drei Beschriftungen; ein Monat ohne
        // Buchungen nennt ausdrücklich 0,00 € in allen drei Werten.
        for (let value = 1; value <= 12; value += 1) {
            const card = monthRail.getByTestId(`ea-month-option-${value}`);
            await expectMonthFigures(card);
            if (await card.getByTestId('ea-month-indicator').count() === 0) {
                expect(await centsOf(card, /^ea-month-income-/)).toBe(0);
                expect(await centsOf(card, /^ea-month-expense-/)).toBe(0);
                expect(await centsOf(card, /^ea-month-balance-/)).toBe(0);
                await expect(card.getByTestId(/^ea-month-balance-/)).toHaveText(/^0,00\s€$/);
            }
        }
    });
});
