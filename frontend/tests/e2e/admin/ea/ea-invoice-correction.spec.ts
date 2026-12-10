import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('EAR Rechnungskorrektur', {lock: 'ea-month-2026-05'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    // #88/D-95: die Korrektur hängt an der gewählten Buchung; das frühere
    // globale Formular auf der Seite ist entfallen. Eine korrigierbare Buchung
    // entsteht nur über die Rechnungsübernahme — die Vorbereitung wird deshalb
    // per API angelegt und über `mark-paid` gebucht (derselbe Pfad, den der
    // Rechnungsdialog nutzt); geprüft wird danach der UI-Fluss im Dialog.
    test('Buchung öffnet die Rechnungskorrektur und bucht die Teilrückzahlung', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};

        const suppliedNumber = `E2E-KORR-${Date.now()}`;
        const preparation = await page.request.post('/api/management/ea/invoice-preparations', {
            headers,
            data: { invoice_number: suppliedNumber, year: 2026, month: 5, day: 12, amount_cents: 100000 },
        });
        expect(preparation.status(), `preparation failed: ${await preparation.text()}`).toBe(201);
        const preparationId = (await preparation.json() as { preparation: { id: number } }).preparation.id;

        const paid = await page.request.put(`/api/management/ea/invoice-preparations/${preparationId}/mark-paid`, {
            headers,
            data: { paid_date: '2026-05-20' },
        });
        expect(paid.status(), `mark-paid failed: ${await paid.text()}`).toBe(200);

        // #384: die vom Client gelieferte Nummer wird verworfen. Die verbindliche
        // R-Nummer vergibt erst die Abschlussvorbereitung des Buchungsmonats —
        // danach trägt die gebuchte Rechnung sie, und genau sie ist die
        // Identität, über die Zeile und Korrekturdialog sie finden.
        const prepared = await page.request.post('/api/management/ea/closing-preparation', {
            headers,
            data: { year: 2026, month: 5 },
        });
        expect(prepared.status(), `closing preparation failed: ${await prepared.text()}`).toBe(200);
        const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(entriesResponse.ok()).toBe(true);
        const entriesBody = await entriesResponse.json() as {
            entries: Array<{ amount_cents: number; month: number; receipt_no: string | null }>;
        };
        const booked = entriesBody.entries.find((entry) =>
            entry.amount_cents === 100000 && entry.month === 5);
        expect(booked?.receipt_no).toMatch(/^R-2026-\d{3,}$/);
        const invoiceNumber = booked?.receipt_no ?? '';

        // Erst nach den Fixtures mounten: SWR lädt die Buchungen genau einmal.
        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
        // #264: the fixture lives in May; the year scope keeps it visible.
        await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();

        const row = main.locator('#ea-buchungen').locator('tr:visible, article:visible')
            .filter({ hasText: invoiceNumber }).first();
        await expect(row).toBeVisible();
        await row.getByRole('button', { name: 'Korrektur' }).click();

        const dialog = main.getByRole('dialog', { name: 'Rechnungskorrektur' });
        await expect(dialog).toBeVisible();
        // Rechnungsnummer und Ursprungsbetrag sind aus der Buchung vorbelegt.
        await expect(dialog).toContainText(invoiceNumber);
        await expect(dialog).toContainText('1.000,00 €');

        await dialog.getByLabel('Rückzahlung (€)').fill('70,00');
        await dialog.getByLabel('Grund der Korrektur').fill('Extern erstattet');

        const posted = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/entries/invoice-corrections'));
        await dialog.getByRole('button', { name: 'Rechnungskorrektur buchen' }).click();
        const response = await posted;
        expect(response.status()).toBe(201);
        const body = await response.json() as {
            entry: { direction: string; amount_cents: number; category: string; receipt_no: string };
        };
        expect(body.entry.direction).toBe('income');
        expect(body.entry.amount_cents).toBe(-7000);
        expect(body.entry.category).toBe('Rechnungskorrektur');
        expect(body.entry.receipt_no).toBe(invoiceNumber);
        await expect(dialog).toHaveCount(0);
    });

    // RE-02: vor der Abschlussvorbereitung (#384) trägt die gebuchte
    // Vorbereitung noch keine Nummer — die Zeile zeigt das Badge
    // „Nummer folgt mit der Abschlussvorbereitung" und keinen
    // Korrektur-Knopf, statt kommentarlos ohne Aktion dazustehen.
    test('nummerlose Vorbereitungs-Buchung zeigt das Badge „Nummer folgt“ und keine Korrektur', { tag: ['@regression', '@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};

        // RE-02 setzt eine gebuchte Vorbereitung *ohne* Nummer voraus. Der
        // Brand ist geteilt, und `POST /ea/closing-preparation` vergibt die
        // `r`-Serie jahresweit an alle bezahlten Vorbereitungen — auch an
        // diese, wenn ein fremder Spec (oder der erste Fall dieser Datei)
        // parallel läuft. Die Vorbedingung wird deshalb je Versuch neu
        // hergestellt und über die eigene, eindeutige Betragssumme
        // identifiziert; geprüft wird unverändert Badge + fehlender
        // Korrektur-Knopf an genau dieser nummerlosen Zeile.
        const centsText = (value: number): string =>
            `${(value / 100).toLocaleString('de-DE', {minimumFractionDigits: 2, maximumFractionDigits: 2})} €`;
        const baseAmount = 100000 + Number(String(Date.now()).slice(-4));
        let checkedAmount: number | null = null;

        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');

        for (let attempt = 0; attempt < 3; attempt++) {
            const amount = baseAmount + attempt * 7;
            const preparation = await page.request.post('/api/management/ea/invoice-preparations', {
                headers,
                data: { year: 2026, month: 5, day: 12, amount_cents: amount },
            });
            expect(preparation.status(), `preparation failed: ${await preparation.text()}`).toBe(201);
            const preparationId = (await preparation.json() as { preparation: { id: number } }).preparation.id;

            const paid = await page.request.put(`/api/management/ea/invoice-preparations/${preparationId}/mark-paid`, {
                headers,
                data: { paid_date: '2026-05-20' },
            });
            expect(paid.status(), `mark-paid failed: ${await paid.text()}`).toBe(200);

            // Bewusst KEINE eigene Abschlussvorbereitung: die Nummer folgt
            // erst mit ihr. Der erste Mount liest die Buchungen genau einmal,
            // deshalb entscheidet jede Runde mit einem frischen Seitenaufbau.
            await page.reload();
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
            await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();

            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
            expect(entriesResponse.ok()).toBe(true);
            const entriesBody = await entriesResponse.json() as {
                entries: Array<{ amount_cents: number; month: number; receipt_no: string | null; external_id?: string | null }>;
            };
            const booked = entriesBody.entries.find((entry) =>
                entry.amount_cents === amount && entry.month === 5);
            expect(booked?.external_id ?? '').toMatch(/^invoice-preparation:/);

            const income = main.getByTestId('ea-entries-section-income');
            const pendingRow = income.locator('tr:visible, article:visible')
                .filter({hasText: centsText(amount)})
                .first();
            await expect(pendingRow).toBeVisible();

            if (booked?.receipt_no === null
                && await pendingRow.getByTestId('ea-entry-invoice-number-pending').count() === 1) {
                checkedAmount = amount;
                break;
            }
            // Runde verloren: eine fremde Abschlussvorbereitung hat die Nummer
            // bereits vergeben (die Zeile zeigt dann keinen offenen Zustand).
        }

        expect(checkedAmount, 'keine nummerlose Vorbereitungs-Buchung herstellbar').not.toBeNull();
        const income = main.getByTestId('ea-entries-section-income');
        // RE-02 gilt je Zeile: der Jahresscope ist brandweit geteilt, nummerierte
        // Einnahmen anderer Specs tragen zu Recht einen Korrektur-Knopf. Die
        // Aussage wird deshalb auf die nummerlose Zeile (Badge + Fixture-Betrag)
        // gescoped statt auf den ganzen Einnahmen-Abschnitt.
        const pendingRow = income.locator('tr:visible, article:visible')
            .filter({hasText: centsText(checkedAmount!)})
            .first();
        await expect(pendingRow.getByTestId('ea-entry-invoice-number-pending'))
            .toContainText('Nummer folgt mit der Abschlussvorbereitung');
        await expect(pendingRow.getByRole('button', { name: 'Korrektur' })).toHaveCount(0);
        // RE-01: die Buchhaltung erklärt, dass offene Vorbereitungen unsichtbar sind.
        await expect(main.getByTestId('ea-entries-invoice-preparation-note'))
            .toContainText('Offene Vorbereitungen sind in der Buchhaltung nicht sichtbar');
    });
});
