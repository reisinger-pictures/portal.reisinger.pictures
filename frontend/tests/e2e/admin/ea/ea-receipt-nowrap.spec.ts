import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #173 (UX-09): a receipt number is one token. The four EA tables rendered it
 * as bare text without `whitespace-nowrap`, so `KERSCHI-2026-05` broke in the
 * middle and the row grew to two lines.
 *
 * jsdom applies no CSS, so the Vitest specs only assert the class. This spec
 * measures the rendered text: a text node that wraps produces one client rect
 * per line, so exactly one rect proves the token stayed on a single line. The
 * check runs on all four reported tables (Buchungen, Monat, Belege,
 * Wareneingang) with the same long receipt number.
 */
const receiptNo = `KERSCHI-2026-05-${Date.now()}`;

/** Number of rendered line boxes of the element's text. */
async function textLineCount(locator: Locator): Promise<number> {
    return locator.evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        return range.getClientRects().length;
    });
}

async function expectSingleLine(locator: Locator): Promise<void> {
    await expect(locator).toBeVisible();
    await expect(locator).toContainText(receiptNo);
    expect(await textLineCount(locator)).toBe(1);
}

test.describe('EA Belegnummern brechen nicht im Token um (#173)', {lock: 'ea-month-2026-05'}, () => {
    // Die Buchungstabelle der Buchungen-Ansicht ist `hidden md:block`; unter
    // 768 px rendert das Panel nur die Karte. Die Messung braucht die Tabelle,
    // deshalb läuft die Spezifikation einmal im Desktop-Projekt.
    test.skip(({isMobile}) => isMobile, 'Die Buchungstabelle ist unterhalb von md ausgeblendet');

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function uploadDocument(page: Page): Promise<void> {
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {
                    name: `beleg-${Date.now()}.pdf`,
                    mimeType: 'application/pdf',
                    buffer: Buffer.from(`%PDF-1.4\n% nonce-${Date.now()}\n`),
                },
                year: '2026',
                month: '5',
                receipt_no: receiptNo,
            },
        });
        expect([200, 201]).toContain(response.status());
    }

    test('hält die Belegnummer in allen vier Tabellen auf einer Zeile', { tag: ['@feature:ea', '@regression'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');

        const main = page.getByRole('main');

        // Buchungen: eine Ausgabe mit einer langen Belegnummer im Mai.
        await page.getByRole('tab', { name: 'Buchungen' }).click();
        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('Monat').selectOption({ label: 'Mai' });
        await dialog.locator('select[name="kindType"]').selectOption({ label: 'Software' });
        await dialog.getByLabel('Betrag (€)').fill('100');
        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        await dialog.getByLabel('Beschreibung').fill('E2E Belegnummer Umbruch');
        await dialog.getByRole('button', { name: 'Buchung speichern' }).click();
        await expect(dialog).toHaveCount(0);

        // #264: the booking is in May while the cockpit opens on the current
        // month; the year scope makes the row part of the rendered list.
        await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();

        const expenseSection = main.getByRole('region', { name: 'Ausgaben' });
        await expectSingleLine(expenseSection.getByTestId('ea-entry-receipt').filter({ hasText: receiptNo }).first());

        // Monat: dieselbe Buchung als Monatszeile, Deep-Link auf Mai.
        await page.goto('/steuern?bereich=monat&jahr=2026&monat=5');
        await expect(main.getByRole('heading', { name: 'Monatsabschluss' })).toBeVisible({ timeout: 30_000 });
        await expectSingleLine(main.getByTestId('ea-month-line-receipt').filter({ hasText: receiptNo }).first());

        // Belege: der hochgeladene Beleg trägt dieselbe Nummer. Der Upload läuft
        // bewusst über die API statt über das Formular; das Cockpit hält die
        // Belegliste des Jahres aber schon im SWR-Cache (`useEaDocuments(year)`
        // für den Monatshinweis), sodass ein reiner Tab-Wechsel innerhalb des
        // Dedupe-Fensters die vor dem Upload geladene Liste zeigt. Ein frischer
        // Aufruf der Belege-Route liest sie nach dem Upload neu.
        await uploadDocument(page);
        await page.goto('/steuern?bereich=belege&jahr=2026&monat=5');
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible({ timeout: 30_000 });
        await expectSingleLine(main.getByTestId('ea-document-receipt').filter({ hasText: receiptNo }).first());

        // Wareneingang: eine Zeile mit derselben Nummer.
        await page.getByRole('tab', { name: 'Wareneingang' }).click();
        const warehouse = main.getByRole('heading', { name: 'Wareneingang', exact: true });
        await expect(warehouse).toBeVisible({ timeout: 30_000 });
        await main.getByLabel('Tag').fill('5');
        await main.getByLabel('Beschreibung').fill('E2E Belegnummer Umbruch');
        await main.getByLabel('Lieferant', {exact: true}).fill('E2E Lieferant');
        await main.getByLabel('Betrag (€)').fill('12,50');
        await main.getByLabel('Belegnummer').fill(receiptNo);
        await main.getByLabel('Ausgaben-Art').selectOption({ label: 'Software' });
        await main.getByRole('button', { name: 'Wareneingang speichern' }).click();
        await expectSingleLine(main.getByTestId('ea-warehouse-receipt').filter({ hasText: receiptNo }).first());
    });
});
