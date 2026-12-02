import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * FRONTEND-ONLY E2E coverage for the "unsigned PDF → external signing →
 * re-upload with content binding" flow. The backend contract is implemented in
 * parallel; these tests exercise the UI as specified there:
 *   POST /api/management/ea/documents/corrections            → 201 {document}
 *   POST /api/management/ea/documents/{id}/signed            → 200 / 422
 *   GET  /api/management/ea/documents/{id}/signed/download   → PDF bytes
 *
 * Navigation is SPA-only (sidebar + tabs). All views are scoped to <main>
 * (owner decision D-10). This spec was written by inspection: Playwright cannot
 * run on the development host, so its gates belong to CI.
 *
 * Flaky history (CI 45282235119) — file:
 * frontend/tests/e2e/admin/ea/ea-signature-upload.spec.ts
 * - "Korrektur-PDF erstellen, extern signieren und signiertes PDF hochladen"
 * - "fehlgeschlagene Inhaltsprüfung zeigt Fehler und nächsten Schritt"
 *   Cause: `filter({hasText:'unsigned'}).first()` selected an arbitrary unsigned
 *   document of the shared brand instead of the correction just created, so the
 *   POST went to a different document id and `waitForResponse` timed out.
 *   Attempt 2 (CI 45287755403): a `has`-intersection on the Öffnen link did not
 *   resolve the row; the input-id approach then enabled the upload but the row
 *   vanished afterwards, because SignedCell replaces the input with the
 *   signed-download link and the row was derived from that input.
 *   Attempt 3: the row is derived from the stable Öffnen download anchor,
 *   which survives the re-render and still carries the document id.
 */
