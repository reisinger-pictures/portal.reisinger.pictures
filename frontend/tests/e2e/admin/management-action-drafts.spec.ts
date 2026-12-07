import { expect, test, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../helpers/BrowserAuthHeaders';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * E2E coverage for the two management surfaces fed by MCP action drafts.
 * Fixtures are created through the API with the logged-in admin session before
 * the view mounts: SWR revalidates on mount, not on focus change.
 *
 * All locators are scoped to <main>, except the single global confirmation
 * dialog rendered by UIProvider outside the route landmark (existing E2E
 * convention) and the one permitted page.goto() on the redirect test.
 * This suite is too memory-heavy for the development host; CI is its gate.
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
                payload: { subject, body: `<p>${summary}</p>` },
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

            const row = main.getByTestId('action-draft-row').filter({ hasText: summary });
            await expect(row).toBeVisible();
            await expect(row.getByTestId('action-draft-summary-link')).toHaveText(summary);
            await expect(row).toContainText('Galerie-Mail');

            await row.getByTestId('action-draft-summary-link').click();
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
            await main.getByTestId('action-draft-row').filter({ hasText: summary })
                .getByTestId('action-draft-summary-link').click();

            const detail = main.getByTestId('action-draft-detail-view');
            await expect(detail.getByTestId('action-draft-complete')).toBeVisible();
            await detail.getByTestId('action-draft-complete').click();

            const confirm = page.getByRole('dialog', { name: 'Als ausgeführt markieren?' });
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', { name: 'Bestätigen' }).click();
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

    test('draft query parameters on the orders dashboard redirect to the detail page',
        { tag: ['@feature:mcp'] }, async ({ page }) => {
            const headers = await login(page);
            const summary = `E2E-MCP-Deep-Link-${uniqueSuffix()}`;
            const draft = await createGalleryMailDraft(page, headers, summary);

            // Deliberate page.goto() exception: this test's subject is exactly the
            // query-parameter redirect from an externally supplied confirmation URL.
            for (const parameter of ['draft', 'closeDraft']) {
                await page.goto(`/admin-orders?${parameter}=${draft.id}`);
                await expect(page).toHaveURL(url =>
                    url.pathname === `/aktionen/${draft.id}` && url.search === '');

                const detail = page.getByRole('main').getByTestId('action-draft-detail-view');
                await expect(detail).toBeVisible();
                await expect(detail.getByTestId('action-draft-detail-summary')).toContainText(summary);
            }
        });
});
