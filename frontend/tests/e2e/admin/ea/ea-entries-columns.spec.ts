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
 * the same year and a foreign `own_receipt_no` or failed check would toggle a
 * conditional column for the whole table. To make the header counts
 * deterministic, a read-only Playwright route fixture filters the entries LIST
 * response down to this test's unique `receipt_no` prefix; this is a test-side
 * view of shared data, not a claim that production isolates the columns per
 * test. Only the GET list response is filtered — every booking is still created
 * and edited through the real entries API (POST/PUT/DELETE are untouched).
 * Locators in the panel are scoped to <main> (D-10), the year selector to
 * <header>.
 *
 * Flaky history (CI 48877714936) — file:
 * frontend/tests/e2e/admin/ea/ea-entries-columns.spec.ts
 * - "blendet beide leeren Spalten aus und hält die Aktionen in einer Zeile"
 *   Cause: first-attempt API create returned 422 instead of 201, retry green;
 *   the response body (= cause) was not logged at the time — the helper now
 *   attaches it as the expect message.
 */
test.describe('EAR Buchungen Tabellenbreite (#263)', {lock: 'ea-month-2026-05'}, () => {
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
     * Read-only fixture for the entries list: fetch the real GET response and
     * fulfil it with only this test's rows. The response shape (including
     * `totals`) and every field of the kept entries are passed through
     * unchanged; only `entries` is narrowed. Writes (POST/PUT/DELETE) use
     * different URLs and are never routed — they always reach the real API.
     */
    type FixtureEntry = Record<string, unknown> & {receipt_no?: string | null};

    interface FixtureBody {
        entries: FixtureEntry[];
        [key: string]: unknown;
    }

    const isFixtureBody = (value: unknown): value is FixtureBody =>
        typeof value === 'object' && value !== null && 'entries' in value && Array.isArray(value.entries);

    async function installEntriesListFixture(page: Page, run: string): Promise<void> {
        await page.route('**/api/management/ea/entries?year=*', async (route) => {
            if (route.request().method() !== 'GET') {
                await route.continue();
                return;
            }
            const response = await route.fetch();
            const body: unknown = await response.json();
            if (!isFixtureBody(body)) {
                await route.fulfill({response});
                return;
            }
            const filtered: FixtureBody = {
                ...body,
                entries: body.entries.filter((entry) =>
                    typeof entry.receipt_no === 'string' && entry.receipt_no.startsWith(run)),
            };
            // Drop transport headers that describe the *unfiltered* body; the
            // status and every other header are forwarded from the real reply.
            const headers: Record<string, string> = {};
            const drop = new Set(['content-length', 'content-encoding', 'transfer-encoding']);
            for (const [name, value] of Object.entries(response.headers())) {
                if (!drop.has(name.toLowerCase())) headers[name] = value;
            }
            await route.fulfill({status: response.status(), headers, json: filtered});
        });
    }

    /**
     * Boot the EA page, read the years the selector actually offers and choose
     * the largest one. The year is set before the API writes so every booking
     * below lands in a year that exists in the DOM. The list fixture is installed
     * right after login, before navigation and any reload, so every list fetch
     * sees the same filtered view.
     */
    async function bootBuchungen(page: Page, run: string): Promise<Record<string, string>> {
        const headers = await login(page);
        await installEntriesListFixture(page, run);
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
        // #264: the fixtures live in May; the year scope keeps them visible.
        await page.getByRole('main').getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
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
        expect(response.status(), await response.text()).toBe(201);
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
            const run = `E2E-SPALTEN-LEER-${Date.now()}`;
            const headers = await bootBuchungen(page, run);
            const expenseReceipt = `${run}-A`;
            const incomeReceipt = `${run}-E`;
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
            // element. BE-16: zusätzlich zur Klassenprüfung per BoundingBox
            // gemessen — beide Knöpfe stehen auf derselben Zeile (ein y-Wert).
            const row = rowOf(tableOf(main, 'expense'), expenseReceipt);
            const edit = row.getByRole('button', {name: 'Bearbeiten'});
            await expect(edit).toBeVisible();
            await expect(row.getByRole('button', {name: 'Löschen'})).toBeVisible();
            const actions = edit.locator('..');
            await expect(actions.getByRole('button', {name: 'Löschen'})).toHaveCount(1);
            await expect(actions).toHaveClass(/(^|\s)flex-nowrap(\s|$)/);
            await expect(actions).not.toHaveClass(/(^|\s)flex-wrap(\s|$)/);
            const editBox = await edit.boundingBox();
            const deleteBox = await row.getByRole('button', {name: 'Löschen'}).boundingBox();
            expect(editBox).not.toBeNull();
            expect(deleteBox).not.toBeNull();
            expect(Math.round(editBox!.y)).toBe(Math.round(deleteBox!.y));
        });

    test('zeigt die Spalten wieder, sobald Wert oder Check vorliegen',
        {tag: ['@regression', '@feature:ea-entry-edit']}, async ({page}) => {
            const run = `E2E-SPALTEN-WERT-${Date.now()}`;
            const headers = await bootBuchungen(page, run);
            const receipt = `${run}-WEB`;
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
            const ownReceipt = `${run}-EIGEN`;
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
