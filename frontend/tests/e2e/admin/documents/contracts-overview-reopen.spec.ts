import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * #531: the contract management entry point is an overview with useful columns
 * and row actions; creation, editing and the read-only detail view live on
 * separate routes. All UI locators are scoped to <main>; the global confirm
 * dialog and toast are addressed through their own role/class landmarks.
 */
test.describe('Contract overview, reopen and read-only view (#531)', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };
    let suffix = '';

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        testUser = await helper.createIsolatedUser('super_admin');
        suffix = Math.random().toString(36).substring(2, 10);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('overview shows title/customer/sum, reopens a closed contract and the read-only view offers link and resend',
        { tag: ['@feature:admin:contracts'] },
        async ({ page, request, context }) => {
            const cookie = await helper.loginAs(testUser.email);
            const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
            const customerName = `E2E Kundin ${suffix}`;
            const customerEmail = `e2e-kundin-${suffix}@example.com`;
            const title = `Herbstshooting ${suffix}`;

            const customerRes = await request.post('/api/management/customers', {
                data: { name: customerName, email: customerEmail },
                headers,
            });
            expect(customerRes.ok()).toBeTruthy();
            const { customer } = await customerRes.json() as { customer: { id: string } };
            helper.trackCustomer(customer.id);

            const auth = new AuthHelper(page);
            const main = page.locator('main');
            await auth.login(testUser.email);
            await new SidebarHelper(page).navigateTo('Verträge');

            // Creation happens on its own page now (#531).
            await main.getByRole('link', { name: 'Neuer Vertrag' }).click();
            await expect(page).toHaveURL(/\/admin-contracts\/new$/);
            await expect(main.getByRole('heading', { name: 'Neuen Vertrag erstellen' })).toBeVisible();

            await main.getByTestId('contract-title-input').fill(title);
            await main.locator('.form-control').filter({ hasText: 'Titel / Name' }).locator('input').first()
                .fill(`Fotoshooting ${suffix}`);
            await main.locator('.form-control').filter({ hasText: 'Preis / Stück' }).locator('input').first().fill('250');
            await main.locator('.ProseMirror').first().fill(`Vertragsinhalt ${suffix}`);

            const createResponsePromise = page.waitForResponse(response =>
                response.url().endsWith('/api/management/contracts') && response.request().method() === 'POST');
            await main.getByRole('button', { name: 'Vertrag erstellen' }).click();
            const createResponse = await createResponsePromise;
            expect(createResponse.status()).toBe(201);
            const { contract } = await createResponse.json() as { contract: { id: string } };
            const contractId = contract.id;
            helper.trackContract(contractId);
            await expect(page.locator('.toast')).toContainText('Vertrag wurde erstellt', { timeout: 15000 });
            // Creation navigates to the saved resource so a reload cannot POST twice.
            await expect(page).toHaveURL(new RegExp(`/admin-contracts\\?contract=${contractId}$`));

            // Add an e-mail customer party, then open and close prematurely via
            // API (before the customer signs) so the contract is reopenable.
            const signerRes = await request.post(`/api/management/contracts/${contractId}/signers`, {
                data: { customer_id: customer.id, delivery: 'email', email: customerEmail },
                headers,
            });
            expect(signerRes.ok()).toBeTruthy();
            const { signer } = await signerRes.json() as { signer: { id: string } };

            const openRes = await request.post(`/api/management/contracts/${contractId}/open`, { headers });
            expect(openRes.ok()).toBeTruthy();
            const closeRes = await request.post(`/api/management/contracts/${contractId}/close`, { headers });
            expect(closeRes.ok()).toBeTruthy();

            await main.getByTestId('back-to-overview').click();
            await expect(page).toHaveURL(/\/admin-contracts$/);
            // Signers/open/close were applied via API outside SWR's cache;
            // reload so the overview fetches the fresh list (customer_names/status).
            await page.reload();
            const row = main.getByTestId(`contract-row-${contractId}`);
            await expect(row).toBeVisible();
            await expect(main.getByRole('columnheader', { name: 'Titel', exact: true })).toBeVisible();
            await expect(main.getByRole('columnheader', { name: 'Kunde(n)', exact: true })).toBeVisible();
            await expect(main.getByRole('columnheader', { name: 'Summe', exact: true })).toBeVisible();
            await expect(main.getByRole('columnheader', { name: 'Rollen' })).toHaveCount(0);
            await expect(main.getByTestId(`contract-title-${contractId}`)).toHaveText(title);
            await expect(main.getByTestId(`contract-customers-${contractId}`)).toHaveText(customerName);
            await expect(main.getByTestId(`contract-total-${contractId}`)).toHaveText('250,00 €');
            await expect(row).toContainText('Geschlossen');
            await expect(main.getByTestId(`contract-view-${contractId}`)).toBeVisible();
            await expect(main.getByTestId(`contract-pdf-preview-${contractId}`)).toBeVisible();

            // Reopen through the overview action; the row returns to Entwurf.
            const reopenButton = main.getByTestId(`contract-reopen-${contractId}`);
            await expect(reopenButton).toBeVisible();
            await reopenButton.click();
            const reopenDialog = page.getByRole('dialog');
            await expect(reopenDialog).toBeVisible();
            await reopenDialog.locator('button[type="submit"]').click();
            await expect(page.locator('.toast')).toContainText('Vertrag wurde wieder geöffnet', { timeout: 15000 });
            await expect(row).toContainText('Entwurf');
            await expect(main.getByTestId(`contract-reopen-${contractId}`)).toHaveCount(0);

            // Edit the reopened draft and publish it again.
            await main.getByTestId(`contract-edit-${contractId}`).click();
            await expect(page).toHaveURL(new RegExp(`/admin-contracts\\?contract=${contractId}`));
            await main.getByTestId('contract-title-input').fill(`${title} (neu)`);
            await main.getByRole('button', { name: 'Entwurf speichern' }).click();
            await expect(page.locator('.toast')).toContainText('Vertrag wurde aktualisiert', { timeout: 15000 });
            await main.getByRole('button', { name: 'Vertrag jetzt unterzeichnen' }).click();
            await page.getByRole('dialog').locator('button[type="submit"]').click();
            await expect(page.locator('.toast')).toContainText('Vertrag wurde zur Unterzeichnung geöffnet', { timeout: 15000 });

            // The read-only view is reached from the overview's Ansehen action.
            await main.getByTestId('back-to-overview').click();
            await expect(main.getByTestId(`contract-title-${contractId}`)).toHaveText(`${title} (neu)`);
            await main.getByTestId(`contract-view-${contractId}`).click();
            await expect(page).toHaveURL(new RegExp(`/admin-contracts/view/${contractId}$`));
            const detail = main.getByTestId('contract-detail-view');
            await expect(detail).toBeVisible({ timeout: 15000 });
            await expect(detail.getByTestId(`detail-signer-${signer.id}`)).toContainText('Eingeladen');
            await expect(detail.getByTestId('detail-pdf-preview')).toBeVisible();
            await expect(detail.getByTestId('back-to-overview')).toHaveAttribute('href', '/admin-contracts');

            await context.grantPermissions(['clipboard-read', 'clipboard-write']);
            await detail.getByTestId(`detail-signer-link-${signer.id}`).click();
            const personalLink = detail.getByTestId('detail-personal-link');
            await expect(personalLink).toHaveValue(/\/contracts\/sign\//);
            await detail.getByRole('button', { name: 'Kopieren' }).click();
            expect(await page.evaluate(() => navigator.clipboard.readText()))
                .toBe(await personalLink.inputValue());

            await detail.getByTestId(`detail-signer-resend-${signer.id}`).click();
            await expect(page.locator('.toast')).toContainText('Einladung wurde erneut per E-Mail an', { timeout: 15000 });
        });
});
