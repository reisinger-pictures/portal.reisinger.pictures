import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { ModalHelper } from '../helpers/ModalHelper';
import { UploadHelper } from '../helpers/UploadHelper';
import { FormHelper } from '../helpers/FormHelper';
import { GalleryHelper } from '../helpers/GalleryHelper';
import { PRICING_STRATEGY_SETTINGS_LOCK, withGlobalSettingsLock } from '../helpers/GlobalSettingsLock';

test.describe('E-Commerce & Checkout Workflow', () => {
    let helper: E2ESessionHelper;
    let adminUser: { email: string; password: string; id: string };
    let photogUser: { email: string; password: string; id: string };
    let powerUser: { email: string; password: string; id: string };
    let flatrateUser: { email: string; password: string; id: string };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        adminUser = await helper.createIsolatedUser('admin');
        photogUser = await helper.createIsolatedUser('photographer');
        powerUser = await helper.createIsolatedUser('power_user');
        flatrateUser = await helper.createIsolatedUser('client'); 
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Flow P, Q, AG, AJ: Flatrate Bypass, Upselling Cart, Checkout', { tag: ['@smoke', '@feature:client:checkout'] }, async ({ page }) => {
        // Kein eigenes `test.setTimeout`: dieser Test erbt bewusst den kalibrierten
        // Per-Test-Budget aus `playwright.config.ts` (120s). Das frühere, hier
        // hart kodierte `test.setTimeout(60000)` stammt aus der Zeit, als 30s der
        // Playwright-Default war, und war zum Zeitpunkt der Kalibrierung nicht
        // mitgemessen worden — es ist die einzige Stelle im E2E-Set, die den
        // dokumentierten Standard nach unten überschreibt.
        //
        // Gemessene Kosten dieser Journey (pro Phase, Playwright-Lauf, Desktop
        // Chrome): beforeEach mit 4× `createIsolatedUser` 8.3–17.7s, Login +
        // Galerie + Upload 3.8s, Flatrate-Durchlauf 4.6s, Warenkorb + Checkout
        // 3.5s, ZIP-Download 0.45s, danach Admin- und Power-User-Prüfung. Bei
        // Last 5–10 s gesamt 28.8–37.2s, also 48–62% von 60s — zu wenig Reserve,
        // um das Budget als Synchronisationspunkt zu benutzen. Bei Last 157
        // (fremder Last-Brenner auf der Box) lief es in 3 von 4 Läufen in den
        // Abbruch bei 60s.
        //
        // Der Abbruch war als `API Error 401 {"message":"Unauthenticated."}`
        // maskiert: Playwright verwirft den Browser-Kontext, während der
        // Galerien-POST noch unterwegs ist, und der Request kommt ohne Session
        // an. Das war kein Auth-Defekt — dieselbe Journey läuft mit dem
        // konfigurierten Budget durch.
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const modal = new ModalHelper(page);
        const form = new FormHelper(page, modal);
        
        const galleryName = `Shop Test ${Math.random().toString(36).substring(2, 10)}`;

        // 1. Fotograf erstellt die Galerie und lädt Bild hoch
        await auth.login(photogUser.email, photogUser.password);
        const galleryHelper = new GalleryHelper(page, helper);
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);

        const upload = new UploadHelper(page);
        await upload.uploadSampleImage();
        await auth.logout();

        // 2. Admin teilt Flatrates und Rechte zu
        await auth.login(adminUser.email, adminUser.password);
        
        // Flatrate vergeben
        await sidebar.navigateTo('Benutzer & Rechte');
        await page.fill('input[placeholder="Nutzer suchen (Name oder E-Mail)..."]', flatrateUser.email);
        await page.locator('tr').filter({ hasText: flatrateUser.email }).locator('button', { hasText: 'Bearbeiten' }).click();
        await modal.activeModal.locator('.form-control').filter({ hasText: 'Inkludiertes Flatrate-Level' }).locator('select').selectOption({ label: 'Print bis 4000px (2.00x)' });
        await modal.activeModal.locator('.label').filter({ hasText: galleryName }).locator('input[type="checkbox"]').check();
        await modal.submitModal('Speichern');

        // Power-User Rechte an Galerie vergeben
        await page.fill('input[placeholder="Nutzer suchen (Name oder E-Mail)..."]', powerUser.email);
        await page.locator('tr').filter({ hasText: powerUser.email }).locator('button', { hasText: 'Bearbeiten' }).click();
        await modal.activeModal.locator('.label').filter({ hasText: galleryName }).locator('input[type="checkbox"]').check();
        await modal.submitModal('Speichern');
        await auth.logout();

        // 3. Flow P: Flatrate User Bypass (Sofort Download)
        // The gallery carries no own `licensing_mode`, so the brand default decides
        // how it is priced (scope licence vs. volume tier). The brand-settings spec
        // writes that mode, so this spec takes the same lock and cannot observe a
        // foreign one.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            await auth.login(flatrateUser.email, flatrateUser.password);
            await page.locator('main').getByText(galleryName).first().click();
        
            // Requirement: Bild-Sichtbarkeit vor Interaktion prüfen
            await expect(page.locator('a.pswp-item img').first()).toBeVisible({ timeout: 15000 });
            await page.getByRole('button', { name: 'Bild öffnen' }).first().click();
        
            // Da er "Print" als Flatrate hat, muss der "Jetzt herunterladen" Button für "Print" sichtbar sein, ohne Cart-Prozess!
            await expect(page.locator('label').filter({ hasText: 'Tageszeitungen / Zeitschriften' })).toContainText('Inklusive');
            await expect(page.getByRole('link', { name: 'Download' })).toBeVisible();
            await auth.logout();

            // 4. Flow Q, AG, AJ: Power User Cart, Upselling und Checkout
            await auth.login(powerUser.email, powerUser.password);
            await page.locator('main').getByText(galleryName).first().click();
        
            // Requirement: Bild-Sichtbarkeit vor Interaktion prüfen
            await expect(page.locator('a.pswp-item img').first()).toBeVisible({ timeout: 15000 });
            await page.getByRole('button', { name: 'Bild öffnen' }).first().click();
        
            // Web-Auflösung in den Warenkorb legen
            await page.locator('label').filter({ hasText: 'Web & Social Media' }).click();
            await page.getByRole('button', { name: 'In den Warenkorb' }).click();
            await expect(page.locator('.toast')).toContainText('In den Warenkorb gelegt');

            // Zum Warenkorb gehen
            await sidebar.navigateTo('Warenkorb');
            await expect(page).toHaveURL(/.*\/cart/);

            // Lizenzen im Warenkorb sind Read-Only (V010 RSV), daher entfaellt das Upselling hier.
        
            // Flow Q: Checkout Formular
            await form.fillCheckoutForm({
                name: 'E2E Shop Tester',
                street: 'Teststraße 1',
                zip: '1234',
                city: 'Teststadt',
                acceptAgb: true,
                waiveWithdrawal: true
            });
        
            await page.locator('input[name="payment_method"][value="invoice"]').click();
            await page.getByRole('button', { name: 'Zahlungspflichtig bestellen' }).click();
            await expect(page.locator('.toast')).toContainText('Bestellung erfolgreich!');
        });
        await expect(page).toHaveURL(/.*\/orders/);
        
        // Flow AH: Order ZIP Download
        const ordersMain = page.getByRole('main');
        const [orderZipDownload] = await Promise.all([
            page.waitForEvent('download'),
            ordersMain.getByRole('link', { name: /Bilder ZIP/ }).first().click()
        ]);
        expect(orderZipDownload.suggestedFilename().toLowerCase()).toMatch(/\.zip$/);

        // Flow AJ: Admin prüft Order im Dashboard
        await auth.logout();
        await auth.login(adminUser.email, adminUser.password);
        await page.waitForLoadState('networkidle');
        await expect(page.locator('main').first()).toBeVisible({ timeout: 15000 });
        await sidebar.navigateTo('Shop-Bestellungen');
        await expect(page).toHaveURL(/\/admin-orders/, { timeout: 15000 });
        await expect(page.locator('h1:has-text("Bestellungen & Anfragen")')).toBeVisible();
        await expect(page.locator('td', { hasText: powerUser.email }).first()).toBeVisible();

        // Flow: Client prüft die Übersichtsseite und Bankdaten
        await auth.logout();
        await auth.login(powerUser.email, powerUser.password);
        await sidebar.navigateTo('Einkäufe & Anfragen');
        await expect(page.locator('h1:has-text("Meine Einkäufe & Lizenzen")')).toBeVisible();
        await expect(page.locator('.bg-warning\\/10').filter({ hasText: 'Zahlung ausständig (Kauf auf Rechnung)' })).toBeVisible();
    });

    test('Flow AP: Custom Quotes UI triggers UI notification', { tag: ['@feature:client:checkout'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const modal = new ModalHelper(page);
        
        await auth.login(photogUser.email, photogUser.password);
        await sidebar.openNewGalleryModal();
        const form = new FormHelper(page, modal);
        
        const galleryName = `Quote Test ${Math.random().toString(36).substring(2, 10)}`;
        await form.fillGalleryModal({ name: galleryName, type: 'Delivery (Downloads)' });
        const resData = await modal.submitModal('Speichern');
        if (resData?.gallery?.id) helper.trackGallery(resData.gallery.id);

        // Seite neu laden, damit die Galerie im Hauptbereich erscheint
        await page.reload();
        await page.waitForLoadState('networkidle');

        // Galerie erscheint im Hauptbereich und ist klickbar
        const galLink = page.locator('main').locator('a').filter({ hasText: galleryName }).first();
        const galAny = page.locator('main').getByText(galleryName).first();
        await expect(async () => {
            if (await galLink.isVisible().catch(() => false)) {
                await galLink.scrollIntoViewIfNeeded();
                await galLink.evaluate(el => (el as HTMLElement).click());
            } else {
                await expect(galAny).toBeVisible({ timeout: 2000 });
                await galAny.scrollIntoViewIfNeeded();
                await galAny.evaluate(el => (el as HTMLElement).click());
            }
        }).toPass({ timeout: 15000 });

        await expect(page.locator('h1:has-text("' + galleryName + '")')).toBeVisible({ timeout: 10000 });

        // KK-17: actually exercise the custom-quote UI (the previous version
        // ended at the gallery heading and stayed green with a dead quote
        // UI). The photographer can buy on his own delivery gallery, so the
        // „Sonderanfrage (Angebot)" block is reachable on the photo detail.
        await new UploadHelper(page).uploadSampleImage();

        const main = page.getByRole('main');
        await main.getByRole('button', { name: /Details & Metadaten/ }).first().click();
        await expect(page).toHaveURL(/\/photos\//, { timeout: 15000 });

        const quoteNote = `Exklusivrecht E2E ${Math.random().toString(36).substring(2, 8)}`;
        const noteField = page.getByRole('main').getByPlaceholder(/Exklusivrecht erforderlich/);
        await expect(noteField).toBeVisible({ timeout: 15000 });
        await noteField.fill(quoteNote);
        await page.getByRole('main').getByRole('button', { name: 'Als Angebot anfragen' }).click();

        await expect(page.locator('.toast').filter({ hasText: 'Angebot zum Warenkorb hinzugefügt' })).toBeVisible({ timeout: 15000 });

        // The quote item (with its note) is in the cart as an unbinding request.
        await page.goto('/cart');
        const cartMain = page.getByRole('main');
        await expect(cartMain.getByText(quoteNote)).toBeVisible({ timeout: 15000 });
        await expect(cartMain.getByRole('button', { name: 'Unverbindlich anfragen' })).toBeVisible();
    });

});
