import { test, expect } from '@playwright/test';

test.describe('SSO-Anmeldefehler (G)', () => {
    // IdP outage: the backend redirects back to the login page with a fixed
    // code instead of an IdP-provided text. The message must name the cause,
    // and the portal must stay usable - an outage never ends existing sessions.
    test('names the unreachable identity provider on the login page', { tag: ['@feature:sso'] }, async ({ page }) => {
        await page.goto('/?sso_error=discovery_failed');

        const sidebar = page.getByRole('complementary');
        await expect(sidebar.locator('#sidebar-sso-error')).toHaveText(
            'Die Anmeldung ist derzeit nicht möglich: Der Identity-Provider ist nicht erreichbar. Bitte versuche es später erneut.',
            { timeout: 10000 },
        );
        // The portal itself keeps rendering: only a new login is impossible.
        await expect(page.getByRole('main')).toBeVisible();
    });
});
