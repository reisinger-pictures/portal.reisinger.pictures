import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #179: Die fehlende SV-Zahlung ist in der Übersicht als „fehlt" markiert und
 * der Button „SV-Buchung vorbereiten" öffnet den normalen Ausgaben-Dialog mit
 * einem Entwurf aus der jahresabhängigen SV-Berechnung. Gespeichert wird erst
 * über „Buchung speichern" — der Entwurf bucht nichts von selbst (D-104) und
 * läuft durch dieselbe Monatssperre (D-97) wie jede andere Buchung.
 *
 * Die Erinnerung ist bis zu einer Owner-Entscheidung bewusst auf Q2 begrenzt
 * (features/ea/05-ui.md); Q1/Q3/Q4 erscheinen hier nicht.
 */
test.describe('EAR Übersicht — fehlende SV-Zahlung vorbereiten', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('markiert die fehlende Q2-Zahlung und speichert den vorbereiteten Entwurf', { tag: ['@feature:ea-sv'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Buchungen' }).click();

        const missing = main.getByTestId('ea-sv-missing');
        await expect(missing).toBeVisible();
        await expect(missing).toContainText('fehlt');
        await expect(missing).toContainText('Sozialversicherung Q2 2026');

        await missing.getByRole('button', { name: 'SV-Buchung vorbereiten' }).click();

        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();
        // Der Entwurf steht im Quartalsmonat, mit der Kategorie hinter KZ 9225
        // und dem Betrag aus der jahresabhängigen SV-Berechnung (nicht 38,85 €).
        await expect(dialog.getByLabel('Monat')).toHaveValue('6');
        await expect(dialog.locator('select[name="kindType"]')).toHaveValue('SV-Beiträge');
        await expect(dialog.getByLabel('Betriebsanteil (%)')).toHaveValue('100');
        await expect(dialog.getByLabel('Betrag (€)')).not.toHaveValue('');
        await expect(dialog.getByLabel('Beschreibung')).toHaveValue('Sozialversicherung Q2 2026');

        // Eindeutige Belegnummer: der E2E-Brand wird zwischen Läufen geteilt.
        await dialog.getByLabel('Belegnummer').fill(`E2E-SV-${Date.now()}`);
        await dialog.getByRole('button', { name: 'Buchung speichern' }).click();
        await expect(dialog).toHaveCount(0);

        // Die Markierung verschwindet, sobald die 9225-Buchung im Quartal liegt.
        await expect(main.getByTestId('ea-sv-missing')).toHaveCount(0);
        await expect(main.getByText(/Sozialversicherung: noch keine ausreichende 9225-Buchung/)).toHaveCount(0);
    });
});
