import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

test.describe('Contract preview before sending', () => {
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

    test('Vorschau speichert den Entwurf und öffnet die Kundensicht schreibgeschützt', { tag: ['@feature:admin:contracts'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const headers = {
            'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            'Accept': 'application/json',
        };
        const createRes = await request.post('/api/management/contracts', {
            data: {
                terms_html: `<p>Vorschau-Ausgangstext ${uniqueSuffix}</p>`,
                items: [
                    { type: 'item', description: 'Fotoshooting', qty: 1, price: 15000, notes: '' },
                ],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const contractId = (await createRes.json()).contract.id as string;
        expect(contractId).toBeTruthy();
        helper.trackContract(contractId);

        await page.goto(`/admin-contracts?contract=${contractId}`);
        await expect(page.getByText('Vertrag bearbeiten')).toBeVisible({ timeout: 20000 });

        // Change the contract text in the editor: the preview must show the
        // SAVED draft, so this marker proves the save-before-open order.
        const marker = `Vorschau-Marker ${uniqueSuffix}`;
        const editor = page.locator('.ProseMirror').first();
        await editor.click();
        await editor.fill(marker);

        const [previewPage] = await Promise.all([
            page.context().waitForEvent('page'),
            page.getByRole('button', { name: 'Vorschau', exact: true }).click(),
        ]);

        await expect(previewPage).toHaveURL(new RegExp(`/admin-contracts/preview/${contractId}`), { timeout: 20000 });
        const main = previewPage.getByRole('main');
        await expect(main.getByTestId('contract-preview-banner')).toBeVisible({ timeout: 20000 });
        await expect(main.getByText(marker)).toBeVisible();

        // Read-only: no consent checkbox, no signing button, no withdrawal action.
        await expect(main.getByTestId('contract-preview-readonly')).toBeVisible();
        await expect(main.getByRole('checkbox')).toHaveCount(0);
        await expect(main.getByRole('button', { name: /Zahlungspflichtig abschließen|Verbindlich unterschreiben/ })).toHaveCount(0);
        await expect(main.getByTestId('contract-withdrawal')).toHaveCount(0);
    });
});
