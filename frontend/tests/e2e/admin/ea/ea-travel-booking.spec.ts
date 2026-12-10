import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';

/**
 * D-126 (#97): der Reisen-Tab ist kein reiner Rechner mehr. Speichern erzeugt
 * die Journalbuchung(en) mit KZ 9160 und die Interne Ausgaben; eine Übernachtung
 * mit eigenem Beleg wird eine eigene Buchung. Löschen der Reise entfernt die
 * Buchungen wieder. Die Monatswirkung zählt genau einmal (FR-Zeile plus
 * A-Buchung, nicht doppelt).
 */
const LOCK_NOW = new Date();
const TRAVEL_MONTH_LOCK = `ea-month-${LOCK_NOW.getFullYear()}-${String(LOCK_NOW.getMonth() + 1).padStart(2, '0')}`;

test.describe('Reise speichern erzeugt Buchungen und Interne Ausgaben (D-126)', {lock: TRAVEL_MONTH_LOCK}, () => {
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Speicher-Flow wird einmal geprüft');

    let helper: E2ESessionHelper;
    let admin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('speichert Reise und Übernachtung als Buchungen und entfernt sie beim Löschen',
        {tag: ['@feature:ea-travel-booking']}, async ({page}) => {
            const auth = new AuthHelper(page);
            const now = new Date();
            const year = now.getFullYear();
            const fixtureMonth = now.getMonth() + 1;

            await auth.login(admin.email, admin.password);
            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            // #430: ohne Deep-Link wählt das Cockpit den frühesten offenen
            // Monat — im geteilten Brand wäre das der Januar, nicht der
            // laufende Monat, den dieser Spec liest. Der explizite Deep-Link
            // pinnt den Cockpit-Monat auf das Fixture-Ziel; ein gültiger
            // `?monat=` gewinnt laut Vertrag immer gegen den Standard.
            await page.goto(`/steuern?bereich=reisen&jahr=${year}&monat=${fixtureMonth}`);
            await expect(page.getByRole('combobox', {name: 'Jahr', exact: true})).toHaveValue(String(year));

            const main = page.getByRole('main');
            await page.getByRole('tab', {name: 'Reisen', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Reisekosten', exact: true})).toBeVisible();

            const vehicle = main.getByLabel('Fahrzeug');
            await expect(vehicle.locator('option').first()).toBeAttached();

            // Two business days and one business night create the night
            // allowance; the night may carry its own receipt and then becomes
            // its own booking. "Tage" also matches "Geschäftliche Tage" (#285),
            // so every count uses the canonical aria-label with exact matching.
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            await main.getByLabel('Geschäftliche Tage', { exact: true }).fill('2');
            await main.getByLabel('Geschäftliche Nächte', { exact: true }).fill('1');
            await main.getByRole('button', {name: 'Reisekosten berechnen'}).click();
            await expect(main.getByText('Betrieblicher Anteil')).toBeVisible();

            const tripReceipt = `E2E-TRIP-${Date.now()}`;
            const nightReceipt = `E2E-HOTEL-${Date.now()}`;
            await main.getByLabel('Belegnummer', {exact: true}).fill(tripReceipt);

            const overnight = main.getByLabel('Übernachtung mit eigenem Beleg');
            await expect(overnight).toBeVisible();
            await overnight.check();
            await main.getByLabel('Belegnummer Übernachtung').fill(nightReceipt);

            await main.getByRole('button', {name: 'Reise speichern', exact: true}).click();
            await expect(main.getByText('Reise gespeichert und gebucht.')).toBeVisible();
            await expect(main.getByRole('row', {name: new RegExp(tripReceipt)})).toBeVisible();

            // The bookings tab shows both generated A lines with KZ 9160.
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            const bookings = main.locator('#ea-buchungen');
            const tripRow = bookings.locator('tr:visible').filter({hasText: tripReceipt}).first();
            const nightRow = bookings.locator('tr:visible').filter({hasText: nightReceipt}).first();
            await expect(tripRow).toBeVisible();
            await expect(nightRow).toBeVisible();
            await expect(tripRow).toContainText('Reisen/Diäten');
            await expect(nightRow).toContainText('Nächtigung');

            const entriesResponse = await page.request.get(
                `/api/management/ea/entries?year=${year}`,
                {headers},
            );
            expect(entriesResponse.ok()).toBe(true);
            const entriesBody = await entriesResponse.json() as {
                entries: Array<{
                    receipt_no: string | null;
                    e1a_code: string | null;
                    external_id: string | null;
                    amount_cents: number;
                    business_amount_cents: number;
                }>;
            };
            const tripEntry = entriesBody.entries.find((entry) => entry.receipt_no === tripReceipt);
            const nightEntry = entriesBody.entries.find((entry) => entry.receipt_no === nightReceipt);
            if (!tripEntry || !nightEntry) {
                throw new Error('the generated travel bookings are missing from GET /ea/entries');
            }
            expect(tripEntry.e1a_code).toBe('9160');
            expect(nightEntry.e1a_code).toBe('9160');
            expect(tripEntry.external_id).toMatch(/^travel:\d+$/);
            expect(nightEntry.external_id).toMatch(/^travel:\d+:night$/);

            // D-126: the trip is booked once. The FR line stays visible but the
            // month carries the business amount in the A sum, not twice.
            const monthResponse = await page.request.get(
                `/api/management/ea/month?year=${year}&month=${fixtureMonth}`,
                {headers},
            );
            expect(monthResponse.ok()).toBe(true);
            const month = await monthResponse.json() as {
                totals: {travel_cents: number; expense_cents: number};
                lines: Array<{type: string; receipt_no: string | null; business_amount_cents: number; booked?: boolean}>;
            };
            expect(month.totals.travel_cents).toBe(0);
            // Der E2E-Brand ist zwischen den Workern geteilt: andere Specs buchen
            // im selben laufenden Monat, eine absolute Monatssumme wäre nicht
            // reproduzierbar. Die eigenen Belegnummern sind dagegen exakt: je
            // Beleg genau eine A-Zeile mit dem gebuchten Betriebsbetrag.
            const travelLines = month.lines.filter((line) =>
                line.type === 'A' && (line.receipt_no === tripReceipt || line.receipt_no === nightReceipt));
            expect(travelLines.map((line) => line.receipt_no).sort())
                .toEqual([tripReceipt, nightReceipt].sort());
            expect(travelLines.reduce((sum, line) => sum + line.business_amount_cents, 0))
                .toBe(tripEntry.business_amount_cents + nightEntry.business_amount_cents);
            const fr = month.lines.find((line) => line.type === 'FR' && line.receipt_no === tripReceipt);
            expect(fr?.booked).toBe(true);
            expect(fr?.business_amount_cents).toBe(0);

            // Deleting the trip removes its bookings again.
            await page.getByRole('tab', {name: 'Reisen', exact: true}).click();
            // #209: the styled dialog replaces the native browser confirm.
            await main.getByRole('button', {name: `Reise ${tripReceipt} löschen`}).click();
            const dialog = page.getByRole('dialog', {name: 'Reise löschen?'});
            await expect(dialog).toContainText(tripReceipt);
            await dialog.getByRole('button', {name: 'Löschen'}).click();
            await expect(main.getByRole('row', {name: new RegExp(tripReceipt)})).toHaveCount(0);

            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await expect(bookings.locator('tr:visible').filter({hasText: tripReceipt})).toHaveCount(0);
            await expect(bookings.locator('tr:visible').filter({hasText: nightReceipt})).toHaveCount(0);
        });
});
