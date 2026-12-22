import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { createSelectionGalleryInvite } from '../helpers/SelectionGalleryInviteFixture';

test.describe('Gallery Invite Link Workflow', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('photographer');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('End-to-End Anonymous Magic Link Workflow', { tag: ['@smoke', '@feature:auth'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        
        const uniqueId = () => Math.random().toString(36).substring(2, 10);
        const galleryName = `Invite Test ${uniqueId()}`;

        // 1. Photographer creates gallery and link
        const inviteLinkAnon = await createSelectionGalleryInvite(page, helper, testUser, {
            galleryName,
            openGallery: async () => {
                const galLink = page.locator('main').locator('a').filter({ hasText: galleryName }).first();
                await expect(galLink).toBeVisible({ timeout: 15000 });
                await galLink.click();
            },
        });
        await auth.logout();

        // 2. Anonymous Guest redeems link
        await page.goto(inviteLinkAnon);
        await expect(page.locator('h2:has-text("Willkommen zur Fotoauswahl")')).toBeVisible();

        const guestEmail = `gast-${uniqueId()}@example.com`;
        await page.getByPlaceholder('z.B. Maria Muster').fill('Gast Bewerter');
        await page.getByPlaceholder('maria@beispiel.de').fill(guestEmail);
        await page.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();
        await page.getByRole('button', { name: 'Galerie öffnen' }).click();

        await expect(page.locator(`h1:has-text("${galleryName}")`)).toBeVisible();
        const image = page.locator('a.pswp-item img').first();
        await expect(image).toBeVisible();
        
        // 3. Logged-in User redeems link directly
        await auth.logout();
        await auth.login(testUser.email);
        await page.goto(inviteLinkAnon);
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Willkommen zur Fotoauswahl'})).toBeVisible();
        const privacyConsent = main.getByRole('checkbox', {name: /datenschutzerklärung/i});
        await expect(privacyConsent).not.toBeChecked();
        await privacyConsent.check();
        await main.getByRole('button', {name: 'Einladung annehmen & Galerie öffnen'}).click();
        await expect(page).toHaveURL(/.*\/galleries\/.*/);
        await expect(page.getByRole('main').getByRole('heading', {name: galleryName})).toBeVisible();
    });

    test('End-to-End Anonymous Magic Link with Password Protection', { tag: ['@feature:auth'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        
        const uniqueId = () => Math.random().toString(36).substring(2, 10);
        const galleryName = `Password Test ${uniqueId()}`;
        const password = `test-pwd-${uniqueId()}`;

        // 1. Photographer creates gallery WITH password
        const inviteLink = await createSelectionGalleryInvite(page, helper, testUser, {
            galleryName,
            galleryPassword: password,
            inviteName: 'Secure Guest',
            openGallery: async () => {
                const galLink = page.locator('main').locator('a').filter({ hasText: galleryName }).first();
                await expect(galLink).toBeVisible({ timeout: 15000 });
                await galLink.click();
            },
        });
        await auth.logout();

        // 2. Anonymous Guest redeems link
        await page.goto(inviteLink);
        await expect(page.locator('h2:has-text("Willkommen zur Fotoauswahl")')).toBeVisible();

        const pwdInput = page.locator('main').locator('input[type="password"]');
        await expect(pwdInput).toBeVisible();
        await expect(page.locator('text=bitte gib das Galerie-Passwort ein')).toBeVisible();

        // Enter wrong password
        await pwdInput.fill('WrongPassword!');
        await page.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();
        await page.getByRole('button', { name: 'Weiter als Secure Guest' }).click();
        await expect(page.locator('.alert-error')).toContainText('Das Galerie-Passwort ist nicht korrekt.');

        // Enter correct password
        await pwdInput.fill(password);
        await page.getByRole('button', { name: 'Weiter als Secure Guest' }).click();

        await expect(page.locator(`h1:has-text("${galleryName}")`)).toBeVisible();
    });
});
