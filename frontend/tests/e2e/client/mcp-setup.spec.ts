import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * #536: deep-linkable MCP setup/connect page (`/mcp?setup=1`).
 *
 * Covers create, masked copy blocks (URL, CLI login command, client config),
 * explicit audited reveal and scope changes without secret rotation. All
 * locators are scoped to `<main>`. The one `page.goto('/mcp?setup=1&token=…')`
 * is the documented setup-deep-link exception in frontend/AGENTS.md: it proves
 * the exact CLI-printed deep link with a preselected active token id.
 *
 * No full E2E run on this host — the suite is executed in CI.
 */

interface McpTokenResponse {
    tokens: Array<{
        id: string;
        name: string;
        scopes: string[];
        revoked_at: string | null;
        secret_available: boolean;
    }>;
}

const uniqueName = (): string => `E2E Setup ${Math.random().toString(36).substring(2, 10)}`;

async function readTokens(page: import('@playwright/test').Page): Promise<McpTokenResponse> {
    const response = await page.request.get('/api/mcp/tokens', {
        headers: { Accept: 'application/json' },
    });
    expect(response.ok()).toBe(true);
    return await response.json() as McpTokenResponse;
}

test.describe('MCP setup and connect page', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('create a token and copy URL, CLI command and MCP client configuration', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        await new AuthHelper(page).login(user.email);
        await new SidebarHelper(page).navigateTo('MCP-Einrichtung');

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'MCP-Einrichtung', level: 1 })).toBeVisible();
        await expect(main.getByRole('link', { name: 'Zugänge verwalten' })).toHaveAttribute('href', '/mcp');
        await expect(page).toHaveURL(/\/mcp\?setup=1/);

        const tokenName = uniqueName();
        await main.getByTestId('mcp-setup-name').fill(tokenName);
        await main.getByTestId('mcp-setup-ttl').selectOption('30');
        await main.getByTestId('mcp-setup-permission-search.read').check();
        await main.getByTestId('mcp-setup-create').click();

        const copySection = main.getByTestId('mcp-setup-copy-section');
        await expect(copySection).toBeVisible();
        await expect(copySection.getByText(/wie ein Passwort zu behandeln/)).toBeVisible();

        const urlInput = main.getByTestId('mcp-setup-url');
        await expect(urlInput).toHaveAttribute('type', 'password');
        const secretUrl = await urlInput.inputValue();
        expect(secretUrl).toContain('/api/mcp/');
        expect(secretUrl.length).toBeGreaterThan(40);
        expect(page.url()).not.toContain(secretUrl.split('/api/mcp/')[1] ?? '');

        const cliCommand = `portal-mcp login --url '${secretUrl}'`;
        await expect(main.getByTestId('mcp-setup-cli-command')).toHaveValue(cliCommand);
        await expect(main.getByTestId('mcp-setup-client-config-url')).toHaveValue(
            JSON.stringify({ type: 'remote', url: secretUrl }),
        );
        await expect(main.getByTestId('mcp-setup-client-config-bearer')).toHaveValue(
            JSON.stringify({
                type: 'remote',
                url: `${new URL(secretUrl).origin}/api/mcp`,
                headers: { Authorization: `Bearer ${secretUrl.split('/api/mcp/')[1]}` },
            }),
        );
        await expect(copySection).toContainText(`${new URL(secretUrl).origin}/api/mcp' --secret-stdin`);

        await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
        const readClipboard = () => page.evaluate(() => navigator.clipboard.readText());
        await copySection.getByRole('button', { name: 'MCP-URL kopieren' }).click();
        await expect.poll(readClipboard).toBe(secretUrl);
        await expect(copySection.getByText('MCP-URL kopiert')).toBeVisible();

        await copySection.getByRole('button', { name: 'CLI-Befehl kopieren' }).click();
        await expect.poll(readClipboard).toBe(cliCommand);

        await copySection.getByRole('button', { name: 'Client-Konfiguration kopieren' }).click();
        await expect.poll(readClipboard).toBe(
            JSON.stringify({ type: 'remote', url: secretUrl }),
        );

        await copySection.getByRole('button', { name: 'Bearer-Konfiguration kopieren' }).click();
        await expect.poll(readClipboard).toBe(
            JSON.stringify({
                type: 'remote',
                url: `${new URL(secretUrl).origin}/api/mcp`,
                headers: { Authorization: `Bearer ${secretUrl.split('/api/mcp/')[1]}` },
            }),
        );

        // The local reveal toggle switches the input from masked to plain text.
        await copySection.getByRole('button', { name: 'Wert anzeigen' }).first().click();
        await expect(urlInput).toHaveAttribute('type', 'text');
    });

    test('preselect via ?token=, audited reveal and scope change without rotating the secret', { tag: ['@feature:mcp'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        await new AuthHelper(page).login(user.email);
        await new SidebarHelper(page).navigateTo('MCP-Einrichtung');

        const main = page.getByRole('main');
        const tokenName = uniqueName();
        await main.getByTestId('mcp-setup-name').fill(tokenName);
        await main.getByTestId('mcp-setup-permission-search.read').check();
        await main.getByTestId('mcp-setup-create').click();
        await expect(main.getByTestId('mcp-setup-copy-section')).toBeVisible();

        const created = (await readTokens(page)).tokens.find(token => token.name === tokenName);
        expect(created).toBeDefined();
        expect(created?.scopes).toEqual(['search.read']);
        expect(created?.secret_available).toBe(true);
        const tokenId = created?.id ?? '';

        // Setup deep-link exception: navigate to the exact link printed by
        // `portal-mcp setup` with an active token id (never a secret).
        await page.goto(`/mcp?setup=1&token=${encodeURIComponent(tokenId)}`);
        await expect(main.getByTestId('mcp-setup-token-select')).toHaveValue(tokenId);
        await main.getByTestId('mcp-setup-reveal').click();

        const urlBefore = main.getByTestId('mcp-setup-url');
        await expect(urlBefore).toBeVisible();
        await expect(urlBefore).toHaveAttribute('type', 'password');
        const secretUrlBefore = await urlBefore.inputValue();
        expect(secretUrlBefore).toContain('/api/mcp/');
        expect(page.url()).not.toContain(secretUrlBefore.split('/api/mcp/')[1] ?? '');

        await main.getByTestId('mcp-setup-scopes-permission-search.read').uncheck();
        await main.getByTestId('mcp-setup-scopes-permission-notification.read').check();
        await main.getByTestId('mcp-setup-save-scopes').click();

        const notice = main.getByTestId('mcp-setup-scope-notice');
        await expect(notice).toHaveAttribute('role', 'status');
        await expect(notice).toContainText('Die MCP-URL bleibt unverändert und gültig');
        await expect(notice).toContainText('bestehende Verbindungen funktionieren');

        const updated = (await readTokens(page)).tokens.find(token => token.id === tokenId);
        expect(updated?.scopes).toEqual(['notification.read']);
        expect(updated?.secret_available).toBe(true);

        // Reveal again through the audited POST: identical URL proves no rotation.
        await main.getByTestId('mcp-setup-reveal').click();
        await expect.poll(async () => main.getByTestId('mcp-setup-url').inputValue()).toBe(secretUrlBefore);
    });
});
