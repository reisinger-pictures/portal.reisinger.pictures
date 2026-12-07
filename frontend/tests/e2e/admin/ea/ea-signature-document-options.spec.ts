import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #249 — the signature dialog's "Beleg" dropdown must distinguish four
 * receipts that all carry the same `original_name`. Four documents are created
 * through the real upload endpoint with distinct bytes and receipt numbers, so
 * the assertion covers the labels the user actually sees.
 *
 * Navigation is SPA-only and all locators are scoped to the <main> landmark
 * (D-10 in features/e2e-test-strategy.md). The dialog is only opened; no
 * signature is written, so no month is locked by this spec. E2E runs in CI only
 * on this host (RAM policy).
 */
test.describe('EAR Signatur — eindeutige Belegoptionen (#249)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openSignatureDialog(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Signatur', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Signatur', exact: true})).toBeVisible({timeout: 30_000});
        await main.getByTestId('ea-signature-open').click();
        const dialog = main.getByTestId('ea-signature-dialog');
        await expect(dialog).toBeVisible();
        return dialog;
    }

    test('vier gleich benannte interne Ausgaben haben vier verschiedene Labels', {tag: ['@regression']}, async ({page}) => {
        const headers = await login(page);
        const suffix = Date.now();
        const receiptNos = [1, 2, 3, 4].map((index) => `EB-E2E-${suffix}-${index}`);

        for (const [index, receiptNo] of receiptNos.entries()) {
            // Upload is idempotent by sha256: unique bytes create four rows.
            const bytes = Buffer.concat([
                Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9WnU6n8AAAAASUVORK5CYII=', 'base64'),
                Buffer.from(`\nnonce-${suffix}-${index}`),
            ]);
            const response = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {name: 'Interne Ausgabe-04-2026.png', mimeType: 'image/png', buffer: bytes},
                    year: '2026',
                    month: '4',
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(response.status());
        }

        const dialog = await openSignatureDialog(page);
        const options = dialog.getByTestId('ea-signature-document-select').locator('option');
        const labels = (await options.allTextContents()).map((label) => label.trim()).filter((label) => label !== '—');

        expect(labels.length).toBeGreaterThanOrEqual(4);
        expect(new Set(labels).size).toBe(labels.length);
        for (const receiptNo of receiptNos) {
            expect(labels.some((label) => label.includes(receiptNo))).toBe(true);
        }
    });
});
