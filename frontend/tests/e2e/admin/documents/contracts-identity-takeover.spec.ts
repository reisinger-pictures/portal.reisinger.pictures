import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { browserAuthHeaders } from '../../helpers/BrowserAuthHeaders';

/**
 * Issue #351: staff picks a customer identity document as the explicit source
 * for a contract, and the editor persists that choice. The OCR takeover itself
 * is covered by deterministic backend tests; this spec pins the German UI
 * contract without depending on Tesseract. It runs in CI only (the portal E2E
 * suites do not run on this host). All locators are scoped to <main>.
 */
test.describe('Contract identity document takeover source', () => {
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

    test('source selection is saved, displayed and removable', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email, testUser.password);

        const headers = {
            Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            Accept: 'application/json',
        };

        const customerRes = await request.post('/api/management/customers', {
            data: {
                name: `Anna Modell-${suffix}`,
                email: `anna-${suffix}@example.com`,
                birthdate: '1995-05-15',
            },
            headers,
        });
        expect(customerRes.ok()).toBeTruthy();
        const { customer } = await customerRes.json() as { customer: { id: string } };
        helper.trackCustomer(customer.id);

        // A tiny 1x1 PNG; the encrypted path must never surface in the UI.
        const png = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
            'base64',
        );
        const uploadRes = await request.post(
            `/api/management/customers/${customer.id}/identity-document`,
            { multipart: { document: { name: 'ausweis.png', mimeType: 'image/png', buffer: png } }, headers },
        );
        expect(uploadRes.ok()).toBeTruthy();
        expect((await uploadRes.json()).customer.has_identity_document).toBe(true);

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Ausweisübernahme ${suffix}</p>`,
                // A real item: the editor cannot save an empty placeholder
                // description (ConvertEmptyStringsToNull → `string` 422).
                items: [{ type: 'item', description: `Ausweisübernahme ${suffix}`, qty: 1, price: 10000, notes: '' }],
                discounts: [],
                identity_document_required: true,
                identity_document_source_customer_id: customer.id,
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const { contract } = await createRes.json() as { contract: { id: string } };
        helper.trackContract(contract.id);

        await page.goto(`/admin-contracts?contract=${contract.id}`);
        const main = page.getByRole('main');
        await expect(main.getByText('Vertrag bearbeiten')).toBeVisible({ timeout: 20000 });
        await expect(main.getByTestId('identity-document-required')).toBeChecked();
        await expect(main.getByTestId('identity-document-source')).toContainText(`Anna Modell-${suffix}`);
        await expect(main.getByTestId('identity-document-source')).toContainText('Ausweisdokument hinterlegt');
        expect(await main.textContent()).not.toContain('model-age-proofs');

        await main.getByTestId('identity-document-source-clear').click();
        // The AutocompleteInput is a labelled combobox, not a button.
        await expect(main.getByTestId('identity-document-source')).toHaveCount(0);
        await expect(main.getByText('Kunde oder Modell suchen')).toBeVisible();
        // Wait for the actual save before reloading: `page.reload()` is not
        // ordered against an in-flight fetch, which makes an unchecked save
        // a race rather than a product behaviour.
        const saved = page.waitForResponse(response =>
            response.url().includes(`/api/management/contracts/${contract.id}`)
            && response.request().method() === 'PUT',
        );
        await main.getByRole('button', { name: /Entwurf speichern/ }).click();
        const saveResponse = await saved;
        expect(saveResponse.ok()).toBeTruthy();
        expect((await saveResponse.json()).contract.identity_document_source).toBeNull();

        await page.reload();
        const reloaded = page.getByRole('main');
        await expect(reloaded.getByTestId('identity-document-required')).toBeChecked();
        await expect(reloaded.getByTestId('identity-document-source')).toHaveCount(0);
    });
});
