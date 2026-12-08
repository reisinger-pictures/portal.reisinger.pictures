import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { browserAuthHeaders, browserAuthHeadersFromRequest } from '../../helpers/BrowserAuthHeaders';

/**
 * Issue #345: the staff dialog for invalidating a signer's identity document.
 *
 * The backend gate is covered by `ContractIdentityInvalidationTest`; this spec
 * pins the German UI contract without OCR: a signer without a verified
 * document makes the server answer with its verbatim 422, and the dialog must
 * show that error instead of a success state. It runs in CI only (the portal
 * E2E suites do not run on this host).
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

    test('mandatory reason and German server error are shown verbatim', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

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
        await expect(main.getByText('Anna Model')).toBeVisible({ timeout: 20000 });
        await expect(main.getByTestId('identity-status')).toHaveText('Kein gültiger Nachweis');

        await main.getByTestId('identity-invalidate-button').click();
        const dialog = main.getByRole('dialog', { name: 'Ausweis für ungültig erklären' });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('denselben persönlichen Link');
        await expect(dialog).toContainText('48 Stunden');

        // Mandatory reason is enforced before any request.
        await dialog.getByTestId('identity-invalidation-confirm').click();
        await expect(dialog.getByTestId('identity-invalidation-error')).toHaveText('Bitte wählen Sie einen Grund aus.');

        await dialog.getByTestId('identity-invalidation-reason').selectOption('document_incorrect');
        await dialog.getByTestId('identity-invalidation-text').fill('kurz');
        await dialog.getByTestId('identity-invalidation-confirm').click();
        await expect(dialog.getByTestId('identity-invalidation-error')).toHaveText('Die Begründung muss mindestens 10 Zeichen lang sein.');

        // The server remains authoritative: without a verified document the
        // invalidation is refused with its German 422, shown verbatim.
        await dialog.getByTestId('identity-invalidation-text').fill('Der Name auf dem Ausweis ist nicht lesbar.');
        await dialog.getByTestId('identity-invalidation-confirm').click();
        await expect(dialog.getByTestId('identity-invalidation-error')).toHaveText('Für diesen Unterzeichner liegt kein gültiges Ausweisdokument vor.');

        await dialog.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(dialog).not.toBeVisible();
        await expect(main.getByTestId('identity-status')).toHaveText('Kein gültiger Nachweis');
    });
});
