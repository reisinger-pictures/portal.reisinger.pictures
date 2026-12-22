import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { createOrgAdminFixture } from '../../helpers/AccessScopeFixture';

test.describe('E2: Org-Admin editiert Org Settings', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Org-Admin editiert Org Name und speichert', { tag: ['@feature:admin:Org', '@mobile'] }, async ({ page, request }) => {
        const { email, orgName } = await createOrgAdminFixture(request, helper);
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(email);
        await sidebar.navigateTo('Organisationen');

        const orgCard = page.locator('main .card').filter({ hasText: orgName }).first();
        await expect(orgCard).toBeVisible({ timeout: 10000 });
        await orgCard.click();

        await expect(page.getByRole('main').getByRole('heading', { level: 1, name: orgName })).toBeVisible({ timeout: 10000 });

        const newName = `Updated ${Math.random().toString(36).substring(2, 10)}`;
        const nameInput = page.getByRole('main').locator('input[value="' + orgName + '"]');
        await expect(nameInput).toBeVisible();
        await nameInput.fill(newName);

        await page.getByRole('main').getByRole('button', { name: 'Speichern', exact: true }).click();

        await expect(page.locator('.toast')).toContainText('Organisation aktualisiert.', { timeout: 10000 });

        await expect(page.getByRole('main').getByRole('heading', { level: 1, name: newName })).toBeVisible();
    });
});
