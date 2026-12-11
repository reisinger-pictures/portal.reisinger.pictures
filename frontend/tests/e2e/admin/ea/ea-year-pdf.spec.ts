import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Jahresbericht (#205): derselbe Weg wie die Monatsberichte — unsigniertes
 * PDF erstellen, extern signieren (Test-Route), mit Inhaltsprüfung wieder
 * einliefern und die signierte Fassung herunterladen.
 *
 * Navigation is SPA-only (sidebar + tabs). All views are scoped to <main>
 * (D-10 in features/e2e-test-strategy.md). No `page.goto`, no `force`.
 */
test.describe('EAR Belege — Jahresbericht als PDF', {lock: 'ea-number-series-2026'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openBelege(page: Page) {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible({ timeout: 20_000 });
        // #264: the annual correction carries no month and only appears in the
        // year-wide document list.
        await main.getByTestId('ea-documents-scope-switch').getByRole('checkbox').check();
        return main;
    }

    /** Row derived from the stable download anchor, which survives the re-render. */
    function correctionRow(main: Locator, documentId: number): Locator {
        const openLink = main.locator(`a[href="/api/management/ea/documents/${documentId}/download"]`);
        return openLink.locator('xpath=ancestor::tr');
    }

    test('Jahresbericht erstellen, extern signieren und signiertes PDF herunterladen', { tag: ['@feature:ea-year-pdf'] }, async ({ page }) => {
        const main = await openBelege(page);
        await expect(main.getByText('Korrektur-PDF', { exact: true })).toBeVisible();

        const created = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes('/api/management/ea/documents/corrections'));
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Jahresbericht' });
        // Center before click (see ea-signature-upload.spec.ts
        // clickCorrectionCreate): Playwright's minimal scroll aligns the
        // button at the viewport edge on 390 px and the hit test lands on
        // the preceding month field instead (CI 48744236823).
        const createButton = main.getByRole('button', { name: 'Korrektur-PDF erstellen' });
        await createButton.evaluate((element) => {
            element.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
        await createButton.click();
        const response = await created;
        expect(response.status()).toBe(201);
        const body = await response.json() as { document: { id: number; status: string; month: number | null } };
        expect(body.document.status).toBe('unsigned');
        expect(body.document.month).toBeNull();
        const documentId = body.document.id;

        const downloadLink = main.getByRole('link', { name: 'Unsigniertes Korrektur-PDF herunterladen' });
        await expect(downloadLink).toHaveAttribute('href', `/api/management/ea/documents/${documentId}/download`);

        const row = correctionRow(main, documentId);
        const uploadCard = main.getByTestId(`ea-signed-upload-card-${documentId}`);
        const signedInput = uploadCard.getByLabel(/Signiertes PDF hochladen für/);
        await expect(row.getByText('Unsigniert', { exact: true })).toBeVisible();
        await expect(signedInput).toHaveCount(1);

        // D-84: the test-only route signs the exact portal bytes; production
        // has no endpoint that can produce such a signature.
        const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'XSRF-TOKEN');
        const signedResponse = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {
            headers: {
                Origin: 'http://localhost:4321',
                ...(csrf ? {'X-XSRF-TOKEN': decodeURIComponent(csrf.value)} : {}),
            },
        });
        expect(signedResponse.status()).toBe(200);
        const signed = await signedResponse.body();

        const uploaded = page.waitForResponse((uploadResponse) =>
            uploadResponse.request().method() === 'POST'
            && uploadResponse.url().includes(`/api/management/ea/documents/${documentId}/signed`));
        await signedInput.setInputFiles({
            name: 'signiert.pdf',
            mimeType: 'application/pdf',
            buffer: signed,
        });
        expect((await uploaded).status()).toBe(200);

        const signedLink = row.getByRole('link', { name: 'Signiertes PDF herunterladen' });
        await expect(signedLink).toBeVisible();
        await expect(signedLink).toHaveAttribute('href', `/api/management/ea/documents/${documentId}/signed/download`);
    });
});
