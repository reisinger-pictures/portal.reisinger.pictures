import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { createOrgAdminFixture } from '../../helpers/AccessScopeFixture';

test.describe('E5: Kein B2B-Label sichtbar für Org-Admin', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Org-Admin sieht kein B2B-Label auf Dashboard, Organisationen und Benutzerseite', { tag: ['@feature:admin:Org', '@mobile'] }, async ({ page, request }) => {
        const { email } = await createOrgAdminFixture(request, helper);
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(email);

        const pages = [
            async () => { /* Dashboard — already on it after login */ },
            async () => { await sidebar.navigateTo('Organisationen'); },
            async () => { await sidebar.navigateTo('Mein Team'); },
        ];

        for (const navigate of pages) {
            await navigate();
            await expect(page.locator('main')).toBeVisible({ timeout: 10000 });

            const bodyText = await page.locator('body').innerText();
            expect(bodyText).not.toContain('B2B');
        }
    });
});
