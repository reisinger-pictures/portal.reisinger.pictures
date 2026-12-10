import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #270 — Die Auswertungen verlinken die Jahresübersicht als authentifizierten
 * PDF-Endpunkt. Das ist kein Berichtigungsdokument (dafür steht der Belege-Tab)
 * und kein JVM-/ELSTER-Client. Der Test prüft den Link und dessen Antwort:
 * 200 mit `application/pdf`, gelesen über `page.request.get` mit den
 * Browser-Headern — dasselbe Muster wie in `ea-document-preview.spec.ts`.
 *
 * SPA-Navigation ohne `page.goto`, alle Locators auf <main> gescoped (D-10).
 */
test.describe('EAR Auswertungen — Link zur Jahresübersicht (#270)', {lock: ['ea-month-2026-12', 'ea-number-series-2026']}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openAnalytics(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Auswertungen', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Auswertungen', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    test('Jahresübersicht als PDF verweist auf den authentifizierten Jahres-Endpunkt',
        {tag: ['@regression', '@feature:ea-year-pdf']}, async ({page}) => {
            const main = await openAnalytics(page);
            const year = await page.getByRole('combobox', {name: 'Jahr', exact: true}).inputValue();

            // #384: die Jahresübersicht ist keine Download-URL mehr, sondern ein
            // Knopf, der zuerst die Abschlussvorbereitung aufruft und dann die
            // authentifizierte PDF lädt.
            const button = main.getByRole('button', {name: 'Jahresübersicht als PDF'});
            await expect(button).toBeVisible();
            await expect(button).toHaveClass('btn btn-outline btn-sm');

            const preparation = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/closing-preparation'));
            const download = page.waitForEvent('download');
            await button.click();
            expect((await preparation).ok()).toBe(true);
            expect((await download).suggestedFilename()).toMatch(/\.pdf$/);

            const headers = {
                ...await browserAuthHeadersFromPage(page),
                'Accept': 'application/pdf',
            };
            const response = await page.request.get(
                `/api/management/ea/pdf/annual?year=${year}`, {headers});
            expect(response.status()).toBe(200);
            expect(response.headers()['content-type'] ?? '').toContain('application/pdf');
        });
});
