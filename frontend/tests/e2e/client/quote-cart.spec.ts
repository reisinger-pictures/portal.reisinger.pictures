import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { FormHelper } from '../helpers/FormHelper';
import { ModalHelper } from '../helpers/ModalHelper';
import { GalleryHelper } from '../helpers/GalleryHelper';
import { PRICING_STRATEGY_SETTINGS_LOCK, withGlobalSettingsLock } from '../helpers/GlobalSettingsLock';
import { UploadHelper } from '../helpers/UploadHelper';
import { MailpitHelper } from '../helpers/MailpitHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { Role } from '../../../src/logic/useUsers';
import {browserAuthHeaders} from '../helpers/BrowserAuthHeaders';

test.describe('Custom Quotes Full Workflow', () => {
    let helper: E2ESessionHelper;
    let clientUser: { email: string; password: string; id: string };
    let photogUser: { email: string; password: string; id: string };
    let adminUser: { email: string; password: string; id: string };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        clientUser = await helper.createIsolatedUser('power_user');
        photogUser = await helper.createIsolatedUser('photographer');
        adminUser = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Client requests quote, Admin answers via Mail, Client accepts', { tag: ['@feature:client:quote'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        const modal = new ModalHelper(page);
        const form = new FormHelper(page, modal);
        const galleryHelper = new GalleryHelper(page, helper);
        const upload = new UploadHelper(page);
        const mailpit = new MailpitHelper(request);
        const sidebar = new SidebarHelper(page);

        // --- 1. SETUP: Fotograf erstellt Galerie & Bild ---
        await auth.login(photogUser.email, photogUser.password);
        const galleryName = `Quote Test ${Math.random().toString(36).substring(2, 10)}`;
        await galleryHelper.createAndOpenDeliveryGallery(galleryName);
        await upload.uploadSampleImage();

        const validAdminToken = helper.getAdminToken();
        const rolesRes = await page.request.get('/api/management/roles', { headers: { 'Cookie': validAdminToken, ...browserAuthHeaders(validAdminToken)} });
        expect(rolesRes.ok()).toBeTruthy();
        const rolesData = await rolesRes.json();
        const roles = Array.isArray(rolesData) ? rolesData : (rolesData.data || []);
        const powerUserRoleId = roles.find((r: Role) => r.name === 'power_user')?.id;
        expect(powerUserRoleId).toBeTruthy();

        const galleryUrl = page.url();
        const gallerySlug = galleryUrl.split('/').pop();
        const galRes = await page.request.get(`/api/galleries/${gallerySlug}`, { headers: { 'Cookie': validAdminToken, ...browserAuthHeaders(validAdminToken)} });
        expect(galRes.ok()).toBeTruthy();
        const galData = await galRes.json();
        const galId = galData.gallery?.id;
        expect(galId).toBeTruthy();

        // Wir weisen dem Client die Galerie zu
        const assignRes = await page.request.put(`/api/management/users/${clientUser.id}`, {
            data: { role_ids: [powerUserRoleId], gallery_ids: [galId], gallery_group_ids: [], can_edit_metadata: false, brand: 'rp' },
            headers: { 'Cookie': validAdminToken, ...browserAuthHeaders(validAdminToken), 'Accept': 'application/json', 'Content-Type': 'application/json' }
        });
        expect(assignRes.ok()).toBeTruthy();
        await auth.logout();

        // --- 2. CLIENT: Fragt Angebot an ---
        // The gallery carries no own `licensing_mode`, so the brand default decides
        // how it is priced (scope licence vs. volume tier). The brand-settings spec
        // writes that mode, so this spec takes the same lock and cannot observe a
        // foreign one.
        await withGlobalSettingsLock(PRICING_STRATEGY_SETTINGS_LOCK, async () => {
            await auth.login(clientUser.email, clientUser.password);
            await page.locator('main').getByText(galleryName).first().click();
            await page.getByRole('button', { name: 'Bild öffnen' }).first().click();
        
            await page.fill('textarea[placeholder*="Z.B. Exklusivrecht erforderlich"]', 'Exklusiv für Kampagne.');
            await page.getByRole('button', { name: 'Als Angebot anfragen' }).click();
            await expect(page.locator('.toast')).toContainText('Angebot zum Warenkorb hinzugefügt');

            await sidebar.navigateTo('Warenkorb');
            // KK-04: a quote cart must say plainly that the whole order becomes
            // an unverbindliche Angebotsanfrage with no payment — no '--- €'.
            const main = page.getByRole('main');
            await expect(main.getByTestId('cart-quote-notice')).toContainText('unverbindliche Angebotsanfrage');
            await expect(main.getByTestId('cart-quote-notice')).toContainText('keine Zahlung abgebucht');
            await expect(main.getByTestId('cart-total')).toHaveText('Keine Zahlung fällig');
            await expect(main.getByText('--- €')).toHaveCount(0);
        
            await form.fillCheckoutForm({
                name: 'Client Quote Tester',
                street: 'Client Street 1',
                zip: '1010',
                city: 'Wien',
                acceptAgb: true
            });
            await page.fill('textarea[name="quote_message"]', 'Das ist die globale Nachricht.');

            await page.getByRole('button', { name: 'Unverbindlich anfragen' }).click();
            await expect(page.locator('.toast')).toContainText('Angebot erfolgreich angefragt!');
        });
        await auth.logout();

        // --- 3. ADMIN: Kalkuliert & sendet Mail ---
        await auth.login(adminUser.email, adminUser.password);
        
        await sidebar.navigateTo('Shop-Bestellungen');
        await expect(page).toHaveURL(/\/admin-orders/, { timeout: 15000 });
        
        const firstRow = page.locator('tbody tr').filter({ hasText: clientUser.email }).first();
        await expect(firstRow.getByRole('button', { name: 'Kalkulieren & Antworten' })).toBeVisible({ timeout: 10000 });
        
        await firstRow.getByRole('button', { name: 'Kalkulieren & Antworten' }).click();
        
        const quoteModal = page.locator('.modal-open');
        await expect(quoteModal).toBeVisible();
        await expect(quoteModal).toContainText('Das ist die globale Nachricht.');
        await expect(quoteModal).toContainText('Exklusiv für Kampagne.');
        
        // The price field is a German decimal input (comma allowed), not a
        // native number input; the test id is the stable handle.
        await quoteModal.getByTestId('quote-custom-price').fill('1500');
        await quoteModal.locator('textarea').fill('Hallo, hier ist mein Angebot: 1500 Euro.');
        await quoteModal.getByRole('button', { name: 'Kalkulieren & E-Mail senden' }).click();
        
        await expect(page.locator('.toast')).toContainText('Angebot per E-Mail gesendet!');
        await auth.logout();

        // --- 4. CLIENT: Öffnet Link aus Mail ---
        const token = await mailpit.extractLinkForEmail(clientUser.email, /quote_token=([^"]+)/);
        expect(token).toBeTruthy();

        await auth.login(clientUser.email, clientUser.password);
        await sidebar.navigateTo('Warenkorb');
        await page.evaluate((t) => {
            const url = new URL(window.location.href);
            url.searchParams.set('quote_token', t);
            window.history.pushState({}, '', url.toString());
            window.dispatchEvent(new PopStateEvent('popstate'));
        }, token!);

        await expect(async () => {
            await expect(page.locator('.toast')).toContainText('Angebot aus Link wiederhergestellt.', { timeout: 1000 });
            await expect(page.getByRole('main').getByTestId('cart-total')).toHaveText('1.500,00 €', { timeout: 1000 });
            await expect(page.getByRole('button', { name: 'Zahlungspflichtig bestellen' })).toBeVisible({ timeout: 1000 });
        }).toPass({ timeout: 15000 });
    });
});
