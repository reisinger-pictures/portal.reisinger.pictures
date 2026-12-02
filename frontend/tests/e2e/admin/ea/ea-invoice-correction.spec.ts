import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('EAR Rechnungskorrektur', () => {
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

        const invoiceNumber = `E2E-KORR-${Date.now()}`;
        const preparation = await page.request.post('/api/management/ea/invoice-preparations', {
            headers,
            data: { invoice_number: invoiceNumber, year: 2026, month: 5, day: 12, amount_cents: 100000 },
        });
        expect(preparation.status(), `preparation failed: ${await preparation.text()}`).toBe(201);
        const preparationId = (await preparation.json() as { preparation: { id: number } }).preparation.id;

        const paid = await page.request.put(`/api/management/ea/invoice-preparations/${preparationId}/mark-paid`, {
            headers,
            data: { paid_date: '2026-05-20' },
        });
        expect(paid.status(), `mark-paid failed: ${await paid.text()}`).toBe(200);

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
});
