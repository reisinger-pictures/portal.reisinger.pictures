import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { resetEaMonth } from '../../helpers/EaMonthResetHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #264 — Buchungen und Belege Listen folgen dem Cockpit-Monat. Der Monat steht
 * bereits in der URL; der Umschalter „Ganzes Jahr" (`zeitraum=jahr`) erweitert
 * die bereits geladenen Jahresdaten, ohne eine neue Anfrage auszulösen.
 *
 * Die Buchungen und Belege entstehen über die echten API-Endpunkte, bevor das
 * Panel gemountet wird; geprüft wird der Listenausschnitt, nicht der Dialog.
 * Eindeutige Belegnummern halten die Aussage deterministisch, obwohl die Marke
 * von parallelen Läufen geteilt wird. Navigation: zuerst Tab, dann Monat —
 * ohne `page.goto`. Alle Panel-Locators sind auf <main> gescoped (D-10).
 */
const YEAR = 2026;
const SCOPE_MONTH = 9;
const OTHER_MONTH = 12;
const MONTH_NAME = 'September';

test.describe('EAR Listen folgen dem Cockpit-Monat (#264)', {lock: ['ea-month-2026-09', 'ea-month-2026-12']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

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

    async function selectMonth(page: Page, month: number): Promise<void> {
        const rail = page.getByRole('complementary', {name: 'Monate'});
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        const option = rail.getByTestId(`ea-month-option-${month}`);
        await expect(option).toBeVisible();
        await option.scrollIntoViewIfNeeded();
        // Die Leiste scrollt beim Öffnen zur aktiven Karte. Ein Klick auf die
        // Koordinaten vor dem Ende dieses Scrolls trifft den Nachbarmonat (CI:
        // Monat 9 gewählt, Adresse blieb auf 12). Der Klick wird deshalb
        // begrenzt wiederholt, solange die Adresse den gewählten Monat nicht nennt.
        await expect(async () => {
            await option.click();
            await expect(page).toHaveURL(new RegExp(`[?&]monat=${month}(?:&|$)`), {timeout: 2_000});
        }).toPass({timeout: 15_000});
    }

    async function createEntry(page: Page, headers: Record<string, string>, month: number, receipt: string): Promise<void> {
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: YEAR,
                month,
                day: 1,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E Listen-Umfang',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    async function uploadReceipt(page: Page, headers: Record<string, string>, month: number, receipt: string): Promise<void> {
        // Der Upload ist per sha256 idempotent: jedes Mal neue Bytes, damit
        // parallele Läufe nicht denselben Beleg wiederverwenden.
        const bytes = Buffer.concat([
            Buffer.from('%PDF-1.4\n% E2E Listen-Umfang\n'),
            Buffer.from(`% ${receipt}-${Date.now()}-${Math.random()}\n`),
        ]);
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.pdf`, mimeType: 'application/pdf', buffer: bytes},
                year: String(YEAR),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(response.status());
    }

    function entryRows(main: Locator): Locator {
        return main.locator('#ea-buchungen').locator('article:visible, tr:visible');
    }

    test('Buchungen: Monat zuerst, dann beide mit „Ganzes Jahr“',
        {tag: ['@regression']}, async ({page}) => {
            const headers = await login(page);
            const run = `E2E-SCOPE-B-${Date.now()}`;
            const inMonth = `${run}-M`;
            const otherMonth = `${run}-O`;
            await createEntry(page, headers, SCOPE_MONTH, inMonth);
            await createEntry(page, headers, OTHER_MONTH, otherMonth);

            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await selectMonth(page, SCOPE_MONTH);

            const main = page.getByRole('main');
            await expect(main.getByRole('heading', {name: `Ausgaben · ${MONTH_NAME} ${YEAR}`}))
                .toBeVisible({timeout: 30_000});
            await expect(main.getByRole('heading', {name: `Einnahmen · ${MONTH_NAME} ${YEAR}`}))
                .toBeVisible();
            await expect(entryRows(main).filter({hasText: inMonth})).toHaveCount(1);
            await expect(entryRows(main).filter({hasText: otherMonth})).toHaveCount(0);

            const toggle = main.getByRole('checkbox', {name: 'Ganzes Jahr'});
            await expect(toggle).not.toBeChecked();
            await toggle.check();
            await expect(page).toHaveURL(/[?&]zeitraum=jahr(?:&|$)/);
            await expect(main.getByRole('heading', {name: `Ausgaben · Jahr ${YEAR}`})).toBeVisible();
            await expect(main.getByRole('heading', {name: `Einnahmen · Jahr ${YEAR}`})).toBeVisible();
            await expect(entryRows(main).filter({hasText: inMonth})).toHaveCount(1);
            await expect(entryRows(main).filter({hasText: otherMonth})).toHaveCount(1);
        });

    test('Belege: Monat zuerst, dann beide mit „Ganzes Jahr“',
        {tag: ['@regression']}, async ({page}) => {
            const headers = await login(page);
            const run = `E2E-SCOPE-D-${Date.now()}`;
            const inMonth = `${run}-M`;
            const otherMonth = `${run}-O`;
            await uploadReceipt(page, headers, SCOPE_MONTH, inMonth);
            await uploadReceipt(page, headers, OTHER_MONTH, otherMonth);

            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Belege', exact: true}).click();
            await selectMonth(page, SCOPE_MONTH);

            const main = page.getByRole('main');
            await expect(main.getByTestId('ea-documents-scope'))
                .toContainText(`Belege · ${MONTH_NAME} ${YEAR}`, {timeout: 30_000});
            const rows = main.getByTestId('ea-documents-table').getByRole('row');
            await expect(rows.filter({hasText: inMonth})).toHaveCount(1);
            await expect(rows.filter({hasText: otherMonth})).toHaveCount(0);

            const toggle = main.getByRole('checkbox', {name: 'Ganzes Jahr'});
            await expect(toggle).not.toBeChecked();
            await toggle.check();
            await expect(page).toHaveURL(/[?&]zeitraum=jahr(?:&|$)/);
            await expect(main.getByTestId('ea-documents-scope'))
                .toContainText(`Belege · Jahr ${YEAR}`);
            await expect(rows.filter({hasText: inMonth})).toHaveCount(1);
            await expect(rows.filter({hasText: otherMonth})).toHaveCount(1);
        });

    test('Prüfungen: ein OK mit Hinweis kennzeichnet den Hinweis als informativ (#255)',
        {tag: ['@regression']}, async ({page}) => {
            const headers = await login(page);
            // Reset the shared September month first: a month lock only
            // serializes runs, it does not clear earlier data from this
            // spec or the job database. The checks below need the truly
            // empty month (CI 48750811312, Mobile).
            await resetEaMonth(page.request, headers, YEAR, SCOPE_MONTH);
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Monat', exact: true}).click();
            await selectMonth(page, SCOPE_MONTH);

            const main = page.getByRole('main');
            await expect(main.getByRole('heading', {name: 'Monatsabschluss'}))
                .toBeVisible({timeout: 30_000});
            // Der leere, isolierte Monat besteht die E1A/E1B-Prüfung; der
            // fachliche Hinweis darunter ist deshalb als informativ markiert
            // und widerspricht dem grünen Status nicht.
            const splitCheck = main.locator('li').filter({hasText: 'E1A/E1B aufgeteilt'}).first();
            await expect(splitCheck.getByText('OK', {exact: true})).toBeVisible();
            await expect(splitCheck.getByText('Hinweis (informativ):')).toBeVisible();
        });

    test('Aufteilung: Beleg ohne eigenen Betrag zeigt den Betrag der Buchung (#260)',
        {tag: ['@regression']}, async ({page}) => {
            const headers = await login(page);
            const run = `E2E-SCOPE-A-${Date.now()}`;
            const linked = `${run}-B`;
            const alone = `${run}-O`;
            const created = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: YEAR,
                    month: SCOPE_MONTH,
                    day: 2,
                    direction: 'expense',
                    kind_type: 'Software',
                    category: 'Software',
                    business_share: 50,
                    amount_cents: 10000,
                    receipt_no: linked,
                    description: 'E2E Aufteilung',
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            await uploadReceipt(page, headers, SCOPE_MONTH, linked);
            await uploadReceipt(page, headers, SCOPE_MONTH, alone);

            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Belege', exact: true}).click();
            await selectMonth(page, SCOPE_MONTH);

            const main = page.getByRole('main');
            const rows = main.getByTestId('ea-documents-table').getByRole('row');
            // Der Beleg trägt keinen eigenen Betrag; die verknüpfte Buchung
            // liefert 50 % von 100,00 € = 50,00 €, der Rest bleibt offen.
            await expect(rows.filter({hasText: linked}))
                .toContainText('Beleg 50,00 € (aus Buchung) · verteilt 0,00 € · offen 50,00 €');
            // Ohne Buchung und ohne Betrag ist der Beleg ausdrücklich nicht
            // zugeordnet statt "verteilt 0,00 € · offen —".
            await expect(rows.filter({hasText: alone}))
                .toContainText('Beleg — · nicht zugeordnet');
        });
});
