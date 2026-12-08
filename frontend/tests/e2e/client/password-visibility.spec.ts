import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * Issue #358: every password field has a show/hide toggle. This exercises the
 * reusable component on the MCP secret URL fields, which render inside <main>
 * like the other password views (D-10). The unit test covers the state machine
 * itself; here the contract is checked through the real create/reveal flow,
 * where a revealed secret must never survive dismissal.
 */

const uniqueName = (): string => `E2E Sichtbarkeit ${Math.random().toString(36).substring(2, 10)}`;

async function openMcpPage(page: Page, email: string, password: string) {
    await new AuthHelper(page).login(email, password);
    await new SidebarHelper(page).navigateTo('MCP-Zugänge');
    return page.getByRole('main');
}

test.describe('Password visibility toggle', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('reveals and hides the secret, and resets on dismissal', { tag: ['@feature:password-visibility', '@smoke'] }, async ({ page }) => {
        const user = await helper.createIsolatedUser('client');
        const tokenName = uniqueName();
        const main = await openMcpPage(page, user.email, user.password);

        await main.getByLabel('Name des Zugangs').fill(tokenName);
        await main.getByTestId('mcp-permission-search.read').check();
        await main.getByRole('button', { name: 'Zugang erstellen' }).click();

        const secret = main.getByTestId('mcp-secret-url');
        await expect(secret).toBeVisible();
        await expect(secret).toHaveAttribute('type', 'password');
        const toggle = main.getByRole('button', { name: 'Passwort anzeigen' });
        await expect(toggle).toHaveAttribute('aria-pressed', 'false');

        await toggle.click();
        await expect(secret).toHaveAttribute('type', 'text');
        await expect(toggle).toHaveAttribute('aria-pressed', 'true');
        await expect(toggle).toHaveAttribute('title', 'Passwort verbergen');

        // The accessible name stays stable ("Passwort anzeigen"); only the title
        // changes while visible, so keep clicking the same toggle to hide again.
        await toggle.click();
        await expect(secret).toHaveAttribute('type', 'password');

        // Dismissing the one-time card removes the revealed field entirely.
        await main.getByRole('button', { name: 'Verstanden, ausblenden' }).click();
        await expect(main.getByTestId('mcp-secret-url')).toHaveCount(0);

        // The audited reveal dialog is also inside <main> and starts hidden,
        // even though the same secret was shown a moment ago (D-10).
        const row = main.getByTestId('mcp-token-row').filter({ hasText: tokenName });
        await row.getByRole('button', { name: `URL von ${tokenName} anzeigen` }).click();
        const dialog = main.getByRole('dialog');
        const revealed = dialog.getByTestId('mcp-revealed-url');
        await expect(revealed).toHaveAttribute('type', 'password');
        await dialog.getByRole('button', { name: 'Passwort anzeigen' }).click();
        await expect(revealed).toHaveAttribute('type', 'text');
        await dialog.getByRole('button', { name: 'Fertig' }).click();
        await expect(main.getByRole('dialog')).toHaveCount(0);
    });
});
