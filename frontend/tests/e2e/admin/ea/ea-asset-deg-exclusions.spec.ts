import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * DEG-006/007/008: die Ausschlüsse werden an der Schreibgrenze geprüft; die
 * gespeicherten Merkmale und die Ausnahme erscheinen in der Anlagenliste.
 * Anlagegüter werden über die API angelegt — die SPA hat keinen Anlage-Dialog.
 */
test.describe('EAR · DEG-Ausschlüsse', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Ausschlüsse werden abgelehnt, zulässige Merkmale angezeigt', { tag: ['@feature:ea-degression'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        // Ohne Accept: application/json rendert Laravel abort(422) eine HTML-
        // Fehlerseite; die API-Antwort muss aber der JSON-Vertrag sein.
        const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};

        // Eindeutiger Name je Lauf: der E2E-Brand wird zwischen Läufen geteilt
        // und Anlagegüter mit gebuchten Jahren bleiben bestehen.
        const name = `DEG-Prüfling ${Date.now()}`;
        const payload = {
            name,
            invoice_no: `R-DEG-E2E-${Date.now()}`,
            supplier: 'Lieferant',
            purchase_date: '2026-01-15',
            cost_cents: 240000,
            useful_life_years: 3,
            business_share: 100,
            method: 'degressive',
            degressive_rate: 3000,
        };

        // DEG-006: gebrauchte Güter sind degressiv nicht zulässig.
        const rejected = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {...payload, name: 'Gebraucht-Gut', is_used: true},
        });
        expect(rejected.status()).toBe(422);
        expect((await rejected.json() as {message: string}).message).toContain('gebrauchte Wirtschaftsgüter');

        // DEG-007/008: Ausnahme und Elektroauto sind ausdrücklich zulässig.
        const created = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {
                ...payload,
                is_immaterial: true,
                immaterial_exception: 'digitalisation',
                special_depreciation: true,
                is_electric_vehicle: true,
            },
        });
        expect(created.status()).toBe(201);

        // AN-26: auch die Ausnahmen eco und health sind zulässig und
        // erscheinen mit ihrem Wortlaut an der Karte.
        const ecoName = `DEG-Eco-${Date.now()}`;
        const eco = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {...payload, name: ecoName, is_immaterial: true, immaterial_exception: 'eco'},
        });
        expect(eco.status(), await eco.text()).toBe(201);
        const healthName = `DEG-Health-${Date.now()}`;
        const health = await page.request.post('/api/management/ea/assets', {
            headers,
            data: {...payload, name: healthName, is_immaterial: true, immaterial_exception: 'health'},
        });
        expect(health.status(), await health.text()).toBe(201);

        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        // #387: cards only at every width.
        const row = main.locator('article:visible').filter({hasText: name}).first();
        await expect(row.getByText('Immateriell')).toBeVisible({ timeout: 20_000 });
        await expect(row.getByText(/Ausnahme: Digitalisierung/)).toBeVisible();
        await expect(row.getByText('Sonder-AfA')).toBeVisible();
        await expect(row.getByText('Elektroauto')).toBeVisible();

        const ecoRow = main.locator('article:visible').filter({hasText: ecoName}).first();
        await expect(ecoRow.getByText(/Ausnahme: Ökologisierung/)).toBeVisible({ timeout: 20_000 });
        const healthRow = main.locator('article:visible').filter({hasText: healthName}).first();
        await expect(healthRow.getByText(/Ausnahme: Gesundheit\/Life-Science/)).toBeVisible({ timeout: 20_000 });
    });
});
