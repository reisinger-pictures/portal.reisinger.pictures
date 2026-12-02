import { test, expect, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #181: the bookings tab is split into two clearly separated sections with
 * their own whole-cent sum. Both the desktop table and the mobile cards follow
 * the split, and every existing dialog and row action stays reachable.
 *
 * D-114/D-115: a Leistungstausch is one income and one expense with a shared
 * receipt. The test books exactly one barter and checks that each sum grew
 * once; the exact whole-cent delta is pinned deterministically in Vitest.
 */
const sumCents = async (region: Locator, testId: string): Promise<number> => {
    const attribute = await region.getByTestId(testId).getAttribute('data-cents');
    if (attribute === null) throw new Error(`data-cents fehlt an ${testId}`);
    return Number(attribute);
};

test.describe('EA Buchungen nach Ausgaben und Einnahmen getrennt (#181)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('summiert beide Richtungen je einmal und hält alle Aktionen erreichbar', { tag: ['@feature:ea-bookings-split'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();

        // Zwei benannte Abschnitte; die Summen stehen in ganzen Cent.
        const expenses = main.getByRole('region', { name: 'Ausgaben' });
        const incomes = main.getByRole('region', { name: 'Einnahmen' });
        await expect(expenses).toBeVisible();
        await expect(incomes).toBeVisible();
        await expect(expenses.getByText('Summe')).toBeVisible();
        await expect(incomes.getByText('Summe')).toBeVisible();

        const expenseBefore = await sumCents(expenses, 'ea-entries-sum-expense');
        const incomeBefore = await sumCents(incomes, 'ea-entries-sum-income');

        // D-95/D-115: every booking type keeps its own dialog. The direction
        // dialog sits in its section, the cross-direction ones in the header.
        await expect(expenses.getByRole('button', { name: '+ Ausgabe' })).toBeVisible();
        await expect(incomes.getByRole('button', { name: '+ Einnahme' })).toBeVisible();
        await expect(main.getByRole('button', { name: '+ Leistungstausch' })).toBeVisible();
        // D-132/#290: der Einstieg für Rechnungen ist der Dateipicker mit
        // Drop-Zone; alle Buchungsaktionen bleiben zusätzlich erreichbar.
        await expect(main.getByRole('button', { name: 'Datei hochladen' })).toBeVisible();
        await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();

        const receiptNo = `E2E-SPLIT-${Date.now()}`;
        await main.getByRole('button', { name: '+ Leistungstausch' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neuer Leistungstausch' });
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        await dialog.getByLabel('Beschreibung').fill('E2E Ausgaben und Einnahmen');
        await dialog.getByLabel('Betrag (€)').fill('250');
        await dialog.getByRole('button', { name: 'Leistungstausch speichern' }).click();
        await expect(dialog).toHaveCount(0);

        // Genau eine Zeile je Abschnitt — in der Tabelle ab md, in der Karte
        // darunter. Beide Markups bleiben im DOM, `:visible` wählt das gerenderte.
        const expenseRow = expenses.locator('tr:visible, article:visible').filter({ hasText: receiptNo });
        const incomeRow = incomes.locator('tr:visible, article:visible').filter({ hasText: receiptNo });
        await expect(expenseRow).toHaveCount(1, { timeout: 20_000 });
        await expect(incomeRow).toHaveCount(1);
        await expect(expenseRow).toContainText('Ausgabe');
        await expect(incomeRow).toContainText('Einnahme');
        // Beide Zeilen tragen ihren eigenen Betrag — je Richtung genau einmal.
        await expect(expenseRow).toContainText(/250,00\s€/);
        await expect(incomeRow).toContainText(/250,00\s€/);

        // Jede Zeile behält ihre Aktionen (Bearbeiten, Löschen).
        await expect(expenseRow.getByRole('button', { name: 'Bearbeiten' })).toBeVisible();
        await expect(expenseRow.getByRole('button', { name: 'Löschen' })).toBeVisible();
        await expect(incomeRow.getByRole('button', { name: 'Bearbeiten' })).toBeVisible();
        await expect(incomeRow.getByRole('button', { name: 'Löschen' })).toBeVisible();

        // #181: die Summe steht in ganzen Cent und wird nur für die Anzeige
        // formatiert. Der E2E-Brand ist zwischen den Workern geteilt, deshalb
        // prüft der Test die Übereinstimmung von Wert und Anzeige statt einer
        // absoluten Summe; die exakte Summenrechnung inklusive Leistungstausch
        // pinnt der Vitest-Fall `EaEntriesPanel` deterministisch.
        const expenseAfter = await sumCents(expenses, 'ea-entries-sum-expense');
        const incomeAfter = await sumCents(incomes, 'ea-entries-sum-income');
        expect(Number.isInteger(expenseAfter)).toBe(true);
        expect(Number.isInteger(incomeAfter)).toBe(true);
        await expect(expenses.getByTestId('ea-entries-sum-expense'))
            .toHaveText(new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(expenseAfter / 100));
        await expect(incomes.getByTestId('ea-entries-sum-income'))
            .toHaveText(new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(incomeAfter / 100));

        // Der gebuchte Tausch liegt in beiden Summen (jede wuchs gegenüber dem
        // Stand vor der Buchung); keine Richtung bleibt unberührt.
        expect(expenseAfter).toBeGreaterThan(expenseBefore);
        expect(incomeAfter).toBeGreaterThan(incomeBefore);

        // Der Hinweis erklärt die Doppelerscheinung im UI.
        await expect(main.getByTestId('ea-entries-barter-note')).toContainText('Jede Summe zählt nur die Buchungen ihrer Richtung');
    });
});
