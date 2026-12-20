import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * #484: the Lightroom plugin authenticates with a personal API token. The
 * profile card is the only place a user can create one (the plaintext is shown
 * exactly once) and revoke it again. The API contract itself is covered by
 * backend/tests/Feature/Auth/ApiTokenControllerTest.php; this spec proves the
 * flow the user actually goes through.
 *
 * Locators are scoped to the API-tokens card: the profile page also renders
 * "Dein Name" (ProfileSettingsCard), and Playwright's `name` matches as a
 * case-insensitive substring, so a bare `{ name: 'Name' }` would hit both
 * textboxes and fail strict mode.
 *
 * @feature:auth:api-tokens
 */
test.describe('API tokens on the profile', () => {
    let helper: E2ESessionHelper;

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('creates a token shown once and revokes it', { tag: ['@feature:auth:api-tokens'] }, async ({ page, request }) => {
        helper = new E2ESessionHelper(request);
        const testUser = await helper.createIsolatedUser('client');
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(testUser.email);
        await sidebar.navigateTo('Mein Profil');

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Mein Profil', exact: true })).toBeVisible();

        const tokenCard = main.locator('.card').filter({
            has: page.getByRole('heading', { name: 'API-Tokens', exact: true }),
        });
        await expect(tokenCard).toBeVisible();

        const tokenName = `E2E Token ${Date.now()}`;
        // The required marker appends " *" to the accessible name.
        await tokenCard.getByRole('textbox', { name: /^Name/ }).fill(tokenName);
        await tokenCard.getByRole('button', { name: 'Token erstellen', exact: true }).click();

        // The plaintext exists exactly once, in the show-once alert (the card
        // also has the persistent copy live region with role="status").
        const alert = tokenCard.getByRole('status').filter({ hasText: 'Neuer API-Token' });
        await expect(alert).toBeVisible();
        const plaintext = await alert.locator('code').textContent();
        expect(plaintext).toBeTruthy();
        expect(plaintext).toContain('|');

        await tokenCard.getByRole('button', { name: 'Verstanden, ausblenden', exact: true }).click();
        await expect(tokenCard.getByText(plaintext as string)).toHaveCount(0);

        // The list row remains and can be revoked with a confirmation.
        const row = tokenCard.getByRole('row').filter({ hasText: tokenName });
        await expect(row).toBeVisible();
        await row.getByRole('button', { name: `Token "${tokenName}" widerrufen` }).click();

        const dialog = page.getByRole('dialog', { name: 'API-Token widerrufen?' });
        await dialog.getByRole('button', { name: 'Bestätigen', exact: true }).click();

        await expect(tokenCard.getByRole('row').filter({ hasText: tokenName })).toHaveCount(0);
    });
});
