import { expect, test, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../helpers/BrowserAuthHeaders';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * E2E coverage for the management trash: a soft-deleted text snippet is listed
 * under its domain filter, restored only after explicit confirmation, and gone
 * from the trash afterwards. The fixture is created through the API before the
 * view mounts; SWR revalidates on mount, not on focus change.
 *
 * The restore dialog is rendered inside <main> (D-10), so its locator is scoped
 * to the route landmark. This suite is too memory-heavy for the development
 * host; CI is its gate.
 */
test.describe('MCP · Papierkorb', () => {
    function uniqueSuffix(): string {
        return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login();
        return { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
    }

    test('lists a deleted text snippet, restores it from the main-scoped dialog and verifies via API',
        { tag: ['@feature:mcp'] }, async ({ page }) => {
            const headers = await login(page);
            const suffix = uniqueSuffix();
            const title = `E2E-MCP-Baustein-${suffix}`;
            const shortcut = `e2e_mcp_${suffix}`;

            const created = await page.request.post('/api/management/text-snippets', {
                headers,
                data: { title, shortcut, content_html: `<p>${title}</p>` },
            });
            if (!created.ok()) {
                throw new Error(`Snippet creation failed: ${created.status()} ${await created.text()}`);
            }
            const createdBody = await created.json() as { snippet?: { id?: string | number } };
            const id = createdBody.snippet?.id;
            if (id === undefined) {
                throw new Error(`Snippet creation returned no id: ${JSON.stringify(createdBody)}`);
            }

            const deleted = await page.request.delete(
                `/api/management/text-snippets/${encodeURIComponent(String(id))}`, { headers });
            if (!deleted.ok()) {
                throw new Error(`Snippet deletion failed: ${deleted.status()} ${await deleted.text()}`);
            }

            await new SidebarHelper(page).navigateTo('Papierkorb');
            const main = page.getByRole('main');
            await expect(main.getByTestId('trash-view')).toBeVisible();
            await main.getByLabel('Bereich', { exact: true }).selectOption('text_snippet');

            const isMobile = test.info().project.name === 'Mobile Chrome';
            const entry = isMobile
                ? main.getByTestId('trash-card').filter({ hasText: title })
                : main.getByTestId('trash-row').filter({ hasText: title });
            await expect(entry).toBeVisible();
            await expect(entry).toContainText('Textbausteine');

            await entry.getByRole('button', { name: /wiederherstellen/i }).click();
            const dialog = main.getByRole('dialog', { name: 'Eintrag wiederherstellen' });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByTestId('trash-restore-dialog')).toBeVisible();
            await expect(dialog).toContainText(title);

            await dialog.getByRole('button', { name: 'Wiederherstellen', exact: true }).click();
            await expect(dialog).toHaveCount(0);
            await expect(entry).toHaveCount(0);
            await expect(page.getByText(`„${title}“ wurde wiederhergestellt.`)).toBeVisible();

            await expect.poll(async () => {
                const response = await page.request.get('/api/management/trash?domain=text_snippet', { headers });
                if (!response.ok()) return null;
                const body = await response.json() as { items?: Array<{ id: string | number }> };
                return body.items?.some(item => String(item.id) === String(id)) ?? null;
            }, { message: `Snippet ${title} muss aus dem Papierkorb verschwunden sein` }).toBe(false);
        });
});
