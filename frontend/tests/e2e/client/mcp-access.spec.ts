import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * D-139 / issue #326: self-service MCP access tokens. A plain client (no staff
 * roles) must be able to reach the page, opt into exactly one permission, see
 * the URL at creation, re-copy it through the audited reveal dialog and revoke
 * the token again. Later cases cover editing the rights after creation, the
 * optional IP allowlist and the super-admin usage
 * evaluation. No full E2E run on this host — the suite is executed in CI.
 */

interface McpTokenResponse {
    tokens: Array<{
        id: string;
        name: string;
        scopes: string[];
        allowed_ip_ranges?: string[];
        revoked_at: string | null;
        secret_available: boolean;
    }>;
}

interface McpCatalogResponse {
    permissions: Array<{id: string; tools: Array<{name: string}>}>;
    ttl_days_max: number;
}

const uniqueName = (): string => `E2E MCP ${Math.random().toString(36).substring(2, 10)}`;

/** Counts distinct tool names, the same rule the picker's display counters use. */
const catalogToolCount = (catalog: McpCatalogResponse, ids: readonly string[]): number => {
    const allowed = new Set(ids);
    const names = new Set<string>();
    for (const permission of catalog.permissions) {
        if (!allowed.has(permission.id)) continue;
        for (const tool of permission.tools) {
            if (tool.name) names.add(tool.name);
        }
    }
    return names.size;
};

async function openMcpPage(page: Page, email: string, password: string) {
    await new AuthHelper(page).login(email, password);
    await new SidebarHelper(page).navigateTo('MCP-Zugänge');
    return page.getByRole('main');
}

