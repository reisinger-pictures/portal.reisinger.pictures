import { test, expect, type APIRequestContext } from '@playwright/test';
import { extractCookieHeader } from '../helpers/E2ECookieJar';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { MailpitHelper } from '../helpers/MailpitHelper';
import {browserAuthHeaders, browserAuthHeadersFromRequest} from '../helpers/BrowserAuthHeaders';
import { createDeliveryGallery, createOrgFixture, readOrgMembers } from '../helpers/AccessScopeFixture';

test.describe('E4: Org-Admin lädt User ein → User registriert → hat Org', () => {
    let helper: E2ESessionHelper;
    let adminToken: string;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        const loginRes = await request.post('/api/test/login', {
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

        const orgUpdateRes = await request.put(`/api/management/orgs/${orgId}`, {
            data: { name: orgName, invoice_frequency: 'immediate', default_role_id: orgAdminRole.id },
            headers
        });
        if (!orgUpdateRes.ok()) throw new Error(`Failed to configure organization default role: ${await orgUpdateRes.text()}`);

        const updateUserRes = await request.put(`/api/management/users/${userId}`, {
            data: { role_ids: [orgAdminRole.id], gallery_ids: [], gallery_group_ids: [], can_edit_metadata: false, brand: 'rp' },
            headers
        });
        if (!updateUserRes.ok()) {
            throw new Error(`Failed to configure user ${email}. Status: ${updateUserRes.status()} Body: ${await updateUserRes.text()}`);
        }

        await request.put(`/api/management/orgs/${orgId}/users`, {
            data: { user_ids: [userId] },
            headers
        });

        const resetRes = await request.post('/api/test/login', {
            data: { email },
            headers: { ...headers, 'Referer': 'http://localhost:4321/' },
        });
        if (!resetRes.ok()) throw new Error(`Test login failed: ${await resetRes.text()}`);

        return { email, password, orgName, orgId, userId };
    }

    test('Org-Admin lädt User ein, der die konfigurierte Organisationsrolle erhält', { tag: ['@feature:auth:invite', '@feature:org-default-role', '@mobile'] }, async ({ page, request }) => {
        const { email, orgId, orgName } = await createOrgAdmin(request, adminToken);
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const mailpit = new MailpitHelper(request);
        const main = page.getByRole('main');

        await auth.login(email);
        await sidebar.navigateTo('Organisationen');

        const orgCard = main.getByRole('link').filter({ hasText: orgName });
        await expect(orgCard).toBeVisible({ timeout: 10000 });
        await orgCard.click();

        const inviteBtn = main.getByRole('button', { name: '+ Einladen' });
        await expect(inviteBtn).toBeVisible({ timeout: 10000 });
        await inviteBtn.click();

        const guestEmail = `e2e-invited-${Math.random().toString(36).substring(2, 10)}@example.com`;
        const inviteModal = main.getByRole('dialog', { name: 'Nutzer in Organisation einladen' });
        await inviteModal.locator('input[type="email"]').fill(guestEmail);
        await inviteModal.getByRole('button', { name: 'Einladung Senden' }).click();
        await expect(inviteModal).toHaveCount(0);

        await auth.logout();

        const inviteToken = await mailpit.extractOrgInviteToken(guestEmail);
        expect(inviteToken).toBeTruthy();

        await page.goto(`/org-invite/${inviteToken}`);
        await expect(main.getByRole('heading', { name: 'Einladung zu Organisation' })).toBeVisible({ timeout: 10000 });
        await main.getByRole('button', { name: 'Beitreten & Fortfahren' }).click();
        await expect(main.getByRole('heading', { name: 'Account erstellen' })).toBeVisible();

        await main.getByPlaceholder('z.B. Maria Muster').fill('Invited Employee');
        await main.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();

        const redeemResponsePromise = page.waitForResponse(
            (response) => response.url().includes('/api/org-invites/redeem') && response.request().method() === 'POST',
        );
        await main.getByRole('button', { name: 'Account aktivieren & Beitreten' }).click();
        const redeemResponse = await redeemResponsePromise;
        if (!redeemResponse.ok()) throw new Error(`Invite redeem failed: ${await redeemResponse.text()}`);

        // The invitee receives the configured org_admin role, which counts as
        // staff (`isStaff`), so `ProtectedDashboard` renders the management
        // dashboard — never the client dashboard. The redeem call and the
        // redirect to `/` are the registration-completion signals.
        //
        // Do not drive the mobile drawer here: the click used to race the route
        // transition, opening the drawer on the invite page while the link then
        // resolved in the freshly mounted dashboard whose drawer was still
        // closed (Playwright: "element is outside of the viewport"). The landing
        // assertion below instead proves the logged-in dashboard rendered the
        // org-admin management entry, which exists only for admins/org admins.
        await expect(page).toHaveURL(/\/$/);
        const dashboardSidebar = page.getByRole('complementary');
        await expect(dashboardSidebar.getByRole('link', { name: 'Mein Team' }))
            .toHaveAttribute('href', '/users', { timeout: 15000 });

        const invitedUserRes = await request.get('/api/management/users', {
            headers: { 'Accept': 'application/json', 'Cookie': adminToken, ...browserAuthHeaders(adminToken)}
        });
        if (!invitedUserRes.ok()) throw new Error(`User lookup failed. Status: ${invitedUserRes.status()} Body: ${await invitedUserRes.text()}`);
        type ManagedUser = { id: string; email: string; is_photographer: boolean; roles?: Array<{ name: string }> };
        const usersData = await invitedUserRes.json() as { data?: ManagedUser[] } | ManagedUser[];
        const usersList = Array.isArray(usersData) ? usersData : usersData.data ?? [];
        const invitedUser = usersList.find((user) => user.email === guestEmail);
        if (!invitedUser) throw new Error(`Invited user ${guestEmail} was not found after registration.`);
        helper.trackUser(invitedUser.id);

        expect(invitedUser.roles?.map((role) => role.name)).toContain('org_admin');
        expect(invitedUser.roles?.map((role) => role.name)).not.toContain('photographer');
        expect(invitedUser.is_photographer).toBe(false);

        const invitedLoginRes = await request.post('/api/test/login', {
            data: { email: guestEmail, password: 'SecurePass123!' },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) }
        });
        if (!invitedLoginRes.ok()) throw new Error(`Invited user login failed: ${await invitedLoginRes.text()}`);
        const invitedCookie = extractCookieHeader(invitedLoginRes);
        if (!invitedCookie) throw new Error('Invited user login response did not contain an auth cookie');

        const ftpProcessRes = await request.post('/api/management/ftp/process', {
            headers: { 'Accept': 'application/json', 'Cookie': invitedCookie, ...browserAuthHeaders(invitedCookie)}
        });
        expect(ftpProcessRes.status()).toBe(403);

        const tenantRes = await request.get(`/api/management/orgs/${orgId}`, {
            headers: { 'Accept': 'application/json', 'Cookie': adminToken, ...browserAuthHeaders(adminToken)}
        });
        if (!tenantRes.ok()) throw new Error(`Organization lookup failed. Status: ${tenantRes.status()} Body: ${await tenantRes.text()}`);
        const tenantData = await tenantRes.json() as { users?: Array<{ id: string }> };
        const tenantUserIds = tenantData.users?.map((user) => user.id) ?? [];
        expect(tenantUserIds).toContain(invitedUser.id);
    });

    test('Gast aus einer Galerie-Einladung legt über Org-Invite einen Account an', { tag: ['@feature:auth:invite', '@feature:org-invite-guest'] }, async ({ page, request }) => {
        const suffix = Math.random().toString(36).substring(2, 10);
        const org = await createOrgFixture(request, helper, `E2E Guest Org ${suffix}`);
        const guestEmail = `e2e-org-guest-${suffix}@example.com`;
        const adminHeaders = {
            'Accept': 'application/json',
            'Cookie': adminToken,
            ...browserAuthHeaders(adminToken),
        };

        // Org invite, created the same way the organisation view does it.
        const orgInviteResponse = await request.post(`/api/management/orgs/${org.id}/invites`, {
            data: { email: guestEmail },
            headers: adminHeaders,
        });
        if (!orgInviteResponse.ok()) throw new Error(`Org invite creation failed: ${await orgInviteResponse.text()}`);
        const orgInviteToken = await new MailpitHelper(request).extractOrgInviteToken(guestEmail);
        if (!orgInviteToken) throw new Error(`The org invite mail for ${guestEmail} did not contain a token`);

        // A gallery invite first establishes a real transient guest session:
        // that is the session shape this flow must keep treating as a guest.
        const photographer = await helper.createIsolatedUser('photographer');
        const gallery = await createDeliveryGallery(request, helper, photographer, {
            name: `E2E Guest Gallery ${suffix}`,
        });
        const photographerCookie = await helper.loginAs(photographer.email);
        const galleryInviteResponse = await request.post(`/api/management/galleries/${gallery.id}/invites`, {
            data: { name: 'Gast E2E' },
            headers: {
                'Accept': 'application/json',
                'Cookie': photographerCookie,
                ...browserAuthHeaders(photographerCookie),
            },
        });
        if (!galleryInviteResponse.ok()) throw new Error(`Gallery invite creation failed: ${await galleryInviteResponse.text()}`);
        const galleryInvite = await galleryInviteResponse.json() as { link?: string };
        if (!galleryInvite.link) throw new Error('Gallery invite response did not contain a link');

        const main = page.getByRole('main');
        await page.goto(galleryInvite.link);
        await expect(main.getByRole('heading', { name: 'Willkommen zur Fotoauswahl' })).toBeVisible({ timeout: 15000 });
        await main.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();
        await main.getByRole('button', { name: 'Weiter als Gast E2E' }).click();
        await expect(main.getByRole('heading', { name: gallery.name })).toBeVisible({ timeout: 15000 });

        // The guest now opens the org invite. It must not be treated as a
        // logged-in account (no switch warning, no org badge): the account
        // creation card is the same one an anonymous redeemer gets.
        await page.goto(`/org-invite/${orgInviteToken}`);
        await expect(main.getByRole('heading', { name: 'Einladung zu Organisation' })).toBeVisible({ timeout: 15000 });
        await expect(main.getByTestId('org-invite-logged-in-account')).toHaveCount(0);
        await main.getByRole('button', { name: 'Beitreten & Fortfahren' }).click();
        await expect(main.getByTestId('org-switch-confirmation')).toHaveCount(0);
        await expect(main.getByRole('heading', { name: 'Account erstellen' })).toBeVisible();

        await main.getByPlaceholder('z.B. Maria Muster').fill('Gast Einlöser');
        await main.getByRole('checkbox', { name: /datenschutzerklärung/i }).check();

        const redeemResponsePromise = page.waitForResponse(
            (response) => response.url().includes('/api/org-invites/redeem') && response.request().method() === 'POST',
        );
        await main.getByRole('button', { name: 'Account aktivieren & Beitreten' }).click();
        const redeemResponse = await redeemResponsePromise;
        if (!redeemResponse.ok()) throw new Error(`Guest org invite redeem failed: ${await redeemResponse.text()}`);

        await expect(page).toHaveURL(/\/$/, { timeout: 15000 });

        // The redeemed guest becomes a persisted member of the organisation.
        const members = await readOrgMembers(request, helper, org.id);
        const member = members?.find((candidate) => candidate.email === guestEmail);
        if (!member) throw new Error(`Redeemed guest ${guestEmail} was not found in the organisation`);
        helper.trackUser(member.id);
    });
});
