import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-107/D-110/D-117 und EUE-034: die interaktive Validierung im Buchungsdialog
 * verhindert unvollständige Daten; eine 9100-Buchung ohne Wareneingang speichert
 * direkt, und der offene WEB-Posten blockiert den Monatsabschluss (D-118).
 * #175 prüft dieselbe Grenze für die interne Ausgabe.
 * Alle Dialog- und Tabellenlocators sind auf <main> gescoped
 * (D-10); die Buchung selbst wird über die echte API geprüft.
 *
 * Keine bekannten Flakes.
 */
test.describe('EAR Buchungsvalidierung im Dialog (D-107)', {lock: ['ea-month-2026-12']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}, testInfo) => {
        // Desktop only: die Prüfungsspalte der Buchungstabelle ist Gegenstand des Tests.
        if (testInfo.project.name !== 'Desktop Chrome') test.skip();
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

    async function openBuchungen(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Buchungen'}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Buchungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    /** Die Zeile, die am Desktop tatsächlich gerendert wird (D-10: innerhalb von main). */
    function entryRow(main: Locator, receipt: string): Locator {
        return main.locator('#ea-buchungen').locator('tr:visible').filter({hasText: receipt}).first();
    }

    async function fetchEntry(page: Page, headers: Record<string, string>, receipt: string) {
        const response = await page.request.get('/api/management/ea/entries?year=2026', {headers});
        expect(response.ok()).toBe(true);
        const body = await response.json() as {
            entries: Array<{
                receipt_no: string | null;
                kind_type: string;
                category: string | null;
                e1a_code: string | null;
                amount_cents: number;
            }>;
        };
        const found = body.entries.find((item) => item.receipt_no === receipt);
        if (!found) throw new Error(`entry ${receipt} is missing from GET /api/management/ea/entries`);
        return found;
    }

    test('Pflicht-Kategorie blockiert den Save bis zur gültigen Auswahl',
        {tag: ['@feature:ea-validation']}, async ({page}) => {
            const headers = await login(page);
            const main = await openBuchungen(page);
            const receipt = `E2E-VALID-${Date.now()}`;

            await main.getByRole('button', {name: '+ Ausgabe'}).click();
            const dialog = main.getByRole('dialog', {name: 'Neue Ausgabe'});
            const save = dialog.getByRole('button', {name: 'Buchung speichern'});
            await expect(dialog).toBeVisible();
            await expect(save).toBeDisabled();

            // Betrag und Belegnummer allein reichen nicht: ohne Kategorie bleibt der Save zu.
            await dialog.getByLabel('Betrag (€)').fill('25');
            await dialog.getByLabel('Belegnummer').fill(receipt);
            await dialog.getByLabel('Beschreibung').fill('E2E Buchung');
            await expect(save).toBeDisabled();

            await dialog.getByLabel('Kategorie').selectOption({label: 'Software'});
            // Eine gespeicherte Artenliste normalisiert die Art auf den bare KZ-Code,
            // deshalb ist nur "→ 9190" stabil (der Bezeichnungsteil entfällt dann).
            // Saved kind lists normalise the label away; the KZ prefix is the invariant.
            await expect(dialog.getByTestId('ea-kind-details'))
                .toContainText('→ 9190');
            await expect(save).toBeEnabled();
            await save.click();
            await expect(dialog).toHaveCount(0);

            const row = entryRow(main, receipt);
            await expect(row).toBeVisible();
            await expect(row).toContainText('Software');

            const stored = await fetchEntry(page, headers, receipt);
            expect(stored.kind_type).toBe('Software');
            expect(stored.category).toBe('Software');
            expect(stored.e1a_code).toBe('9190');
            expect(stored.amount_cents).toBe(2500);
        });

    test('KZ 9100 ohne Wareneingang speichert direkt; der WEB-Check bleibt sichtbar',
        {tag: ['@feature:ea-validation']}, async ({page}) => {
            const headers = await login(page);
            const main = await openBuchungen(page);
            const receipt = `E2E-WEB-${Date.now()}`;

            await main.getByRole('button', {name: '+ Ausgabe'}).click();
            const dialog = main.getByRole('dialog', {name: 'Neue Ausgabe'});
            const save = dialog.getByRole('button', {name: 'Buchung speichern'});

            await dialog.getByLabel('Kategorie').selectOption({label: 'Wareneinkäufe'});
            await dialog.getByLabel('Betrag (€)').fill('100');
            await dialog.getByLabel('Belegnummer').fill(receipt);
            await dialog.getByLabel('Beschreibung').fill('E2E Wareneinkauf');

            // D-117: kein Bestätigungsdialog mehr; der offene WEB-Posten
            // blockiert den Monatsabschluss (D-118), nicht das Speichern.
            await expect(dialog.getByTestId('ea-web-confirmation')).toHaveCount(0);
            await expect(save).toBeEnabled();
            await save.click();
            await expect(dialog).toHaveCount(0);

            const row = entryRow(main, receipt);
            await expect(row).toBeVisible();
            // Keine harte Sperre: der offene Posten bleibt data-getrieben in der Prüfungsspalte.
            await expect(row).toContainText('Wareneingang ohne zugeordneten Lieferschein');

            // #156: die lange Prüfmeldung muss in der festen Badge-Pill bleiben
            // (whitespace-nowrap + truncate); der volle Text steht im title.
            const checkBadge = row.locator('span.badge')
                .filter({hasText: 'Wareneingang ohne zugeordneten Lieferschein'}).first();
            await expect(checkBadge).toBeVisible();
            const checkBox = await checkBadge.evaluate((element: HTMLElement) => ({
                clientHeight: element.clientHeight,
                scrollHeight: element.scrollHeight,
                title: element.getAttribute('title') ?? '',
            }));
            expect(checkBox.scrollHeight).toBeLessThanOrEqual(checkBox.clientHeight + 1);
            expect(checkBox.title).toContain('Wareneingang ohne zugeordneten Lieferschein');

            const stored = await fetchEntry(page, headers, receipt);
            expect(stored.kind_type).toBe('Wareneinkäufe');
            expect(stored.category).toBe('Wareneinkäufe');
            expect(stored.e1a_code).toBe('9100');
        });

    test('Vermietung behält E1B 9460 statt der Einnahme-Fallback-Kennzahl 9040',
        {tag: ['@feature:ea-validation']}, async ({page}) => {
            const headers = await login(page);
            const main = await openBuchungen(page);
            const receipt = `E2E-E1B-${Date.now()}`;

            await main.getByRole('button', {name: '+ Einnahme'}).click();
            const dialog = main.getByRole('dialog', {name: 'Neue Einnahme'});

            await dialog.getByLabel('Kategorie').selectOption({label: 'Vermietung Einnahmen'});
            // Der Bezeichnungsteil entfällt, sobald der Brand seine Artenliste
            // gespeichert hat (die abgeleiteten KZ werden auf bare Codes normalisiert).
            // Die fachliche Invariante ist der E1B-Präfix, nicht das Label.
            // Saved kind lists normalise the label away; the KZ prefix is the invariant.
            await expect(dialog.getByTestId('ea-kind-details'))
                .toContainText('→ E1B 9460');
            await expect(dialog.getByRole('button', {name: 'Buchung speichern'})).toBeDisabled();
            await dialog.getByLabel('Betrag (€)').fill('500');
            await dialog.getByLabel('Belegnummer').fill(receipt);
            await dialog.getByLabel('Beschreibung').fill('E2E Mieteinnahme');
            await dialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(dialog).toHaveCount(0);

            await expect(entryRow(main, receipt)).toBeVisible();
            const stored = await fetchEntry(page, headers, receipt);
            expect(stored.e1a_code).toBe('E1B 9460');
            expect(stored.category).toBe('Vermietung Einnahmen');
        });

    // D-116 (#119): the hours form asks for date and time, and the server
    // derives year, month and day from that timestamp. The cockpit month stays
    // the list scope, so the test books inside the prefilled month.
    test('Stunden erfassen Datum und Uhrzeit ohne Tag oder Monat im Request',
        {tag: ['@feature:ea-validation']}, async ({page}) => {
            const headers = await login(page);

            await new SidebarHelper(page).navigateTo('EA Rechnung');
            await page.getByRole('tab', {name: 'Monat', exact: true}).click();
            const main = page.getByRole('main');
            await expect(main.getByRole('heading', {name: 'Stundenbuch', exact: true}))
                .toBeVisible({timeout: 30_000});

            const dateInput = main.getByLabel('Datum');
            await expect(dateInput).toHaveAttribute('type', 'date');
            const prefilled = await dateInput.inputValue();
            expect(prefilled).toMatch(/^\d{4}-\d{2}-\d{2}$/);

            // Erster Tag desselben Monats: nie in der Zukunft (#404 blockiert
            // den 12. an den ersten zehn Tagen eines Monats), bleibt aber ein
            // vom Dialog vorbefülltes, nur im Tag verändertes Datum.
            const targetDate = `${prefilled.slice(0, 8)}01`;
            await dateInput.fill(targetDate);
            await main.getByLabel('Uhrzeit').fill('09:30');
            await main.getByLabel('Stunden').fill('1,5');
            await main.getByRole('button', {name: 'Stunden speichern'}).click();

            const [year, month, day] = targetDate.split('-').map(Number);
            const displayDate = `${String(day).padStart(2, '0')}.${String(month).padStart(2, '0')}.${year}`;
            const row = main.getByRole('row').filter({hasText: displayDate}).first();
            await expect(row).toBeVisible();
            await expect(row).toContainText('09:30');
            await expect(row).toContainText('1 h 30 min');

            const response = await page.request.get(
                `/api/management/ea/hours?year=${year}&month=${month}`,
                {headers},
            );
            expect(response.ok()).toBe(true);
            const body = await response.json() as {
                hours: Array<{date: string; time: string; year: number; month: number; day: number; minutes: number}>;
            };
            const stored = body.hours.find((entry) => entry.date === targetDate && entry.time === '09:30');
            if (!stored) throw new Error(`hour ${targetDate} 09:30 is missing from GET /ea/hours`);
            expect(stored.year).toBe(year);
            expect(stored.month).toBe(month);
            expect(stored.day).toBe(day);
            expect(stored.minutes).toBe(90);
        });

    // #175: die interne Ausgabe speicherte trotz leerer Pflichtfelder; erst
    // der Server hat mit 422 abgewiesen. Der Knopf spiegelt jetzt dieselben
    // Regeln wie Betrag und Beschreibung im Buchungsdialog.
    test('Interne Ausgabe verlangt Betrag und Beschreibung, bevor sie gespeichert wird (#175)',
        {tag: ['@feature:ea-validation']}, async ({page}) => {
            const headers = await login(page);
            const main = await openBuchungen(page);
            const description = `E2E-IA-${Date.now()}`;

            await main.getByRole('button', {name: '+ Interne Ausgabe'}).click();
            const dialog = main.getByRole('dialog', {name: 'Interne Ausgabe erstellen'});
            const save = dialog.getByRole('button', {name: 'Interne Ausgabe speichern'});
            await expect(dialog).toBeVisible();
            await expect(save).toBeDisabled();

            // Der Betrag allein reicht nicht: die Beschreibung ist Pflicht.
            await dialog.getByLabel('Betrag (€)').fill('42,50');
            await expect(save).toBeDisabled();

            await dialog.getByLabel('Beschreibung').fill(description);
            await expect(save).toBeEnabled();
            await save.click();

            // Nach dem Speichern bleibt der Dialog mit dem PDF-Nachweis offen.
            const pdfButton = dialog.getByRole('button', {name: 'PDF der internen Ausgabe herunterladen'});
            await expect(pdfButton).toBeVisible();

            // #402/Item 9: ein zweites Speichern ist gesperrt — der Knopf ist
            // nach dem Anlegen deaktiviert (die Buchung existiert genau einmal,
            // unten per GET gezählt).
            await expect(save).toBeDisabled();

            // #402/Item 9: der PDF-Klick bereitet zuerst vor (POST), dann lädt
            // er die interne Ausgabe (GET) — die Reihenfolge ist der Nachweis.
            const order: string[] = [];
            const watch = (request: {method: () => string; url: () => string}) => {
                const path = new URL(request.url()).pathname;
                if (request.method() === 'POST' && path === '/api/management/ea/closing-preparation') {
                    order.push('prepare');
                }
                if (request.method() === 'GET' && path === '/api/management/ea/pdf/interne-ausgabe') {
                    order.push('pdf');
                }
            };
            page.on('request', watch);
            const preparedResponse = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && new URL(response.url()).pathname === '/api/management/ea/closing-preparation');
            const pdfResponse = page.waitForResponse((response) =>
                response.request().method() === 'GET'
                && new URL(response.url()).pathname === '/api/management/ea/pdf/interne-ausgabe');
            await pdfButton.click();
            expect((await preparedResponse).status()).toBe(200);
            expect((await pdfResponse).status()).toBe(200);
            page.off('request', watch);
            expect(order).toEqual(['prepare', 'pdf']);

            await dialog.getByRole('button', {name: 'Schließen'}).click();
            await expect(dialog).toHaveCount(0);

            const response = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(response.ok()).toBe(true);
            const body = await response.json() as {
                entries: Array<{description: string | null; amount_cents: number; receipt_no: string | null}>;
            };
            // #402/Item 9: genau eine Buchung trotz des gesperrten Zweit-Saves.
            const storedEntries = body.entries.filter((entry) => entry.description === description);
            expect(storedEntries).toHaveLength(1);
            expect(storedEntries[0]?.amount_cents).toBe(4250);
            // Der PDF-Klick oben hat die Abschlussvorbereitung bereits
            // ausgelöst: die IA-Nummer steht auf der Buchung (#384/#267).
            expect(storedEntries[0]?.receipt_no).toMatch(/^IA-2026-\d{3,}$/);

            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year: 2026},
            });
            expect(prepared.status(), await prepared.text()).toBe(200);

            const afterResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(afterResponse.ok()).toBe(true);
            const afterBody = await afterResponse.json() as {
                entries: Array<{description: string | null; receipt_no: string | null}>;
            };
            const preparedEntry = afterBody.entries.find((entry) => entry.description === description);
            // Die interne Ausgabe ist selbst der Belegnachweis (Portal #91).
            // #267: eine Reihe je Jahr, IA-<Jahr>-<NNN> (wächst über drei Stellen).
            expect(preparedEntry?.receipt_no).toMatch(/^IA-2026-\d{3,}$/);
        });
});