test.describe('EAR Belege — externe Signatur mit Inhaltsprüfung', () => {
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
        // #275: only a correction PDF has a signature step.
        await expect(main.getByRole('columnheader', { name: 'Signatur (Berichtigungs-PDF)' })).toBeVisible();
        return main;
    }

    /**
     * Derive the row from the stable "Öffnen" download link (its href carries
     * the document id). SignedCell replaces the upload input with the
     * signed-download link after a successful upload, so a row derived from the
     * input disappears; this anchor survives that re-render.
     */
    function correctionRow(main: Locator, documentId: number): Locator {
        const openLink = main.locator(`a[href="/api/management/ea/documents/${documentId}/download"]`);
        return openLink.locator('xpath=ancestor::tr');
    }

    async function createCorrection(page: Page, main: Locator) {
        await expect(main.getByText('Korrektur-PDF', { exact: true })).toBeVisible();
        // #281: the help text names the three real checks.
        await expect(main.getByText('Die Inhaltsprüfung belegt genau drei Dinge:')).toBeVisible();
        await expect(main.getByText('Der Inhalt vor dem Marker ist byte-identisch mit unserem Original-PDF, inklusive des unsichtbaren Inhaltsmarkers.')).toBeVisible();
        await expect(main.getByText('Der Inhaltsmarker bindet den SHA-256-Hash der Ursprungsbytes sowie Belegart, Brand, Jahr und Monat.')).toBeVisible();
        await expect(main.getByText('Eine kryptografisch gültige Signatur deckt genau diese Bytes ab.')).toBeVisible();
        await expect(main).toContainText('keine qualifizierte elektronische Signatur');
        await expect(main).toContainText('Nicht geprüft werden der gerenderte Inhalt und eine Vertrauens- oder Zertifikatskette.');

        const created = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes('/api/management/ea/documents/corrections'));
        // Der Monatsbericht verlangt inzwischen eine vollständige Beleglage
        // (422); der OCR-/Signatur-Flow braucht nur irgendein echtes
        // unsigniertes PDF. „Eigenbeleg" nutzt denselben Endpunkt ohne das
        // Monats-Gate und ist unabhängig vom Belegstand des geteilten Brands.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Eigenbeleg' });
        await main.getByRole('button', { name: 'Korrektur-PDF erstellen' }).click();
        const response = await created;
        expect(response.status()).toBe(201);
        const body = await response.json() as { document: { id: number; status: string } };
        expect(body.document.status).toBe('unsigned');
        await expect(main.getByRole('link', { name: 'Unsigniertes Korrektur-PDF herunterladen' }))
            .toHaveAttribute('href', `/api/management/ea/documents/${body.document.id}/download`);
        return body.document.id;
    }

    test('Korrektur-PDF erstellen, extern signieren und signiertes PDF hochladen', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const row = correctionRow(main, documentId);
        const signedInput = row.getByLabel('Signiertes PDF hochladen');
        await expect(row.getByText('Unsigniert', { exact: true })).toBeVisible();
        await expect(signedInput).toHaveCount(1);
        // #279: the upload rules are visible before the first attempt.
        await expect(row).toContainText('PDF, max. 10 MB, exakt die heruntergeladene Datei.');
        await expect(row).toContainText('Die Signatur ist eine inkrementelle Änderung – den Marker nicht entfernen.');

        // D-84: the upload now requires a real CMS/PAdES signature over the
        // portal's bytes. A test-only backend route (local/testing only) signs
        // the exact downloaded PDF with a throwaway self-signed certificate;
        // no production endpoint can produce such a signature.
        // ProtectApiMutations guards every API POST: the browser context has
        // the JWT cookie, so the request needs a same-origin Origin and the
        // decoded XSRF-TOKEN header, exactly like the SPA's apiMutate helper.
        const csrf = (await page.context().cookies()).find((cookie) => cookie.name === 'XSRF-TOKEN');
        const signedResponse = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {
            headers: {
                Origin: 'http://localhost:4321',
                ...(csrf ? {'X-XSRF-TOKEN': decodeURIComponent(csrf.value)} : {}),
            },
        });
        expect(signedResponse.status()).toBe(200);
        const signed = await signedResponse.body();

        const uploaded = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes(`/api/management/ea/documents/${documentId}/signed`));
        await signedInput.setInputFiles({
            name: 'signiert.pdf',
            mimeType: 'application/pdf',
            buffer: signed,
        });
        expect((await uploaded).status()).toBe(200);

        const link = row.getByRole('link', { name: 'Signiertes PDF herunterladen' });
        await expect(link).toBeVisible();
        await expect(link).toHaveAttribute('href', `/api/management/ea/documents/${documentId}/signed/download`);
        // #282: the successful content check is named, not only coloured, and
        // stays separate from the non-QES note.
        await expect(row.getByTestId(`ea-signed-content-check-${documentId}`)).toContainText(
            'Inhaltsprüfung erfolgreich: Die signierte Fassung entspricht dem aus dem Portal heruntergeladenen Original.');
        await expect(row).toContainText('Keine qualifizierte elektronische Signatur');

        // The signed version is still downloadable and is a PDF (#282).
        const again = await page.request.get(`/api/management/ea/documents/${documentId}/signed/download`);
        expect(again.status()).toBe(200);
        expect((await again.body()).subarray(0, 5).toString()).toBe('%PDF-');
    });

    test('weist eine zu große Datei ohne Anfrage ab (#279)', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const row = correctionRow(main, documentId);
        let posted = false;
        page.on('request', (request) => {
            if (request.method() === 'POST' && request.url().includes(`/api/management/ea/documents/${documentId}/signed`)) {
                posted = true;
            }
        });

        await row.getByLabel('Signiertes PDF hochladen').setInputFiles({
            name: 'zu-gross.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
        });

        await expect(row.getByRole('alert')).toContainText('Die Datei ist größer als 10 MB.');
        expect(posted).toBe(false);
    });

    test('fehlgeschlagene Inhaltsprüfung zeigt Fehler und nächsten Schritt', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const row = correctionRow(main, documentId);
        const signedInput = row.getByLabel('Signiertes PDF hochladen');
        await expect(row.getByText('Unsigniert', { exact: true })).toBeVisible();
        await expect(signedInput).toHaveCount(1);
        const rejected = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes(`/api/management/ea/documents/${documentId}/signed`));
        await signedInput.setInputFiles({
            name: 'falsch-signiert.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.from('%PDF-1.4\n fremder Inhalt\n%%EOF\n', 'utf-8'),
        });
        const response = await rejected;
        expect(response.status()).toBe(422);
        const body = await response.json() as { error?: unknown; action?: unknown };
        expect(typeof body.error).toBe('string');
        expect(typeof body.action).toBe('string');

        const alert = row.getByRole('alert');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText(String(body.error));
        await expect(alert).toContainText(String(body.action));
        await expect(row.getByRole('link', { name: 'Signiertes PDF herunterladen' })).toHaveCount(0);
    });
});
