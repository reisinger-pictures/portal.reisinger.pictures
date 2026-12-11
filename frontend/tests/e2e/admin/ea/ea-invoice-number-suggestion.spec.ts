import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// RE-10: die Vorschau reserviert nichts; die Nummer wird erst beim
// Generieren verbindlich reserviert (Wortlaut wie im Produkt).
const SUGGESTION_HINT = 'Die Nummer ist ein Vorschlag des Servers und wird erst beim Generieren reserviert.';

/**
 * #292: the manual document's Belegnummer is the server's non-reserving
 * next-number peek. It follows the Rechnungsdatum's year, a user-typed number is
 * never overwritten by a late preview, and offers keep their client-side `A-`
 * number without the hint.
 *
 * Read-only apart from navigation: no preparation is created, so no number is
 * reserved and no isolated booking year is written. The years used for the
 * comparison come from the reserved 3200-3599 range so a concurrent writer
 * cannot shift the peek while this test compares it.
 */
test.describe('EA Belegnummer-Vorschlag (#292)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Manuelle Rechnung zeigt einen nicht reservierten Servervorschlag, Angebote behalten ihre A-Nummer',
        { tag: ['@feature:ea-invoice-number-suggestion'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const sidebar = new SidebarHelper(page);
            await sidebar.navigateTo('Manuelle Rechnung');
            await expect(page).toHaveURL(/.*\/admin-manual-invoice/);

            const main = page.getByRole('main');
            // The labels have no `for`/wrapping input; the `.form-control` group
            // carrying the label is the contract the neighbouring specs use.
            const belegnummer = () => main.locator('.form-control').filter({ hasText: 'Belegnummer' }).locator('input');
            const rechnungsdatum = () => main.locator('.form-control').filter({ hasText: 'Rechnungsdatum' }).locator('input');

            // 1) Der Vorschlag stammt vom Server und trägt das R-Präfix.
            await expect(main.getByRole('heading', { name: 'Rechnungsdetails' })).toBeVisible();
            await expect(belegnummer()).toHaveValue(/^R-\d{4}-\d{3,}$/, { timeout: 20_000 });
            await expect(main.getByText(SUGGESTION_HINT, { exact: true })).toBeVisible();

            // 2) Ein anderes Rechnungsdatum ändert nur den Vorschlag, nicht den Zähler.
            const yearA = 3200 + Math.floor(Math.random() * 400);
            const yearB = yearA === 3599 ? 3200 : yearA + 1;
            await rechnungsdatum().fill(`${yearA}-06-15`);
            await expect(belegnummer()).toHaveValue(new RegExp(`^R-${yearA}-\\d{3,}$`), { timeout: 20_000 });
            const before = (await belegnummer().inputValue()).trim();

            await rechnungsdatum().fill(`${yearB}-06-15`);
            await expect(belegnummer()).toHaveValue(new RegExp(`^R-${yearB}-\\d{3,}$`), { timeout: 20_000 });
            const after = (await belegnummer().inputValue()).trim();
            expect(after.slice(2, 6)).not.toBe(before.slice(2, 6));

            // Der peek-Aufruf der Seite hat nichts reserviert: das Jahr von
            // `before` meldet weiter exakt denselben Vorschlag.
            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            const previewResponse = await page.request.get(
                `/api/management/ea/invoice-preparations/next-number?year=${yearA}`,
                { headers },
            );
            expect(previewResponse.status(), await previewResponse.text()).toBe(200);
            const preview = await previewResponse.json() as { invoice_number: string };
            expect(preview.invoice_number).toBe(before);

            // 3) Das Angebot behält seine clientseitige Nummer und zeigt keinen Hinweis.
            // Die Rechnungsdatum-Eingabe hat den Entwurf „dirty" gesetzt; der
            // globale Schutz (UIProvider) hält den Sidebar-Link zurück, bis
            // „Trotzdem fortfahren" bestätigt ist. Ohne diese Bestätigung
            // bleibt die URL auf /admin-manual-invoice (CI-Run 46977341455).
            await sidebar.navigateTo('Manuelles Angebot');
            const unsaved = page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' });
            await expect(unsaved).toBeVisible();
            await unsaved.getByRole('button', { name: 'Trotzdem fortfahren' }).click();
            await expect(page).toHaveURL(/.*\/admin-manual-offer/);
            await expect(main.getByRole('heading', { name: 'Angebotsdetails' })).toBeVisible();
            await expect(belegnummer()).toHaveValue(/^A-\d{4}-\d{3}$/, { timeout: 20_000 });
            await expect(main.getByText(SUGGESTION_HINT, { exact: true })).toHaveCount(0);

            // 4) Eine selbst eingegebene Nummer überlebt eine frische Vorschau-Antwort.
            await sidebar.navigateTo('Manuelle Rechnung');
            await expect(page).toHaveURL(/.*\/admin-manual-invoice/);
            // RE-16: der Entwurf aus Schritt 2 liegt noch im Browser — die
            // Rückkehr zeigt den Restore-Prompt statt des Formulars.
            const draftPrompt = main.getByTestId('manual-invoice-saved-draft-prompt');
            const promptShown = await draftPrompt.waitFor({ state: 'visible', timeout: 5_000 }).then(() => true).catch(() => false);
            if (promptShown) {
                await draftPrompt.getByRole('button', { name: 'Entwurf wiederherstellen' }).click();
            }
            await expect(belegnummer()).toHaveValue(/^R-\d{4}-\d{3,}$/, { timeout: 20_000 });
            const custom = `E2E-${Date.now()}`;
            await belegnummer().fill(custom);
            await expect(belegnummer()).toHaveValue(custom);

            const yearC = yearB === 3599 ? 3200 : yearB + 1;
            const refreshed = page.waitForResponse((response) =>
                response.request().method() === 'GET'
                && new URL(response.url()).pathname === '/api/management/ea/invoice-preparations/next-number'
                && response.url().includes(`year=${yearC}`));
            await rechnungsdatum().fill(`${yearC}-07-20`);
            expect((await refreshed).status()).toBe(200);
            await expect(belegnummer()).toHaveValue(custom);
        });
});
