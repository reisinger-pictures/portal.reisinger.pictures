import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * Side-effect-free management contract preview: the "PDF-Vorschau" button fetches
 * the inline PDF from the real backend endpoint and opens the returned blob in
 * a new tab, without changing the contract's status or persisted state.
 */
test.describe('Management contract PDF preview', () => {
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

    test('Vorschau opens the inline PDF from the preview endpoint without side effects', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const headers = {
            'Cookie': helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            'Accept': 'application/json',
        };

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Vorschau-Vertrag ${uniqueSuffix}</p>`,
                items: [{ type: 'item', description: 'Fotoshooting', qty: 1, price: 10000, notes: '' }],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const contractId = (await createRes.json()).contract.id as string;
        helper.trackContract(contractId);

        const beforeRes = await request.get(`/api/management/contracts/${contractId}`, { headers });
        expect(beforeRes.ok()).toBeTruthy();
        const before = (await beforeRes.json()).contract as { status: string; updated_at: string; content_version: number };

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(testUser.email);
        await sidebar.navigateTo('Verträge');

        const main = page.getByRole('main');
        await main.getByTestId(`contract-row-${contractId}`).click();
        await expect(main.getByText('Vertrag bearbeiten')).toBeVisible();

        const previewButton = main.getByTestId('contract-pdf-preview');
        await expect(previewButton).toHaveText('PDF-Vorschau');
        await expect(previewButton).toHaveClass(/min-h-11/);

        const [popup, response] = await Promise.all([
            page.waitForEvent('popup'),
            page.waitForResponse(res =>
                res.request().method() === 'GET'
                && new URL(res.url()).pathname === `/api/management/contracts/${contractId}/preview-pdf`,
            ),
            previewButton.click(),
        ]);

        expect(response.status()).toBe(200);
        expect(response.headers()['content-type'] ?? '').toContain('application/pdf');
        expect(response.headers()['content-disposition'] ?? '').toContain('inline');
        expect(response.headers()['content-disposition'] ?? '').toContain(`Vorschau-Vertrag_${contractId}.pdf`);
        expect(response.headers()['cache-control'] ?? '').toContain('no-store');
        expect((await response.body()).subarray(0, 5).toString('utf8')).toBe('%PDF-');
        // The click opened the pre-created tab and the inline PDF response was
        // delivered; headless Chromium has no PDF viewer, so asserting the
        // popup's blob navigation or download would be browser-dependent.
        expect(popup.isClosed()).toBe(false);
        await popup.close().catch(() => {});

        const afterRes = await request.get(`/api/management/contracts/${contractId}`, { headers });
        expect(afterRes.ok()).toBeTruthy();
        const after = (await afterRes.json()).contract as { status: string; updated_at: string; content_version: number };
        expect(after.status).toBe(before.status);
        expect(after.updated_at).toBe(before.updated_at);
        expect(after.content_version).toBe(before.content_version);
    });
});
