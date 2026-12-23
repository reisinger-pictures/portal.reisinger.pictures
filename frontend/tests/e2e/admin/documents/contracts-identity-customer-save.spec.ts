import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { browserAuthHeaders, browserAuthHeadersFromRequest } from '../../helpers/BrowserAuthHeaders';

/**
 * Issue #522: staff saves a verified signer identity document on a CRM
 * customer and must explicitly confirm replacing an existing customer copy.
 *
 * A genuinely verified document needs OCR/Tesseract, so this spec patches the
 * real contract read model (verified status) and stubs the save endpoint,
 * like contracts-identity-upload.spec.ts stubs OCR. The backend rules are
 * covered by ContractSignerCustomerSaveTest, the component states by the
 * Vitest suite. Runs in CI only (the portal E2E suites do not run on this
 * host); all locators are scoped to <main>.
 */
test.describe('Contract identity customer save', () => {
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

    test('saves a verified ID on the signer customer after an explicit replacement confirmation', { tag: ['@feature:id-verification', '@regression'] }, async ({ page, request }) => {
        const auth = new AuthHelper(page);
        await auth.login(testUser.email);

        const headers = {
            Cookie: helper.getAdminToken(), ...browserAuthHeaders(helper.getAdminToken()),
            Accept: 'application/json',
        };

        const createRes = await request.post('/api/management/contracts', {
            data: {
                available_roles: ['Model'],
                allow_multiple_roles_per_signer: false,
                terms_html: `<p>Kundenausweis ${suffix}</p>`,
                items: [],
                discounts: [],
                identity_document_required: true,
            },
            headers,
        });
        expect(createRes.ok()).toBeTruthy();
        const contractId = (await createRes.json()).contract.id as string;
        helper.trackContract(contractId);

        const openRes = await request.post(`/api/management/contracts/${contractId}/open`, { headers });
        expect(openRes.ok()).toBeTruthy();
        const joinToken = ((await openRes.json()).join_link as string).split('/contracts/join/')[1];
        expect(joinToken).toBeTruthy();

        const signerEmail = `anna-${suffix}@example.com`;
        const joinRes = await request.post(`/api/contracts/join/${joinToken}`, {
            data: { name: 'Anna Model', email: signerEmail, roles: ['Model'] },
            headers: { Accept: 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        expect(joinRes.ok()).toBeTruthy();

        // The real contract read model, patched to a verified document (OCR
        // would need Tesseract). The editor reads the list, the post-save
        // refresh reads the single contract, so both are patched.
        const patchSigners = (signers: Array<Record<string, unknown>>) => {
            const customerSigner = signers.find(signer => signer.email === signerEmail);
            if (!customerSigner) throw new Error('customer signer missing from the contract read model');
            customerSigner.identity_document_status = 'verified';
            customerSigner.identity_document_valid = true;
            customerSigner.identity_document_invalidated_at = null;
            customerSigner.party_kind = 'customer';
        };

        await page.route('**/api/management/contracts', async route => {
            if (route.request().method() !== 'GET') {
                await route.continue();
                return;
            }
            const response = await route.fetch();
            const json = await response.json() as Array<{ id: string; signers: Array<Record<string, unknown>> }>;
            const contract = json.find(entry => entry.id === contractId);
            if (!contract) throw new Error('contract missing from the contract list');
            patchSigners(contract.signers);
            await route.fulfill({ response, json });
        });

        await page.route(`**/api/management/contracts/${contractId}`, async route => {
            if (route.request().method() !== 'GET') {
                await route.continue();
                return;
            }
            const response = await route.fetch();
            const json = await response.json() as { contract: { signers: Array<Record<string, unknown>> } };
            patchSigners(json.contract.signers);
            await route.fulfill({ response, json });
        });

        let saveCalls = 0;
        await page.route(`**/api/management/contracts/${contractId}/signers/*/customer`, async route => {
            saveCalls += 1;
            if (saveCalls === 1) {
                await route.fulfill({
                    status: 422,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        error: 'Für diesen Kunden ist bereits ein Ausweisdokument gespeichert.',
                        reason: 'confirmation_required',
                        confirmation: 'replace_identity_document',
                        existing_document: {
                            customer_id: 'customer-1',
                            sha256: 'abc123',
                            uploaded_at: '2026-01-02T00:00:00Z',
                        },
                    }),
                });
                return;
            }

            const payload = route.request().postDataJSON() as { replace_identity_document?: boolean };
            expect(payload.replace_identity_document).toBe(true);
            await route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify({
                    success: true,
                    signer_id: 'signer-1',
                    customer: { id: 'customer-1', name: 'Anna Model', email: signerEmail },
                    created: false,
                    duplicate_warning: null,
                    document: { id: 1, checked_at: null },
                }),
            });
        });

        await page.goto(`/admin-contracts?contract=${contractId}`);
        const main = page.getByRole('main');
        const annaRow = main.getByRole('row').filter({ hasText: 'Anna Model' });
        await expect(annaRow).toBeVisible({ timeout: 20000 });

        // Only the customer party gets the panel; the studio party never does.
        await expect(main.getByTestId(/^customer-save-checkbox-/)).toHaveCount(1);
        await annaRow.getByTestId(/^customer-save-checkbox-/).check();
        await annaRow.getByTestId(/^customer-save-submit-/).click();

        const replace = annaRow.getByTestId(/^customer-save-replace-(?!confirm-)/);
        await expect(replace).toContainText('SHA-256: abc123');
        const submit = annaRow.getByTestId(/^customer-save-submit-/);
        await expect(submit).toBeDisabled();
        await annaRow.getByTestId(/^customer-save-replace-confirm-/).check();
        await expect(submit).toBeEnabled();
        await submit.click();

        await expect(annaRow.getByTestId(/^customer-save-success-/))
            .toContainText('Ausweis beim Kunden gespeichert');
    });
});