async function readTokens(page: Page): Promise<McpTokenResponse> {
    const response = await page.request.get('/api/mcp/tokens', {
        headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBe(true);
    return await response.json() as McpTokenResponse;
}

async function readCatalog(page: Page): Promise<McpCatalogResponse> {
    const response = await page.request.get('/api/mcp/catalog', {
        headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBe(true);
    return await response.json() as McpCatalogResponse;
}

test.describe('MCP access self-service', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('create with one permission, reveal and copy the URL again, revoke', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        const tokenName = uniqueName();
        const main = await openMcpPage(page, user.email, user.password);
        await expect(main.getByRole('heading', { name: 'MCP-Zugänge', level: 1 })).toBeVisible();

        await main.getByLabel('Name des Zugangs').fill(tokenName);
        await main.getByTestId('mcp-permission-search.read').check();
        await main.getByRole('button', { name: 'Zugang erstellen' }).click();

        // The URL is the secret. The create card shows it once; the row can
        // reveal the same URL again through an audited request.
        const result = main.getByTestId('mcp-create-result');
        await expect(result).toBeVisible();
        const secretUrl = await main.getByTestId('mcp-secret-url').inputValue();
        expect(secretUrl).toContain('/api/mcp/');
        expect(secretUrl.length).toBeGreaterThan(40);

        const createdToken = (await readTokens(page)).tokens.find(token => token.name === tokenName);
        expect(createdToken).toBeDefined();
        expect(createdToken?.scopes).toEqual(['search.read']);
        expect(createdToken?.secret_available).toBe(true);

        await result.getByRole('button', { name: 'Verstanden, ausblenden' }).click();
        await expect(main.getByTestId('mcp-create-result')).toHaveCount(0);
        await expect(main.getByText(secretUrl, { exact: true })).toHaveCount(0);

        const row = main.getByTestId('mcp-token-row').filter({ hasText: tokenName });
        await expect(row).toBeVisible();
        await row.getByRole('button', { name: `URL von ${tokenName} anzeigen` }).click();

        // The reveal dialog is rendered inside <main> (D-10) and repeats the
        // identical URL; copying it succeeds with the granted clipboard access.
        const revealDialog = main.getByRole('dialog');
        await expect(revealDialog).toBeVisible();
        await expect(revealDialog.getByTestId('mcp-revealed-url')).toHaveValue(secretUrl);
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        await revealDialog.getByRole('button', { name: 'URL kopieren' }).click();
        expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(secretUrl);
        await revealDialog.getByRole('button', { name: 'Fertig' }).click();
        await expect(main.getByRole('dialog')).toHaveCount(0);

        // The revoke confirmation is rendered inside <main> (D-10).
        await row.getByRole('button', { name: `Zugang ${tokenName} widerrufen` }).click();
        const dialog = main.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Widerrufen', exact: true }).click();
        await expect(row).toHaveCount(0);

        const afterRevoke = await readTokens(page);
        expect(afterRevoke.tokens.find(token => token.id === createdToken?.id)?.revoked_at).not.toBeNull();
    });

    test('edit an existing token and see the new scopes in the list', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        const tokenName = uniqueName();
        const main = await openMcpPage(page, user.email, user.password);

        await main.getByLabel('Name des Zugangs').fill(tokenName);
        await main.getByTestId('mcp-permission-search.read').check();
        await main.getByRole('button', { name: 'Zugang erstellen' }).click();
        await main.getByTestId('mcp-create-result').getByRole('button', { name: 'Verstanden, ausblenden' }).click();

        const row = main.getByTestId('mcp-token-row').filter({ hasText: tokenName });
        await expect(row).toBeVisible();
        const before = await row.innerText();

        await row.getByRole('button', { name: `Zugang ${tokenName} bearbeiten` }).click();
        const dialog = main.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.getByTestId('mcp-edit-permission-search.read').uncheck();
        await dialog.getByTestId('mcp-edit-permission-notification.read').check();
        await dialog.getByRole('button', { name: 'Speichern' }).click();
        await expect(dialog).toHaveCount(0);
        await expect.poll(async () => (await row.innerText()) !== before).toBe(true);

        const token = (await readTokens(page)).tokens.find(candidate => candidate.name === tokenName);
        expect(token?.scopes).toEqual(['notification.read']);
    });

    test('add an IP range and show it in the token list', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        const tokenName = uniqueName();
        const main = await openMcpPage(page, user.email, user.password);

        await main.getByLabel('Name des Zugangs').fill(tokenName);
        await main.getByTestId('mcp-ip-input').fill('203.0.113.0/24');
        await main.getByRole('button', { name: 'Hinzufügen' }).click();
        await expect(main.getByTestId('mcp-ip-chips')).toContainText('203.0.113.0/24');
        await main.getByTestId('mcp-permission-search.read').check();
        await main.getByRole('button', { name: 'Zugang erstellen' }).click();
        await main.getByTestId('mcp-create-result').getByRole('button', { name: 'Verstanden, ausblenden' }).click();

        const row = main.getByTestId('mcp-token-row').filter({ hasText: tokenName });
        await expect(row).toContainText('203.0.113.0/24');
        const token = (await readTokens(page)).tokens.find(candidate => candidate.name === tokenName);
        expect(token?.allowed_ip_ranges).toContain('203.0.113.0/24');
    });

    test('super admin sees the usage evaluation without raw IPs', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(admin.email, admin.password);
        await new SidebarHelper(page).navigateTo('MCP-Nutzung');

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'MCP-Nutzung', level: 1 })).toBeVisible();
        const range = main.getByLabel('Zeitraum');
        await expect(range).toHaveValue('30');
        await range.selectOption('7');
        await expect(range).toHaveValue('7');
        await expect(main.getByText('Nutzungsdaten konnten nicht geladen werden.')).toHaveCount(0);
        expect(await main.innerText()).not.toMatch(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
    });

    test('all/group checks, mixed state and counters work in create and edit', { tag: ['@feature:mcp', '@smoke'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        const tokenName = uniqueName();
        const main = await openMcpPage(page, user.email, user.password);
        const catalog = await readCatalog(page);
        const allIds = [...new Set(catalog.permissions.map(permission => permission.id))];
        const allTools = catalogToolCount(catalog, allIds);
        const searchIds = allIds.filter(id => id.startsWith('search.'));
        const notificationIds = allIds.filter(id => id.startsWith('notification.'));
        const groupUnion = [...new Set([...searchIds, ...notificationIds])];
        expect(searchIds.length).toBeGreaterThan(0);
        expect(notificationIds.length).toBeGreaterThan(1);

        const all = main.getByTestId('mcp-permission-all');
        const searchGroup = main.getByTestId('mcp-permission-group-search');
        const summary = main.getByTestId('mcp-permission-summary');
        await expect(summary).toHaveText(`0 von ${allIds.length} Berechtigungen · 0 von ${allTools} Tools aktiv`);

        // Top-level checkbox toggles exactly the catalog ids.
        await all.check();
        for (const id of allIds) await expect(main.getByTestId(`mcp-permission-${id}`)).toBeChecked();
        await expect(summary).toHaveText(
            `${allIds.length} von ${allIds.length} Berechtigungen · ${allTools} von ${allTools} Tools aktiv`,
        );
        await all.uncheck();
        for (const id of allIds) await expect(main.getByTestId(`mcp-permission-${id}`)).not.toBeChecked();
        await expect(summary).toHaveText(`0 von ${allIds.length} Berechtigungen · 0 von ${allTools} Tools aktiv`);

        // A partly selected multi-permission group is visibly mixed. The
        // client's search group holds a single permission, so the mixed state
        // is asserted on the notification group (two permissions).
        const notificationGroup = main.getByTestId('mcp-permission-group-notification');
        const [firstNotificationId] = notificationIds;
        if (!firstNotificationId) throw new Error('notification permission group is empty');
        await main.getByTestId(`mcp-permission-${firstNotificationId}`).check();
        await expect.poll(() => notificationGroup.evaluate(element => (element as HTMLInputElement).indeterminate)).toBe(true);
        await expect.poll(() => all.evaluate(element => (element as HTMLInputElement).indeterminate)).toBe(true);
        await expect(notificationGroup).not.toBeChecked();
        await expect(main.getByTestId('mcp-permission-group-notification-summary'))
            .toHaveText(`1/${catalogToolCount(catalog, [firstNotificationId])} Tools`);
        await expect(summary).toHaveText(
            `1 von ${allIds.length} Berechtigungen · ${catalogToolCount(catalog, [firstNotificationId])} von ${allTools} Tools aktiv`,
        );
        await main.getByTestId(`mcp-permission-${firstNotificationId}`).uncheck();
        await expect(notificationGroup).toHaveJSProperty('indeterminate', false);
        await expect(summary).toHaveText(`0 von ${allIds.length} Berechtigungen · 0 von ${allTools} Tools aktiv`);

        // Group checkbox changes only its own group; the counter matches the scopes saved.
        await searchGroup.check();
        for (const id of searchIds) await expect(main.getByTestId(`mcp-permission-${id}`)).toBeChecked();
        for (const id of notificationIds) await expect(main.getByTestId(`mcp-permission-${id}`)).not.toBeChecked();
        await expect(searchGroup).toHaveJSProperty('indeterminate', false);
        await expect(summary).toHaveText(
            `${searchIds.length} von ${allIds.length} Berechtigungen · ${catalogToolCount(catalog, searchIds)} von ${allTools} Tools aktiv`,
        );

        await main.getByLabel('Name des Zugangs').fill(tokenName);
        await main.getByRole('button', { name: 'Zugang erstellen' }).click();
        const created = (await readTokens(page)).tokens.find(token => token.name === tokenName);
        expect(created).toBeDefined();
        expect([...(created?.scopes ?? [])].sort()).toEqual([...searchIds].sort());

        await main.getByTestId('mcp-create-result').getByRole('button', { name: 'Verstanden, ausblenden' }).click();
        const row = main.getByTestId('mcp-token-row').filter({ hasText: tokenName });
        await row.getByRole('button', { name: `Zugang ${tokenName} bearbeiten` }).click();
        const dialog = main.getByRole('dialog');
        const editAll = dialog.getByTestId('mcp-edit-permission-all');
        const editNotificationGroup = dialog.getByTestId('mcp-edit-permission-group-notification');
        await expect(editAll).toBeVisible();
        await expect(editNotificationGroup).toBeVisible();
        await expect(dialog.getByTestId('mcp-edit-permission-summary')).toHaveText(
            `${searchIds.length} von ${allIds.length} Berechtigungen · ${catalogToolCount(catalog, searchIds)} von ${allTools} Tools aktiv`,
        );
        // Both forms render the same component; no DOM id may collide.
        const duplicateIds = await main.evaluate(element => {
            const ids = Array.from(element.querySelectorAll('[id]')).map(child => child.id);
            return ids.length - new Set(ids).size;
        });
        expect(duplicateIds).toBe(0);
        await expect(all).toBeVisible();

        await editNotificationGroup.check();
        for (const id of groupUnion) await expect(dialog.getByTestId(`mcp-edit-permission-${id}`)).toBeChecked();
        await expect(dialog.getByTestId('mcp-edit-permission-summary')).toHaveText(
            `${groupUnion.length} von ${allIds.length} Berechtigungen · ${catalogToolCount(catalog, groupUnion)} von ${allTools} Tools aktiv`,
        );
        await dialog.getByRole('button', { name: 'Speichern' }).click();
        await expect(dialog).toHaveCount(0);
        await expect.poll(async () => {
            const tokens = await readTokens(page);
            return [...(tokens.tokens.find(token => token.id === created?.id)?.scopes ?? [])].sort();
        }).toEqual([...groupUnion].sort());
    });
});
