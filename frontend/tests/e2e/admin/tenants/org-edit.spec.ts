import { test, expect, type APIRequestContext } from '@playwright/test';
import { extractCookieHeader } from '../../helpers/E2ECookieJar';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { MailpitHelper } from '../../helpers/MailpitHelper';
import {browserAuthHeaders} from '../../helpers/BrowserAuthHeaders';

test.describe('E2: Org-Admin editiert Org Settings', () => {
    let helper: E2ESessionHelper;
    let adminToken: string;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        const loginRes = await request.post('/api/auth/login', {
            data: { email: 'admin@example.com', password: 'admin' },
            headers: { 'Accept': 'application/json' }
        });
        if (!loginRes.ok()) throw new Error(`Admin login failed: ${await loginRes.text()}`);
        adminToken = extractCookieHeader(loginRes);
        if (!adminToken) throw new Error('Admin login response did not contain an auth cookie');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function createOrgAdmin(request: APIRequestContext, token: string) {
        const headers = { 'Accept': 'application/json', 'Cookie': token, ...browserAuthHeaders(token)};
        const orgName = `E2E Org ${Math.random().toString(36).substring(2, 10)}`;
        const tenantRes = await request.post('/api/management/orgs', {
            data: { name: orgName, invoice_frequency: 'immediate' },
            headers
        });
        if (!tenantRes.ok()) throw new Error(`Org creation failed: ${await tenantRes.text()}`);
        const tenantData = await tenantRes.json();
        const orgId = tenantData.org?.id;
        if (!orgId) throw new Error('Org ID missing');
        helper.trackOrg(orgId);

        const uniqueId = Math.random().toString(36).substring(2, 10);
        const email = `e2e-org-admin-${uniqueId}@example.com`;
        const password = 'SecurePassword123!';

        const createRes = await request.post('/api/management/users', {
            data: { name: `E2E Org Admin ${uniqueId}`, email },
            headers
        });
        if (!createRes.ok()) throw new Error(`User creation failed: ${await createRes.text()}`);
        const createData = await createRes.json();
        const userId = createData.user?.id;
        if (!userId) throw new Error('User ID missing');
        helper.trackUser(userId);

        const rolesRes = await request.get('/api/management/roles', { headers });
        if (!rolesRes.ok()) throw new Error(`Role lookup failed. Status: ${rolesRes.status()} Body: ${await rolesRes.text()}`);
        const roles = await rolesRes.json() as Array<{ name: string; id: string }>;
        const orgAdminRole = roles.find((role) => role.name === 'org_admin');
        if (!orgAdminRole) throw new Error('org_admin role not found');

        // The membership sync gives a new member the organization's default
        // role, so the membership is assigned first and the roles are set
        // afterwards - the order the management UI uses (assign the member in
        // the organization, then edit the roles).
        const syncRes = await request.put(`/api/management/orgs/${orgId}/users`, {
            data: { user_ids: [userId] },
            headers
        });
        if (!syncRes.ok()) throw new Error(`Org membership assignment failed: ${await syncRes.text()}`);

        const updateUserRes = await request.put(`/api/management/users/${userId}`, {
            data: { role_ids: [orgAdminRole.id], gallery_ids: [], gallery_group_ids: [], can_edit_metadata: false, brand: 'rp' },
            headers
        });
        if (!updateUserRes.ok()) {
            throw new Error(`Failed to configure user ${email}. Status: ${updateUserRes.status()} Body: ${await updateUserRes.text()}`);
        }

        const mailpit = new MailpitHelper(request);
        const resetToken = await mailpit.extractPasswordResetToken(email);
        if (!resetToken) throw new Error(`Password reset token not found for ${email}`);

        const resetRes = await request.post('/api/auth/reset-password', {
            data: { email, token: resetToken, password },
            headers: { ...headers, 'Referer': 'http://localhost:4321/' },
        });
        if (!resetRes.ok()) throw new Error(`Password reset failed: ${await resetRes.text()}`);

        return { email, password, orgName, orgId, userId };
    }

    test('Org-Admin editiert Org Name und speichert', { tag: ['@feature:admin:Org', '@mobile'] }, async ({ page, request }) => {
        const { email, password, orgName } = await createOrgAdmin(request, adminToken);
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(email, password);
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
