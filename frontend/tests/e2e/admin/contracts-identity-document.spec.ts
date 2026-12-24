import { test, expect } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';
import { browserAuthHeaders } from '../helpers/BrowserAuthHeaders';

/**
 * Issue #343: the identity-document switch is a deliberate staff decision.
 * Navigation happens through the UI; every editor locator is scoped to <main>.
 */
test.describe('Contract identity document switch', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Staff sets the switch in the contract form and it survives a reload', { tag: ['@feature:contracts'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                terms_html: `<p>Ausweisdokument ${suffix}</p>`,
                items: [{ type: 'item', description: `Shooting ${suffix}`, qty: 1, price: 10000, notes: '' }],
                discounts: [],
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { contract } = await createRes.json() as { contract: { id: string } };
        helper.trackContract(contract.id);

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(admin.email);
        await sidebar.navigateTo('Verträge');

        const main = page.locator('main');
        // The explicit edit action opens the editor; a row click can open the
        // read-only detail view for closed/cancelled contracts (#531).
        await main.getByTestId(`contract-edit-${contract.id}`).click();
        const checkbox = main.getByTestId('identity-document-required');
        await expect(checkbox).toBeVisible();
        await expect(checkbox).not.toBeChecked();

        await checkbox.check();
        await main.getByRole('button', { name: 'Entwurf speichern' }).click();
        // The toast region is global, outside <main>.
        await expect(page.getByRole('alert').filter({ hasText: 'Vertrag wurde aktualisiert' })).toBeVisible();

        // Reload keeps the editor's ?contract=<id> deep link, so the form
        // opens directly without another click on the overview action (#531).
        await page.reload();
        await expect(page).toHaveURL(new RegExp(`/admin-contracts\\?contract=${contract.id}$`));
        await expect(main.getByTestId('identity-document-required')).toBeChecked();
    });
});

/**
 * Issue #354: an already stored customer identity document is previewed and
 * downloaded only from the admin dialog. Both responses are stubbed so the spec
 * pins the German UI states and the authenticated delivery URLs without
 * depending on Tesseract or a real image. All locators stay inside <main>.
 */
