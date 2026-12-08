import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';

/**
 * Issue #343: the identity-document switch is a deliberate staff decision.
 * Navigation happens through the UI; every editor locator is scoped to <main>.
 */
test.describe('Contract identity document switch', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Staff sets the switch in the contract form and it survives a reload', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email, admin.password);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const roleName = `Ausweis-${suffix}`;

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: [roleName],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Ausweisdokument ${suffix}</p>`,
                items: [{ type: 'item', description: `Shooting ${suffix}`, qty: 1, price: 10000, notes: '' }],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { contract } = await createRes.json() as { contract: { id: string } };
        helper.trackContract(contract.id);

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(admin.email, admin.password);
        await sidebar.navigateTo('Verträge');

        const main = page.locator('main');
        await main.getByRole('row').filter({ hasText: roleName }).click();
        const checkbox = main.getByTestId('identity-document-required');
        await expect(checkbox).toBeVisible();
        await expect(checkbox).not.toBeChecked();

        await checkbox.check();
        await main.getByRole('button', { name: 'Entwurf speichern' }).click();
        // The toast region is global, outside <main>.
        await expect(page.getByRole('alert').filter({ hasText: 'Vertrag wurde aktualisiert' })).toBeVisible();

        await page.reload();
        await main.getByRole('row').filter({ hasText: roleName }).click();
        await expect(main.getByTestId('identity-document-required')).toBeChecked();
    });
});
