import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import {browserAuthHeaders} from '../../helpers/BrowserAuthHeaders';

test.describe('Product Batch Edit Workflow', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };
    let uniqueId = '';

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('super_admin');
        uniqueId = Math.random().toString(36).substring(2, 10);
        
        // Seed two products
        const p1 = await request.post('/api/management/products', {
            data: { type: 'item', name: `Batch Item 1 ${uniqueId}`, description: 'Desc 1', price: 100 },
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' }
        });
        const d1 = await p1.json();
        helper.trackProduct(d1.product.id);

        const p2 = await request.post('/api/management/products', {
            data: { type: 'item', name: `Batch Item 2 ${uniqueId}`, description: 'Desc 2', price: 200 },
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' }
        });
        const d2 = await p2.json();
        helper.trackProduct(d2.product.id);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('product amount labels explain gross values and discount percentages', { tag: ['@regression', '@feature:admin:products'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Produkte & Leistungen');

        const main = page.getByRole('main');
        await main.getByRole('button', { name: '+ Neuer Eintrag' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neuen Eintrag anlegen' });
        await expect(dialog.getByLabel('Standard-Wert (brutto)')).toBeVisible();
        await expect(dialog.getByText('Betrag in € (brutto)')).toBeVisible();

        await dialog.getByLabel('Typ').selectOption('discount_percent');
        await expect(dialog.getByLabel('Rabatt in Prozent')).toBeVisible();
        await expect(dialog.getByText('Prozentualer Rabatt in % (max. 100)')).toBeVisible();
        await dialog.getByRole('button', { name: 'Abbrechen' }).click();
    });

    test('Super Admin can search and batch edit products', { tag: ['@feature:admin:products'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        
        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Produkte & Leistungen');
        
        // Lokale Suche eingeben (gefiltert auf sichtbares Element wg. Responsive-Design).
        // Nur die eigene uniqueId suchen: `fullyParallel` lässt beide Tests
        // dieser Datei gleichzeitig gegen dieselbe DB laufen — ein Suche nach
        // 'Batch Item' mischte die Items des Parallel-Tests in die
        // nth(0)/nth(1)-Positionen und der Parallel-Test schrieb 250 € auf
        // das fremde Item 1 (CI 48598904888: erwartet 100, erhalten 25000).
        const searchInput = page.locator('input[placeholder="In Leistungen & Produkte suchen..."]:visible').first();
        await searchInput.fill(uniqueId);

        // Batch Edit Modus für "Leistungen & Produkte" starten
        const batchEditBtn = page.locator('button:has-text("Massenbearbeitung"):visible').first();
        await batchEditBtn.click();
        
        // Beide Outputs modifizieren (nur die sichtbaren Input-Felder)
        const firstDescription = page.getByRole('textbox', { name: `Beschreibung für Batch Item 1 ${uniqueId}` });
        const firstPrice = page.getByRole('textbox', { name: `Wert für Batch Item 1 ${uniqueId}` });
        const secondDescription = page.getByRole('textbox', { name: `Beschreibung für Batch Item 2 ${uniqueId}` });
        const secondPrice = page.getByRole('textbox', { name: `Wert für Batch Item 2 ${uniqueId}` });

        await firstDescription.fill('Updated Desc 1');
        await firstPrice.fill('150');

        await secondDescription.fill('Updated Desc 2');
        await secondPrice.fill('250');
        
        // Unten in der Tabelle Speichern klicken
        await page.locator('button:has-text("Speichern"):visible').last().click();
        
        // Erfolgs-Toast validieren
        await expect(page.locator('.toast')).toContainText('Einträge erfolgreich aktualisiert');
        
        // Sicherstellen, dass Batch-Modus sich geschlossen hat und die neuen Werte da sind
        await expect(page.getByText('Updated Desc 1').and(page.locator(':visible')).first()).toBeVisible();
        await expect(page.getByText('150,00 €').and(page.locator(':visible')).first()).toBeVisible();
    });

    // PR-03 regression: an emptied price input must not silently save as 0.
    // The batch stays open with a German per-row error and the stored price
    // is unchanged afterwards.
    test('leerer Preis im Batch-Edit wird nicht als 0 gespeichert', { tag: ['@feature:admin:products'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email, testUser.password);
        await sidebar.navigateTo('Produkte & Leistungen');

        // Wie oben: nur die eigenen Items sichtbar machen, sonst leert
        // nth(0) ein Item des parallel laufenden Schwester-Tests.
        const searchInput = page.locator('input[placeholder="In Leistungen & Produkte suchen..."]:visible').first();
        await searchInput.fill(uniqueId);

        await page.locator('button:has-text("Massenbearbeitung"):visible').first().click();

        const priceInput = page.getByRole('textbox', { name: `Wert für Batch Item 1 ${uniqueId}` });
        await priceInput.fill('');
        await page.locator('button:has-text("Speichern"):visible').last().click();

        await expect(page.getByText(/gültigen Wert ein/).and(page.locator(':visible')).first()).toBeVisible();
        // Batch mode is still open: the price fields are still there.
        await expect(priceInput).toBeVisible();

        // The stored price of the first item (seeded as 100 cents) is untouched.
        const listResponse = await request.get('/api/management/products', {
            headers: { 'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()), 'Accept': 'application/json' }
        });
        const products = await listResponse.json() as Array<{ name?: string; price?: number }>;
        const firstItem = products.find(product => product.name === `Batch Item 1 ${uniqueId}`);
        expect(firstItem?.price).toBe(100);
    });
});
