import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #199 (F10): the trigger and the dialog must use one term. Preparing an
 * invoice is not a booking — the booking only appears once a payment date is
 * set (D-104 exception for unpaid preparations).
 */
test.describe('EA Rechnung einheitliche Wortwahl (#199)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Button und Dialog heißen „Rechnung vorbereiten“ und nennen das Zahlungsdatum', { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        // Die Tab-Leiste steht als Geschwister von <main>; nur der Tab-Locator
        // ist seitenweit, alle geprüften Elemente bleiben im <main>-Scope.
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();

        const button = main.getByRole('button', { name: 'Rechnung vorbereiten' });
        await expect(button).toBeVisible({ timeout: 20_000 });
        await expect(main.getByRole('button', { name: 'Rechnung erstellen' })).toHaveCount(0);

        await button.click();
        const dialog = main.getByRole('dialog', { name: 'Rechnung vorbereiten' });
        await expect(dialog).toBeVisible();
        await expect(dialog.getByRole('heading', { name: 'Rechnung vorbereiten' })).toBeVisible();
        await expect(dialog.getByRole('note'))
            .toContainText('Die Buchung entsteht erst, wenn Sie das Zahlungsdatum setzen.');

        await dialog.getByRole('button', { name: 'Schließen' }).click();
        await expect(dialog).toHaveCount(0);
    });

    test('#265: die vorgeschlagene R-Nummer ist schreibgeschützt und erscheint nach dem Speichern in der Liste', { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
        await main.getByRole('button', { name: 'Rechnung vorbereiten' }).click();

        let dialog = main.getByRole('dialog', { name: 'Rechnung vorbereiten' });
        const numberText = dialog.getByTestId('ea-invoice-number');
        await expect(numberText).toHaveText(/^R-\d{4}-\d{3,}$/, { timeout: 20_000 });
        const number = (await numberText.innerText()).trim();
        await expect(dialog.locator('input[name="invoiceNumber"]')).toHaveCount(0);
        await expect(dialog.getByText('Die Nummer wird beim Speichern verbindlich.')).toBeVisible();

        await dialog.getByLabel('Betrag (€)').fill('149,00');
        await dialog.getByRole('button', { name: 'Rechnung vorbereiten' }).click();
        await expect(dialog).toHaveCount(0);

        // Der Server vergibt die nächste Nummer erst nach dem Speichern; der
        // Dialog muss sie beim erneuten Öffnen frisch holen und darf nicht die
        // eben vergebene Nummer aus dem SWR-Cache zeigen.
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        const preview = await page.request.get(
            '/api/management/ea/invoice-preparations/next-number?year=2026',
            {headers},
        );
        expect(preview.status(), await preview.text()).toBe(200);
        const next = (await preview.json() as {invoice_number: string}).invoice_number;
        expect(next).not.toBe(number);

        // Die Vorbereitung steht in der Liste desselben Dialogs; nach dem
        // Speichern erneut öffnen und dieselbe Nummer dort nachweisen.
        await main.getByRole('button', { name: 'Rechnung vorbereiten' }).click();
        dialog = main.getByRole('dialog', { name: 'Rechnung vorbereiten' });
        await expect(dialog.locator('li').filter({ hasText: number })).toBeVisible();
        await expect(dialog.getByTestId('ea-invoice-number')).toHaveText(next);
    });
});
