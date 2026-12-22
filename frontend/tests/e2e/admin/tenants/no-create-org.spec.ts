import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { createOrgAdminFixture } from '../../helpers/AccessScopeFixture';

test.describe('E6: Kein Organisation anlegen Button für Org-Admin', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Org-Admin sieht keinen Organisation anlegen Button', { tag: ['@feature:admin:Org', '@mobile'] }, async ({ page, request }) => {
        const { email } = await createOrgAdminFixture(request, helper);
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(email);
        await sidebar.navigateTo('Organisationen');

        await expect(page.locator('main')).toBeVisible({ timeout: 10000 });
        // OR-19: prove the org list itself loaded before asserting absence —
        // a visible <main> alone would also pass on a still-loading page.
        await expect(page.getByRole('main').getByRole('heading', { level: 1, name: 'Organisationen' })).toBeVisible({ timeout: 10000 });

        const createBtn = page.locator('main').getByRole('button', { name: '+ Neue Organisation' });
        await expect(createBtn).toHaveCount(0);

        const createBtnAlt = page.locator('main').getByRole('button', { name: /Neue Organisation/i });
        await expect(createBtnAlt).toHaveCount(0);
    });
});
