import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';

/**
 * D-140 / contract close: MCP prepares the draft, a human executes the close.
 *
 * `page.goto()` is used once and deliberately: the URL parameter *is* the
 * feature under test (the confirmation_url handed out with the draft), so no
 * in-app navigation can reach this state. Every other locator is scoped to
 * <main> or, for the global confirm step, to the role="dialog" landmark.
 */
test.describe('MCP contract_close prefill', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Deep link closes the prefilled contract and completes the close draft', { tag: ['@feature:mcp'] }, async ({ page, request }) => {
        const seedEmail = process.env.ADMIN_EMAIL || 'admin@example.com';
        const seedCookie = await helper.loginAs(seedEmail);
        const seedMeRes = await request.get('/api/auth/me', {
            headers: { Accept: 'application/json', Cookie: seedCookie, ...browserAuthHeaders(seedCookie) },
        });
        const seedIsSuperAdmin = seedMeRes.ok()
            && (await seedMeRes.json() as { is_super_admin?: boolean }).is_super_admin === true;
        // The seed admin is not guaranteed to be a super admin; in that case
        // use a dedicated one so the contract routes are reachable either way.
        const admin = seedIsSuperAdmin
            ? { email: seedEmail }
            : await helper.createIsolatedUser('super_admin');

        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const roleName = `E2E-Close-${suffix}`;

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: [roleName],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>E2E Abschluss ${suffix}</p>`,
                items: [{ type: 'item', description: 'Abschluss', qty: 1, price: 10000, notes: '' }],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { contract } = await createRes.json() as { contract: { id: string } };
        helper.trackContract(contract.id);

        const openRes = await request.post(`/api/management/contracts/${contract.id}/open`, { headers });
        expect(openRes.ok()).toBeTruthy();

        // #510: closing requires an invoice recipient - the first customer
        // party. Link delivery keeps the flow free of invitation mails.
        const customerRes = await request.post('/api/management/customers', {
            data: { name: `E2E Kunde ${suffix}`, email: `e2e-kunde-${suffix}@example.com` },
            headers,
        });
        expect(customerRes.ok()).toBeTruthy();
        const { customer } = await customerRes.json() as { customer: { id: string } };
        helper.trackCustomer(customer.id);

        const signerRes = await request.post(`/api/management/contracts/${contract.id}/signers`, {
            data: { customer_id: customer.id, delivery: 'link' },
            headers,
        });
        expect(signerRes.ok()).toBeTruthy();

        const draftRes = await request.post('/api/management/action-drafts', {
            data: {
                action: 'contract_close',
                payload: { contract_id: contract.id },
                summary: `E2E Vertragsabschluss ${suffix}`,
            },
            headers,
        });
        expect(draftRes.ok()).toBeTruthy();
        const { draft } = await draftRes.json() as { draft: { id: string } };

        const auth = new AuthHelper(page);
        await auth.login(admin.email);
        await page.goto(`/admin-contracts?closeDraft=${draft.id}`);
        await expect(page).toHaveURL(new RegExp(`closeDraft=${draft.id}`));

        const main = page.locator('main');
        await expect(main.getByRole('heading', { name: 'Vertrag bearbeiten' })).toBeVisible();
        // The unique terms_html in the editor proves that the deep link opened
        // this exact contract, not merely some row in the list.
        await expect(main.locator('.ProseMirror').first()).toContainText(`E2E Abschluss ${suffix}`);

        await main.getByRole('button', { name: 'Vertrag schließen' }).click();
        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        // The shell renders both a close (X) button and the submit button with
        // the confirm label, so the accessible name alone is ambiguous. The
        // submit button is the confirmation.
        await dialog.locator('button[type="submit"]').click();

        await expect.poll(async () => {
            const draftRead = await request.get(`/api/management/action-drafts/${draft.id}`, { headers });
            if (!draftRead.ok()) return `http-${draftRead.status()}`;
            return (await draftRead.json() as { draft: { status: string } }).draft.status;
        }, { message: 'Der closeDraft muss nach dem Schließen published sein.' }).toBe('published');

        await expect(page).not.toHaveURL(/closeDraft=/);
    });
});
