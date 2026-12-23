import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { browserAuthHeaders, browserAuthHeadersFromRequest } from '../../helpers/BrowserAuthHeaders';

/**
 * Issue #345 / VT-10: the staff dialog for invalidating a signer's identity
 * document.
 *
 * The backend gate and the dialog's mandatory-reason validation are covered
 * by `ContractIdentityInvalidationTest` and the Vitest dialog suite; this
 * spec pins the VT-10 UI prevention: a signer without a verified document
 * gets an honest explanation instead of a button that could only fail with
 * the server's 422. It runs in CI only (the portal E2E suites do not run on
 * this host).
 */
test.describe('Contract identity invalidation dialog', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };
    let uniqueSuffix = '';

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('super_admin');
        uniqueSuffix = Math.random().toString(36).substring(2, 10);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('without a valid document the UI explains instead of offering invalidation (VT-10)', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const headers = {
            'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            'Accept': 'application/json',
        };

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Identity invalidation ${uniqueSuffix}</p>`,
                items: [
                    { type: 'item', description: 'Fotoshooting', qty: 1, price: 15000, notes: '' },
                ],
                discounts: [],
                identity_document_required: true,
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const contractId = (await createRes.json()).contract.id as string;
        expect(contractId).toBeTruthy();
        helper.trackContract(contractId);

        const openRes = await request.post(`/api/management/contracts/${contractId}/open`, { headers });
        expect(openRes.ok()).toBeTruthy();
        const joinToken = ((await openRes.json()).join_link as string).split('/contracts/join/')[1];
        expect(joinToken).toBeTruthy();

        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Anna Model', email: `anna-${uniqueSuffix}@example.com`, roles: ['Model'] },
            headers: { Accept: 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(joinRes.ok()).toBeTruthy();

        await page.goto(`/admin-contracts?contract=${contractId}`);
        const main = page.getByRole('main');
        // The contract also carries the implicit studio (photographer) party and
        // the derived billing-recipient card, so everything is scoped to Anna's
        // signer row instead of an unscoped text match.
        const annaRow = main.getByRole('row').filter({ hasText: 'Anna Model' });
        await expect(annaRow).toBeVisible({ timeout: 20000 });
        await expect(annaRow.getByTestId('identity-status')).toHaveText('Kein gültiger Nachweis');

        // VT-10: no verified document → no offer. The explanation replaces
        // the button; the server stays authoritative for race cases (Vitest
        // pins the dialog, its validation and the verbatim server error).
        await expect(annaRow.getByTestId('identity-invalidate-unavailable')).toHaveText('Kein gültiges Ausweisdokument vorhanden');
        await expect(annaRow.getByTestId('identity-invalidate-button')).toHaveCount(0);
        await expect(main.getByRole('dialog')).toHaveCount(0);
        await expect(annaRow.getByTestId('identity-status')).toHaveText('Kein gültiger Nachweis');
    });
});