test.describe('Customer identity document preview', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Staff previews and downloads a stored identity document', { tag: ['@feature:id-verification'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const customerName = `Ausweis-Kunde-${suffix}`;

        const createRes = await request.post('/api/management/customers', {
            data: { name: customerName, email: `kunde-${suffix}@example.com` },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { customer } = await createRes.json() as { customer: { id: string } };
        helper.trackCustomer(customer.id);

        await page.route('**/api/management/customers', async route => {
            if (route.request().method() !== 'GET') {
                await route.continue();
                return;
            }
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify([{
                    id: customer.id,
                    name: customerName,
                    email: `kunde-${suffix}@example.com`,
                    has_identity_document: true,
                }]),
            });
        });

        // A real 1x1 PNG: the admin preview renders the bytes as a data URL,
        // so a text placeholder would hit the image's onError and clear it.
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        const delivery = /\/api\/management\/customers\/[^/]+\/identity-document(?:\?|$)/;
        await page.route(delivery, async route => {
            const isDownload = new URL(route.request().url()).searchParams.get('download') === '1';
            await route.fulfill({
                status: 200,
                headers: {
                    'content-type': isDownload ? 'application/pdf' : 'image/png',
                    'content-disposition': `${isDownload ? 'attachment' : 'inline'}; filename="${isDownload ? 'ausweis.pdf' : 'ausweis.png'}"`,
                    'cache-control': 'private, no-store',
                    'x-content-type-options': 'nosniff',
                },
                body: isDownload ? Buffer.from('%PDF-1.4 stubbed') : png,
            });
        });

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(admin.email);
        await sidebar.navigateTo('Kunden (CRM)');

        const main = page.locator('main');
        await main.getByRole('row').filter({ hasText: customerName }).getByTitle('Bearbeiten').click();
        await expect(main.getByTestId('customer-identity-document')).toContainText('Ausweisdokument hinterlegt');

        await main.getByRole('button', { name: 'Ausweis ansehen' }).click();
        const preview = main.getByTestId('customer-identity-preview-image');
        await expect(preview).toBeVisible();
        await expect(preview).toHaveAttribute('src', /^data:image\/png;base64,/);

        const downloadPromise = page.waitForEvent('download');
        await main.getByRole('button', { name: 'Herunterladen' }).click();
        const download = await downloadPromise;
        expect(download.suggestedFilename()).toBe('ausweis.pdf');
    });

    /**
     * KV-01/KV-02 + KV-09: the real browser upload roundtrip through
     * `api.ts` (no stubbed routes) — first upload stores the document, a
     * second selection only replaces it after the explicit confirmation,
     * and cancelling keeps the stored document.
     */
    test('Staff uploads a real identity document and confirms replacement explicitly', { tag: ['@feature:id-verification'] }, async ({ page, request }) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const headers = { Accept: 'application/json', Cookie: cookie, ...browserAuthHeaders(cookie) };
        const suffix = Math.random().toString(36).substring(2, 10);
        const customerName = `Upload-Kunde-${suffix}`;

        const createRes = await request.post('/api/management/customers', {
            data: { name: customerName, email: `upload-${suffix}@example.com` },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { customer } = await createRes.json() as { customer: { id: string } };
        helper.trackCustomer(customer.id);

        // A real 1x1 PNG: the preview renders the bytes as a data URL.
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(admin.email);
        await sidebar.navigateTo('Kunden (CRM)');

        const main = page.locator('main');
        await main.getByRole('row').filter({ hasText: customerName }).getByTitle('Bearbeiten').click();
        await expect(main.getByTestId('customer-identity-document')).toContainText('Kein Ausweisdokument hinterlegt');

        // KV-01: the upload is a real focusable control behind a labelled
        // tap target of at least 44px.
        const uploadInput = main.getByLabel('Ausweis hochladen');
        const labelHeight = await uploadInput.evaluate((el) => el.closest('label')?.getBoundingClientRect().height ?? 0);
        expect(labelHeight).toBeGreaterThanOrEqual(44);

        // First upload reaches the real backend and flips the presence flag.
        await uploadInput.setInputFiles({ name: 'ausweis.png', mimeType: 'image/png', buffer: png });
        await expect(main.getByTestId('customer-identity-document')).toContainText('Ausweisdokument hinterlegt', { timeout: 15000 });

        // KV-02: selecting a replacement file shows the confirmation first;
        // cancelling keeps the stored document untouched.
        await main.getByLabel('Ausweis ersetzen').setInputFiles({ name: 'neuer-ausweis.png', mimeType: 'image/png', buffer: png });
        const confirmation = main.getByTestId('customer-identity-replace-confirm');
        await expect(confirmation).toBeVisible({ timeout: 15000 });
        await expect(confirmation).toContainText('Das bisherige Ausweisdokument wird durch neuer-ausweis.png ersetzt');

        await confirmation.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(confirmation).toHaveCount(0);
        await expect(main.getByTestId('customer-identity-document')).toContainText('Ausweisdokument hinterlegt');

        // Confirming stores the replacement; the stored preview serves it back.
        await main.getByLabel('Ausweis ersetzen').setInputFiles({ name: 'neuer-ausweis.png', mimeType: 'image/png', buffer: png });
        await expect(main.getByTestId('customer-identity-replace-confirm')).toBeVisible({ timeout: 15000 });
        await main.getByTestId('customer-identity-replace-confirm').getByRole('button', { name: 'Ausweis ersetzen' }).click();
        await expect(main.getByTestId('customer-identity-document')).toContainText('Ausweisdokument hinterlegt', { timeout: 15000 });

        await main.getByRole('button', { name: 'Ausweis ansehen' }).click();
        await expect(main.getByTestId('customer-identity-preview-image')).toHaveAttribute('src', /^data:image\/png;base64,/, { timeout: 15000 });
    });
});
