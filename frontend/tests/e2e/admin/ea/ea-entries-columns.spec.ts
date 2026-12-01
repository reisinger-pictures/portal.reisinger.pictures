import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #263: the two columns that were permanently empty in the Buchungen table
 * (own receipt number and the check column) must collapse when no row carries a
 * value, and reappear as soon as a row does. The structural assertions run on
 * the desktop table, which is the only rendered markup for the column headers;
 * jsdom/pixel measurement is unavailable, so the shared action wrapper is
 * asserted by its `flex-nowrap` class rather than by a line-box count.
 *
 * The EA year picker offers only the years the server actually knows
 * (pinned/bookable/active/current). This spec reads those `<select>` options
 * after the page boots and picks the largest one — it never invents a year.
 * Bookings live in the shared brand, so rows created by other specs can land in
 * the same year: whole-table header counts are therefore NOT perfectly
 * isolated. Row-level assertions are scoped to the unique receipts created
 * here, and the header counts are meaningful only while the chosen year's
 * table is free of foreign rows with an own number or a failing check.
 *
 * Every booking is written through the real entries API; locators in the panel
 * are scoped to <main> (D-10), the year selector to <header>.
 */
test.describe('EAR Buchungen Tabellenbreite (#263)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};
    let year: number;

    const month = 5;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    /**
     * Boot the EA page, read the years the selector actually offers and choose
     * the largest one. The year is set before the API writes so every booking
     * below lands in a year that exists in the DOM.
     */
    async function bootBuchungen(page: Page): Promise<Record<string, string>> {
        const headers = await login(page);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const yearSelect = page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect).toBeVisible();
        const options = await yearSelect.evaluate((element) =>
            Array.from((element as HTMLSelectElement).options)
                .map((option) => Number(option.value))
                .filter((candidate) => Number.isInteger(candidate) && candidate > 0),
        );
        expect(options.length).toBeGreaterThan(0);
        year = Math.max(...options);
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        await page.getByRole('tab', {name: 'Buchungen'}).click();
        await expect(page.getByRole('main').getByRole('heading', {name: 'Buchungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return headers;
    }

    /** The API writes bypass SWR; a reload refetches the chosen year's rows. */
    async function reloadBuchungen(page: Page): Promise<Locator> {
        await page.reload();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Buchungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        await expect(page.getByRole('banner').getByRole('combobox', {name: 'Jahr', exact: true}))
            .toHaveValue(String(year));
        return main;
    }

    interface EntryInput {
        receipt: string;
        direction: 'income' | 'expense';
        kind: string;
        ownReceipt?: string;
    }

    async function createEntry(page: Page, headers: Record<string, string>, input: EntryInput): Promise<void> {
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 1,
                direction: input.direction,
                kind_type: input.kind,
                category: input.kind,
                business_share: 100,
                amount_cents: 10000,
                description: 'E2E Tabellenbreite',
                receipt_no: input.receipt,
                ...(input.ownReceipt === undefined ? {} : {own_receipt_no: input.ownReceipt}),
            },
        });
        expect(response.status()).toBe(201);
    }

    function tableOf(main: Locator, direction: 'income' | 'expense'): Locator {
        return main.getByTestId(`ea-entries-section-${direction}`).locator('table:visible');
    }

    function rowOf(table: Locator, receipt: string): Locator {
        return table.getByRole('row').filter({hasText: receipt}).first();
    }

    test.skip(({isMobile}) => isMobile, 'Die Spalten sind Teil der Buchungstabelle; unter md wird nur die Karte gerendert.');

    test('blendet beide leeren Spalten aus und hält die Aktionen in einer Zeile',
        {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
            const headers = await bootBuchungen(page);
            const expenseReceipt = `E2E-SPALTEN-A-${Date.now()}`;
            const incomeReceipt = `E2E-SPALTEN-E-${Date.now()}`;
            // „Software" und „Dienstleistung" erzeugen keine fehlgeschlagenen
            // Prüfungen; beide Zeilen haben keine eigene Belegnummer.
            await createEntry(page, headers, {receipt: expenseReceipt, direction: 'expense', kind: 'Software'});
            await createEntry(page, headers, {receipt: incomeReceipt, direction: 'income', kind: 'Dienstleistung'});

            const main = await reloadBuchungen(page);

            for (const {direction, receipt} of [
                {direction: 'expense' as const, receipt: expenseReceipt},
                {direction: 'income' as const, receipt: incomeReceipt},
            ]) {
                const table = tableOf(main, direction);
                await expect(table).toBeVisible();
                await expect(table.getByRole('columnheader')).toHaveCount(7);
                await expect(table.getByRole('columnheader', {name: 'Eigene Nr.'})).toHaveCount(0);
                await expect(table.getByRole('columnheader', {name: 'Prüfung'})).toHaveCount(0);
                await expect(rowOf(table, receipt).getByTestId('ea-entry-own-receipt')).toHaveCount(0);
            }

            // Beide Zeilenaktionen hängen am selben, nicht umbrechenden Eltern-
            // element. Die Klassenprüfung ersetzt hier die Pixelmessung.
            const row = rowOf(tableOf(main, 'expense'), expenseReceipt);
            const edit = row.getByRole('button', {name: 'Bearbeiten'});
            await expect(edit).toBeVisible();
            await expect(row.getByRole('button', {name: 'Löschen'})).toBeVisible();
            const actions = edit.locator('..');
            await expect(actions.getByRole('button', {name: 'Löschen'})).toHaveCount(1);
            await expect(actions).toHaveClass(/(^|\s)flex-nowrap(\s|$)/);
            await expect(actions).not.toHaveClass(/(^|\s)flex-wrap(\s|$)/);
        });

    test('zeigt die Spalten wieder, sobald Wert oder Check vorliegen',
        {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
            const headers = await bootBuchungen(page);
            const receipt = `E2E-SPALTEN-WEB-${Date.now()}`;
            // Wareneinkäufe → KZ 9100 → offener WEB-Check. Der Check ist echt,
            // kein künstlich injizierter Prüfdatensatz.
            await createEntry(page, headers, {receipt, direction: 'expense', kind: 'Wareneinkäufe'});

            const main = await reloadBuchungen(page);
            const table = tableOf(main, 'expense');
            await expect(table).toBeVisible();

            // Zuerst füllt nur der Check eine Spalte; die eigene Nummer fehlt.
            await expect(table.getByRole('columnheader', {name: 'Prüfung'})).toBeVisible();
            await expect(table.getByRole('columnheader', {name: 'Eigene Nr.'})).toHaveCount(0);
            await expect(rowOf(table, receipt).getByTestId('ea-entry-own-receipt')).toHaveCount(0);
            await expect(rowOf(table, receipt)).toContainText('Wareneingang ohne zugeordneten Lieferschein');

            // Die eigene Nummer kommt aus dem echten Bearbeiten-Dialog.
            await rowOf(table, receipt).getByRole('button', {name: 'Bearbeiten'}).click();
            const dialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(dialog).toBeVisible();
            const ownReceipt = `E2E-EIGEN-${Date.now()}`;
            await dialog.getByLabel('Eigene Belegnummer', {exact: true}).fill(ownReceipt);
            await dialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(dialog).toHaveCount(0);

            await expect(table.getByRole('columnheader', {name: 'Eigene Nr.'})).toBeVisible();
            await expect(table.getByRole('columnheader', {name: 'Prüfung'})).toBeVisible();
            await expect(table.getByRole('columnheader')).toHaveCount(9);
            await expect(rowOf(table, receipt).getByTestId('ea-entry-own-receipt')).toHaveText(ownReceipt);
            await expect(rowOf(table, receipt)).toContainText(ownReceipt);
        });
});
