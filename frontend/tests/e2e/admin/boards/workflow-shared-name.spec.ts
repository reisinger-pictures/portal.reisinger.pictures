import { test, expect, type APIRequestContext } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * #349: one `name` for both board views. The item is created through the API
 * (state setup); both tab visits go through the sidebar, never `page.goto`.
 * All UI assertions are scoped to `<main>`.
 */
test.describe('Shared workflow item name', {lock: 'board-workflow'}, () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    const projects = '/api/management/workflow/projects';
    const photoJobs = '/api/management/workflow/photo-jobs';

    function authHeaders(cookie: string) {
        return { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
    }

    async function byId(request: APIRequestContext, url: string, cookie: string, id: string) {
        const response = await request.get(url, { headers: authHeaders(cookie) });
        expect(response.ok()).toBeTruthy();
        const body = await response.json() as { projects?: Array<Record<string, unknown>>; photo_jobs?: Array<Record<string, unknown>> };
        return (body.projects ?? body.photo_jobs ?? []).find(item => item.id === id);
    }

    test('derselbe Eintrag zeigt in beiden Boards denselben Namen', { tag: ['@feature:workflow'] }, async ({ page, request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(superAdmin.email, superAdmin.password);
        const name = `Shared Name ${Math.random().toString(36).substring(2, 8)}`;

        const created = await request.post(projects, {
            data: { name },
            headers: authHeaders(cookie),
        });
        expect(created.ok()).toBeTruthy();
        const { project } = await created.json() as { project: { id: string; name: string } };
        expect(project.name).toBe(name);

        const handoff = await request.post(`${projects}/${project.id}/handoff`, {
            data: {},
            headers: authHeaders(cookie),
        });
        expect(handoff.status()).toBe(201);
        const { photo_job } = await handoff.json() as { photo_job: { id: string; name: string } };
        expect(photo_job.id).toBe(project.id);
        expect(photo_job.name).toBe(name);

        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        const sidebar = new SidebarHelper(page);
        const main = page.locator('main');

        await sidebar.navigateTo('Workflow');
        await expect(page).toHaveURL(/\/boards\?tab=projects/);
        await expect(main.getByText(name, { exact: false }).first()).toBeVisible({ timeout: 15000 });
        expect((await byId(request, projects, cookie, project.id))?.name).toBe(name);

        await sidebar.navigateTo('Bildbearbeitung');
        await expect(page).toHaveURL(/\/boards\?tab=production/);
        await expect(main.getByText(name, { exact: false }).first()).toBeVisible({ timeout: 15000 });
        expect((await byId(request, photoJobs, cookie, project.id))?.name).toBe(name);
    });
});
