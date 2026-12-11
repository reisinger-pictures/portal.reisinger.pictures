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

type MonthFigures = {income: number; expense: number; balance: number; className: string};

/**
 * Ein Stand, nicht drei: die drei `data-cents` und die Klasse der Saldo-Zeile
 * werden zusammen gelesen. Ein Desktop- und ein Mobile-Lauf schreiben in
 * dieselbe Brand, während dieser Test liest; einzelne Zusicherungen nacheinander
 * können deshalb Werte aus zwei Renders mischen (CI: Saldo 0 aus dem einen,
 * `-84,00 €` samt Klasse aus dem nächsten).
 */
const readMonthFigures = async (card: Locator): Promise<MonthFigures> => {
    const balance = card.getByTestId(/^ea-month-balance-/);
    const [income, expense, balanceCents, className] = await Promise.all([
        centsOf(card, /^ea-month-income-/),
        centsOf(card, /^ea-month-expense-/),
        centsOf(card, /^ea-month-balance-/),
        balance.getAttribute('class'),
    ]);
    return {income, expense, balance: balanceCents, className: className ?? ''};
};

/** Labels, whole-cent values and the invariant balance = income − expense. */
async function expectMonthFigures(card: Locator): Promise<void> {
    await expect(card.getByText('Saldo', { exact: true })).toBeVisible();
    await expect(card.getByText('Einnahmen', { exact: true })).toBeVisible();
    await expect(card.getByText('Ausgaben betrieblich', { exact: true })).toBeVisible();

    await expect.poll(async () => {
        const {income, expense, balance, className} = await readMonthFigures(card);
        if (!Number.isInteger(income) || !Number.isInteger(expense)) return 'kein Centbetrag';
        if (balance !== income - expense) return `Saldo ${balance} ≠ ${income} − ${expense}`;

        // Das Vorzeichen ist eine Farbe, keine reine Opacity-Darstellung (#177).
        return signClass(balance).test(className) ? 'ok' : `Klasse „${className}" passt nicht zu ${balance}`;
    }, {timeout: 10_000}).toBe('ok');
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
        // Buchungen nennt ausdrücklich 0,00 € in allen drei Werten. Indikator und
        // Werte werden zusammen geprüft: erscheint eine Buchung während des
        // Lesens, ist die Karte kein Leer-Monat mehr und die Zusicherung entfällt.
        for (let value = 1; value <= 12; value += 1) {
            const card = monthRail.getByTestId(`ea-month-option-${value}`);
            await expectMonthFigures(card);
            await expect.poll(async () => {
                if (await card.getByTestId('ea-month-indicator').count() > 0) return 'ok';
                const {income, expense, balance} = await readMonthFigures(card);
                const text = await card.getByTestId(/^ea-month-balance-/).textContent();
                return income === 0 && expense === 0 && balance === 0 && /^0,00\s€$/.test((text ?? '').trim())
                    ? 'ok'
                    : `leer, aber ${income}/${expense}/${balance} (${text ?? ''})`;
            }, {timeout: 10_000}).toBe('ok');
        }
    });
});
