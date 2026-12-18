import {test, expect} from '@playwright/test';
import {AuthHelper} from '../helpers/AuthHelper';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';

// E2E-01 §3 (Berechtigungs-Grenzen / IDOR) + §5 (Accessibility-Stichprobe).
// /cart intentionally renders CartLoginPrompt for guests; other protected routes
// follow `ProtectedRoute` to the home page.

// Geschützte Routen quer durch alle Roll-Tiers (Client / Photographer / Admin / Super-Admin).
const PROTECTED_ROUTES = [
    '/cart',
    '/orders',
    '/profile',
    '/galleries',
    '/settings',
    '/admin-orders',
    '/admin-products',
    '/my-payouts',
];

test.describe('Route Guards & IDOR Boundaries', () => {
    test.describe('Unauthenticated access is redirected to home', () => {
        for (const route of PROTECTED_ROUTES) {
            const tags = route === PROTECTED_ROUTES[0] ? ['@smoke', '@feature:auth'] : ['@regression', '@feature:auth'];
            test(`Unauthenticated user gets the guest fallback from ${route}`, { tag: tags }, async ({page}) => {
                await page.context().clearCookies();
                await page.goto(route);

                if (route === '/cart') {
                    await expect(page).toHaveURL(/localhost:4321\/cart$/);
                    await expect(page.getByRole('main').getByRole('heading', { name: 'Warenkorb' })).toBeVisible();
                    await expect(page.getByText('Für den Zugriff auf den Warenkorb müssen Sie sich anmelden.'))
                        .toBeVisible();
                } else {
                    // ProtectedRoute → <Navigate to="/" replace/>
                    await expect(page).toHaveURL(/localhost:4321\/?$/);

                    // Anonymous-Home-Oberfläche sichtbar (globale Suche im Header).
                    await expect(page.locator('input[placeholder="Suche in allen Galerien..."]'))
                        .toBeVisible({timeout: 10000});
                }
            });
        }
    });

    test.describe('Authenticated non-admin (IDOR boundary)', () => {
        let helper: E2ESessionHelper;
        let clientUser = {email: '', password: '', id: ''};

        test.beforeEach(async ({request}) => {
            helper = new E2ESessionHelper(request);
            clientUser = await helper.createIsolatedUser('client');
        });

        test.afterEach(async () => {
            if (helper) await helper.teardown();
        });

        test('Client opening an admin route directly sees client dashboard, not admin data', { tag: ['@smoke', '@feature:auth'] }, async ({page}) => {
            const auth = new AuthHelper(page);
            await auth.login(clientUser.email, clientUser.password);

            // Direkte URL auf eine Admin-Route (IDOR-Versuch).
            await page.goto('/admin-orders');

            // ProtectedDashboard-Rollen-Weiche: Client erhält ClientDashboard, nie ManagementDashboard.
            // → Admin-Bestelldaten werden weder gefetcht noch gerendert.
            await expect(page.locator('h1', {hasText: 'Bestellungen & Anfragen'})).toHaveCount(0);
            await expect(page.getByRole('heading', {name: /^Willkommen zurück/})).toBeVisible({timeout: 15000});
            await expect(page.getByText('Aktuell sind keine privaten Galerien für dich freigeschaltet.').first()).toBeVisible();
        });

        test('Login button has an accessible name (a11y spot-check, E2E-01 §5)', { tag: ['@smoke', '@feature:auth'] }, async ({page}) => {
            await page.context().clearCookies();
            await page.goto('/');

            const loginHeading = page.getByRole('heading', {name: 'Anmelden'}).first();
            await expect(loginHeading).toBeVisible({timeout: 10000});
            await expect(loginHeading).toHaveAccessibleName('Anmelden');
        });
    });

    test('Trailing-slash management routes render their canonical dashboard views', { tag: ['@regression', '@feature:auth'] }, async ({page, request}) => {
        const helper = new E2ESessionHelper(request);
        const admin = await helper.createIsolatedUser('admin');

        try {
            const auth = new AuthHelper(page);
            await auth.login(admin.email, admin.password);

            await page.goto('/galleries/');
            await expect(page).toHaveURL(/\/galleries$/);
            await expect(page.getByRole('main').getByRole('heading', {name: 'Galerien', exact: true})).toBeVisible({timeout: 15000});

            await page.goto('/admin-orders/');
            await expect(page).toHaveURL(/\/admin-orders$/);
            await expect(page.getByRole('main').getByRole('heading', {name: 'Bestellungen & Anfragen', exact: true})).toBeVisible({timeout: 15000});
        } finally {
            await helper.teardown();
        }
    });
});
