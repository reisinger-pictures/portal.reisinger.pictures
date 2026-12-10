import { test, expect, type APIRequestContext } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * WF-1: one item, two optional tracks. These checks cross the two board
 * endpoints and the detail dialogs; the field-level masking of the project
 * payload is covered by the backend tests.
 */
test.describe('Unified Workflow (WF-1)', {lock: 'board-workflow'}, () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    type WorkflowPayload = Record<string, unknown>;
    const customerKeys = ['client_name', 'email', 'phone', 'package', 'price_cents', 'payment_status'];
    const workflowProjects = '/api/management/workflow/projects';
    const workflowPhotoJobs = '/api/management/workflow/photo-jobs';

    function authHeaders(cookie: string) {
        return { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
    }

    function expectNoCustomerData(payload: WorkflowPayload) {
        for (const key of customerKeys) {
            expect(payload).not.toHaveProperty(key);
        }
    }

    function byId(items: WorkflowPayload[], id: unknown) {
        return items.find(item => item.id === id);
    }

    async function index(request: APIRequestContext, url: string, cookie: string) {
        const response = await request.get(url, { headers: authHeaders(cookie) });
        expect(response.ok()).toBeTruthy();
        const body = await response.json() as { projects?: WorkflowPayload[]; photo_jobs?: WorkflowPayload[] };
        return body.projects ?? body.photo_jobs ?? [];
    }

    async function createProject(request: APIRequestContext, cookie: string, clientName: string) {
        const response = await request.post(workflowProjects, {
            data: {
                client_name: clientName,
                email: 'wf1-geheim@example.com',
                phone: '0123456789',
                package: 'hochzeit',
                price_cents: 12345,
                payment_status: 'open',
            },
            headers: authHeaders(cookie),
        });
        expect(response.ok()).toBeTruthy();
        const body = await response.json() as { project: WorkflowPayload };
        return body.project.id as string;
    }

    test('Handoff setzt den Foto-Track am selben Item und liefert keine Kundendaten', { tag: ['@feature:workflow', '@regression'] }, async ({ request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(superAdmin.email, superAdmin.password);
        const clientName = `WF1 Handoff ${Math.random().toString(36).substring(2, 8)}`;
        const id = await createProject(request, cookie, clientName);

        const handoff = await request.post(`${workflowProjects}/${id}/handoff`, {
            data: {},
            headers: authHeaders(cookie),
        });
        expect(handoff.status()).toBe(201);
        const { photo_job } = await handoff.json() as { photo_job: WorkflowPayload };
        expect(photo_job.id).toBe(id);
        expect(photo_job.status).toBe('nicht_importiert');
        expect(photo_job.other_track_status).toBe('anfrage');
        expect(photo_job).toHaveProperty('events');
        expectNoCustomerData(photo_job);

        const jobs = await index(request, workflowPhotoJobs, cookie);
        const job = byId(jobs, id);
        expect(job).toBeDefined();
        if (!job) throw new Error('Handoff item is missing from the photo board');
        expectNoCustomerData(job);

        const projects = await index(request, workflowProjects, cookie);
        const project = byId(projects, id);
        expect(project?.other_track_status).toBe('nicht_importiert');

        const secondHandoff = await request.post(`${workflowProjects}/${id}/handoff`, {
            data: {},
            headers: authHeaders(cookie),
        });
        expect(secondHandoff.status()).toBe(422);
    });

    test('Reverse-Handoff hängt den Projekt-Track am selben Fotoauftrag an', { tag: ['@feature:workflow'] }, async ({ page, request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(superAdmin.email, superAdmin.password);
        const title = `WF1 Reverse ${Math.random().toString(36).substring(2, 8)}`;
        const created = await request.post(workflowPhotoJobs, {
            data: { title },
            headers: authHeaders(cookie),
        });
        expect(created.ok()).toBeTruthy();
        const { photo_job } = await created.json() as { photo_job: WorkflowPayload };
        const id = photo_job.id as string;
        expectNoCustomerData(photo_job);

        const handoff = await request.post(`${workflowPhotoJobs}/${id}/handoff`, {
            data: {},
            headers: authHeaders(cookie),
        });
        expect(handoff.status()).toBe(201);
        const { project } = await handoff.json() as { project: WorkflowPayload };
        expect(project.id).toBe(id);
        expect(project.status).toBe('anfrage');
        expect(project.other_track_status).toBe('nicht_importiert');
        for (const key of ['title', 'lightroom_catalog', 'total_count', 'selected_count', 'target_gallery_id']) {
            expect(project).not.toHaveProperty(key);
        }
        const events = project.events as WorkflowPayload[];
        expect(events).toHaveLength(1);
        expect(events[0].track).toBe('project');
        expect(events[0].from_status).toBeNull();
        expect(events[0].to_status).toBe('anfrage');

        const job = byId(await index(request, workflowPhotoJobs, cookie), id);
        expect(job?.status).toBe('nicht_importiert');
        expectNoCustomerData(job ?? {});
        expect(byId(await index(request, workflowProjects, cookie), id)).toBeDefined();

        const secondHandoff = await request.post(`${workflowPhotoJobs}/${id}/handoff`, {
            data: {},
            headers: authHeaders(cookie),
        });
        expect(secondHandoff.status()).toBe(422);

        const uiTitle = `WF1 Reverse UI ${Math.random().toString(36).substring(2, 8)}`;
        const uiCreated = await request.post(workflowPhotoJobs, {
            data: { title: uiTitle },
            headers: authHeaders(cookie),
        });
        expect(uiCreated.ok()).toBeTruthy();
        const { photo_job: uiJob } = await uiCreated.json() as { photo_job: WorkflowPayload };

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('Bildbearbeitung');
        await expect(page.locator('main .kanban-grid')).toBeVisible({ timeout: 15000 });

        const card = page.locator('main').getByText(uiTitle, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        const button = card.getByRole('button', { name: 'In Projekt übernehmen' });
        await expect(button).toBeVisible();
        await button.click();
        await expect(page.locator('.toast')).toContainText('In Projekt übernommen');
        await expect(card.getByText('Übernommen')).toBeVisible();
        expect(byId(await index(request, workflowProjects, cookie), uiJob.id)?.status).toBe('anfrage');
    });

    test('Cross-Track: storniert und abgebrochen räumen den jeweils anderen Track', { tag: ['@feature:workflow', '@regression'] }, async ({ request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(superAdmin.email, superAdmin.password);

        // Projekt-Seite: `storniert` beendet auch den Foto-Track desselben Items.
        const cancelledId = await createProject(request, cookie, `WF1 Storno ${Math.random().toString(36).substring(2, 8)}`);
        await request.post(`${workflowProjects}/${cancelledId}/handoff`, { data: {}, headers: authHeaders(cookie) });
        const cancelMove = await request.patch(`${workflowProjects}/${cancelledId}/move`, {
            data: { status: 'storniert', position: 0 },
            headers: authHeaders(cookie),
        });
        expect(cancelMove.ok()).toBeTruthy();
        // `storniert` bleibt im Projekte-Board sichtbar, räumt aber den Foto-Track.
        expect(byId(await index(request, workflowProjects, cookie), cancelledId)?.status).toBe('storniert');
        expect(byId(await index(request, workflowPhotoJobs, cookie), cancelledId)).toBeUndefined();

        // Foto-Seite: `abgebrochen` beendet auch den Projekt-Track desselben Items.
        const abortedId = await createProject(request, cookie, `WF1 Abbruch ${Math.random().toString(36).substring(2, 8)}`);
        await request.post(`${workflowProjects}/${abortedId}/handoff`, { data: {}, headers: authHeaders(cookie) });
        const abortMove = await request.patch(`${workflowPhotoJobs}/${abortedId}/move`, {
            data: { status: 'abgebrochen', position: 0 },
            headers: authHeaders(cookie),
        });
        expect(abortMove.ok()).toBeTruthy();
        expect(byId(await index(request, workflowPhotoJobs, cookie), abortedId)).toBeDefined();
        expect(byId(await index(request, workflowProjects, cookie), abortedId)).toBeUndefined();
    });

    test('Projekt-Dialog zeigt die Chronik der Statuswechsel', { tag: ['@feature:workflow', '@regression'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('admin');
        const cookie = await helper.loginAs(admin.email, admin.password);
        const clientName = `WF1 Chronik ${Math.random().toString(36).substring(2, 8)}`;
        const id = await createProject(request, cookie, clientName);
        const move = await request.patch(`${workflowProjects}/${id}/move`, {
            data: { status: 'beauftragt', position: 0 },
            headers: authHeaders(cookie),
        });
        expect(move.ok()).toBeTruthy();

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(admin.email, admin.password);
        await sidebar.navigateTo('Projekte');
        await expect(page.locator('main h1')).toContainText('Projekte');

        const card = page.locator('main').getByText(clientName, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        await card.getByRole('button', { name: 'Details' }).click();

        const chronik = page.locator('main').getByTestId('workflow-event-history');
        await expect(chronik).toBeVisible();
        await expect(chronik.getByText('Chronik')).toBeVisible();
        await expect(chronik).toContainText('Projekt');
        await expect(chronik).toContainText('Anfrage → Beauftragt');
        await expect(chronik).toContainText('E2E admin');
    });

    test('Foto-Dialog zeigt die Chronik ohne Kundendaten', { tag: ['@feature:workflow', '@regression'] }, async ({ page, request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(superAdmin.email, superAdmin.password);
        const title = `WF1 Foto Chronik ${Math.random().toString(36).substring(2, 8)}`;
        const created = await request.post(workflowPhotoJobs, {
            data: { title },
            headers: authHeaders(cookie),
        });
        expect(created.ok()).toBeTruthy();
        const { photo_job } = await created.json() as { photo_job: WorkflowPayload };
        expectNoCustomerData(photo_job);

        const move = await request.patch(`${workflowPhotoJobs}/${photo_job.id}/move`, {
            data: { status: 'culling', position: 0 },
            headers: authHeaders(cookie),
        });
        expect(move.ok()).toBeTruthy();
        const moved = await move.json() as { photo_job?: WorkflowPayload };
        if (moved.photo_job) expectNoCustomerData(moved.photo_job);

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('Bildbearbeitung');
        await expect(page.locator('main .kanban-grid')).toBeVisible({ timeout: 15000 });

        const card = page.locator('main').getByText(title, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        await card.getByRole('button', { name: 'Details' }).click();

        const chronik = page.locator('main').getByTestId('workflow-event-history');
        await expect(chronik).toBeVisible();
        await expect(chronik.getByText('Chronik')).toBeVisible();
        await expect(chronik).toContainText('Bildbearbeitung');
        await expect(chronik).toContainText('Nicht importiert → Culling');
        await expect(page.locator('main').getByTestId('workflow-event-history')).not.toContainText('wf1-geheim@example.com');
    });
});
