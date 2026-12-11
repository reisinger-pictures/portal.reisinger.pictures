import { expect, test, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../helpers/BrowserAuthHeaders';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * E2E coverage for the two management surfaces fed by MCP action drafts.
 * Fixtures are created through the API with the logged-in admin session before
 * the view mounts: SWR revalidates on mount, not on focus change.
 *
 * All controls and dialogs are scoped to the route's <main> landmark.
 * Deliberately no query-parameter redirect test: the owner wants the
 * confirmation link to open the pre-filled domain page, which is a follow-up
 * change. This suite is too memory-heavy for the development host; CI is its gate.
 */
test.describe('MCP · Aktions-Entwürfe', () => {
    function uniqueSuffix(): string {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login();
        return { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
    }

    async function createGalleryMailDraft(
        page: Page,
        headers: Record<string, string>,
        summary: string,
    ): Promise<{ id: string; subject: string }> {
        const subject = `E2E Betreff ${summary}`;
        const response = await page.request.post('/api/management/action-drafts', {
            headers,
            data: {
                action: 'gallery_mail',
                // The service also requires a target: gallery_slug or gallery_id.
                payload: {
                    gallery_slug: summary.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
                    subject,
                    body: `<p>${summary}</p>`,
                },
                summary,
            },
        });
        if (!response.ok()) {
            throw new Error(`Draft creation failed: ${response.status()} ${await response.text()}`);
        }
        const body = await response.json() as { draft?: { id?: string } };
        if (typeof body.draft?.id !== 'string') {
            throw new Error(`Draft creation returned no id: ${JSON.stringify(body)}`);
        }
        return { id: body.draft.id, subject };
    }

    test('lists an API-created draft, opens its detail page and shows the payload preview',
        { tag: ['@feature:mcp'] }, async ({ page }) => {
            const headers = await login(page);
            const summary = `E2E-MCP-Entwurf-${uniqueSuffix()}`;
            const draft = await createGalleryMailDraft(page, headers, summary);

            await new SidebarHelper(page).navigateTo('Aktions-Entwürfe');
            const main = page.getByRole('main');
            await expect(main.getByTestId('action-drafts-view')).toBeVisible();

            const isMobile = test.info().project.name === 'Mobile Chrome';
            const entry = isMobile
                ? main.getByTestId('action-draft-card').filter({ hasText: summary })
                : main.getByTestId('action-draft-row').filter({ hasText: summary });
            await expect(entry).toBeVisible();
            await expect(entry).toContainText(summary);
            await expect(entry).toContainText('Galerie-Mail');

            const openLink = isMobile
                ? entry.getByRole('link', { name: `Aktions-Entwurf ${summary} öffnen` })
                : entry.getByTestId('action-draft-summary-link');
            await openLink.click();
            await expect(page).toHaveURL(url => url.pathname === `/aktionen/${draft.id}`);

            const detail = main.getByTestId('action-draft-detail-view');
            await expect(detail).toBeVisible();
            await expect(detail.getByTestId('action-draft-detail-summary')).toContainText(summary);
            await expect(detail.getByTestId('action-draft-detail-preview')).toContainText(draft.subject);
            await expect(detail.getByTestId('action-draft-detail-preview')).toContainText(summary);
        });

    test('marking a draft executed records the status without any message',
        { tag: ['@feature:mcp'] }, async ({ page }) => {
            const headers = await login(page);
            const summary = `E2E-MCP-Ausführung-${uniqueSuffix()}`;
            const draft = await createGalleryMailDraft(page, headers, summary);

            await new SidebarHelper(page).navigateTo('Aktions-Entwürfe');
            const main = page.getByRole('main');
            const isMobile = test.info().project.name === 'Mobile Chrome';
            const entry = isMobile
                ? main.getByTestId('action-draft-card').filter({ hasText: summary })
                : main.getByTestId('action-draft-row').filter({ hasText: summary });
            const openLink = isMobile
                ? entry.getByRole('link', { name: `Aktions-Entwurf ${summary} öffnen` })
                : entry.getByTestId('action-draft-summary-link');
            await openLink.click();

            const detail = main.getByTestId('action-draft-detail-view');
            await expect(detail.getByTestId('action-draft-complete')).toBeVisible();
            await detail.getByTestId('action-draft-complete').click();

            const confirm = main.getByRole('dialog', { name: 'Als ausgeführt markieren?' });
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', { name: 'Als ausgeführt markieren' }).click();
            await expect(confirm).toHaveCount(0);

            await expect(page.getByText('Entwurf als ausgeführt markiert')).toBeVisible();
            await expect(detail.getByTestId('action-draft-executed')).toBeVisible();
            await expect(detail.getByTestId('action-draft-detail-summary')).toContainText('Bereits ausgeführt');
            await expect(detail.getByTestId('action-draft-complete')).toHaveCount(0);

            const stored = await page.request.get(`/api/management/action-drafts/${draft.id}`, { headers });
            expect(stored.ok()).toBe(true);
            const body = await stored.json() as { draft?: { status?: string } };
            expect(body.draft?.status).toBe('sent');
        });
});
