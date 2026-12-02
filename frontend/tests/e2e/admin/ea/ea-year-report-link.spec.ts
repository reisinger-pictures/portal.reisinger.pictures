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
test.describe('EAR Auswertungen — Link zur Jahresübersicht (#270)', () => {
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

            const link = main.getByRole('link', {name: 'Jahresübersicht als PDF'});
            await expect(link).toBeVisible();
            const href = await link.getAttribute('href') ?? '';
            expect(href).toBe(`/api/management/ea/pdf/annual?year=${year}`);
            expect(link).toHaveClass('btn btn-outline btn-sm');

            const headers = {
                ...await browserAuthHeadersFromPage(page),
                'Accept': 'application/pdf',
            };
            const response = await page.request.get(href, {headers});
            expect(response.status()).toBe(200);
            expect(response.headers()['content-type'] ?? '').toContain('application/pdf');
        });
});
