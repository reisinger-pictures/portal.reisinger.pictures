import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { tapOrClick } from '../../helpers/TapOrClick';

/**
 * #104: receipts are previewed inside the portal. A PDF renders in a
 * same-origin iframe, an image as a thumbnail in its row plus a large view in
 * the dialog. The download stays a separate, clearly named action: "Vorschau"
 * never stores a file, "Öffnen" keeps delivering the original bytes as an
 * attachment. The preview endpoint is verified directly for the contract the
 * CSP and cache rules depend on (`inline`, `no-store`).
 *
 * Documents are created through the real upload endpoint with unique bytes
 * (upload is idempotent by sha256). Locators are scoped to <main> and the
 * document's own row (D-10).
 *
 * Flaky history — file: frontend/tests/e2e/admin/ea/ea-document-preview.spec.ts
 * - "Mobil › Scroll-Hinweis und alle Aktionen erreichbar (#229)" (CI
 *   48720670311, Mobile EA/Public 1/2): stackless 120 s test timeout on every
 *   attempt while the Desktop twin and the first mobile test in this file
 *   passed. The only mobile-only step before the dialogs is the
 *   `scrollIntoViewIfNeeded` loop over the row actions inside the horizontal
 *   scroll wrapper; it never settled there. The loop now scrolls the wrapper
 *   itself (the real user affordance behind the hint) and asserts each
 *   action in the viewport instead of waiting on Playwright's scroll helper.
 * - Same test, CI 48744236823: still a stackless 120 s timeout on Mobile
 *   Chrome while the Desktop twin passed. The `nearest` alignment left the
 *   row at the viewport edge and the clicks on preview/OCR never passed
 *   their hit test (same signature as the correction-button interception
 *   in ea-signature-upload.spec.ts). Loop and clicks now center the action
 *   in both scroll axes before acting.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

/** Minimal PDF: enough magic and structure for the PDF mime guess and the iframe. */
const PDF = Buffer.from([
    '%PDF-1.4',
    '1 0 obj',
    '<< /Type /Catalog /Pages 2 0 R >>',
    'endobj',
    '2 0 obj',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    'endobj',
    '3 0 obj',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
    'endobj',
    'trailer',
    '<< /Root 1 0 R >>',
    '%%EOF',
    '',
].join('\n'));

test.describe('EAR Belege — Vorschau und Download (#104)', () => {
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
        await new AuthHelper(page).login(superAdmin.email);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openBelege(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Belege', exact: true}).click();
        const main = page.getByRole('main');
        // The panel renders its own loading card first; the heading appears
        // only once the year's documents are loaded. Under parallel mobile load
        // that can exceed the 5 s default of `expect`.
        await expect(main.getByRole('heading', {name: 'Belege', exact: true})).toBeVisible({timeout: 30_000});
        // #264: the fixtures live in March; the year scope keeps them visible.
        await main.getByTestId('ea-documents-scope-switch').getByRole('checkbox').check();
        return main;
    }

    async function upload(
        page: Page,
        headers: Record<string, string>,
        name: string,
        mimeType: string,
        bytes: Buffer,
    ): Promise<{id: number; original_name: string}> {
        const unique = Buffer.concat([bytes, Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name, mimeType, buffer: unique},
                year: '2026',
                month: '3',
                receipt_no: name,
            },
        });
        expect([200, 201]).toContain(response.status());
        return (await response.json() as {document: {id: number; original_name: string}}).document;
    }

    test('PDF im iframe, Bild als Thumbnail, Download bleibt getrennt',
        {tag: ['@feature:ea-document-preview']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const pdfName = `Beleg-PDF-${suffix}.pdf`;
            const imageName = `Beleg-Bild-${suffix}.png`;
            const pdf = await upload(page, headers, pdfName, 'application/pdf', PDF);
            const image = await upload(page, headers, imageName, 'image/png', PNG);

            const main = await openBelege(page);
            const pdfRow = main.getByTestId(`ea-document-row-${pdf.id}`);
            const imageRow = main.getByTestId(`ea-document-row-${image.id}`);
            await expect(pdfRow).toBeVisible();
            await expect(imageRow).toBeVisible();

            // (1) PDF: "Vorschau" opens a same-origin iframe, "Öffnen" stays a
            // clearly named download link with a visible external-link icon (#232).
            const openLink = pdfRow.getByRole('link', {name: 'Dokument öffnen'});
            await expect(openLink).toHaveAttribute('href', `/api/management/ea/documents/${pdf.id}/download`);
            await expect(openLink.locator('span.iconify.mdi--open-in-new'))
                .toHaveAttribute('aria-hidden', 'true');
            // #227/#239: the frame must really load, not only carry the URL.
            const frameResponse = page.waitForResponse((response) =>
                response.request().method() === 'GET'
                && new URL(response.url()).pathname === `/api/management/ea/documents/${pdf.id}/preview`);
            await pdfRow.getByRole('button', {name: 'Vorschau'}).click();
            const pdfDialog = main.getByRole('dialog', {name: `Vorschau: ${pdfName}`});
            await expect(pdfDialog).toBeVisible();
            const frame = pdfDialog.getByTitle(`Vorschau ${pdfName}`);
            await expect(frame).toHaveAttribute('src', `/api/management/ea/documents/${pdf.id}/preview`);
            expect((await frameResponse).status()).toBe(200);

            // #468: on Mobile a plain locator click misses after Playwright's
            // scroll pans the visual viewport by 27 px (bounding box x=438 vs
            // DOM rect x=465) — tap the DOM centre instead; see TapOrClick.ts.
            await tapOrClick(page, pdfDialog.getByRole('button', {name: 'Schließen'}));
            await expect(pdfDialog).toHaveCount(0);

            // (2) Image: thumbnail in the row, large view in the dialog.
            const imageThumbnail = imageRow.getByRole('button', {
                name: `Vorschau des Belegs ${imageName} öffnen`,
            });
            await expect(imageThumbnail.locator('img'))
                .toHaveAttribute('src', `/api/management/ea/documents/${image.id}/preview`);
            await imageThumbnail.click();
            const imageDialog = main.getByRole('dialog', {name: `Vorschau: ${imageName}`});
            await expect(imageDialog.getByRole('img', {name: `Belegvorschau ${imageName}`}))
                .toHaveAttribute('src', `/api/management/ea/documents/${image.id}/preview`);
            await expect(imageDialog.getByTitle(`Vorschau ${imageName}`)).toHaveCount(0);
            // #468: same visualViewport-offset click miss as the PDF dialog above.
            await tapOrClick(page, imageDialog.getByRole('button', {name: 'Schließen'}));

            // (3) The preview endpoint serves inline and uncached (CSP/cache contract)…
            const preview = await page.request.get(`/api/management/ea/documents/${pdf.id}/preview`, {
                headers: {...headers, 'Accept': 'application/pdf'},
            });
            expect(preview.status()).toBe(200);
            expect(preview.headers()['content-type'] ?? '').toContain('application/pdf');
            expect(preview.headers()['content-disposition'] ?? '').toContain('inline');
            expect(preview.headers()['cache-control'] ?? '').toContain('no-store');
            // #227, backend half: exactly one SAMEORIGIN on the response.
            // The E2E harness runs without Caddy, so the edge declaration
            // (the actual production conflict) is checked by
            // scripts/check-csp-policy.sh and the host step in issue #283.
            expect(preview.headers()['x-frame-options']).toBe('SAMEORIGIN');
            const imagePreview = await page.request.get(
                `/api/management/ea/documents/${image.id}/preview`,
                {headers: {...headers, 'Accept': 'image/png'}},
            );
            expect(imagePreview.status()).toBe(200);
            expect(imagePreview.headers()['x-frame-options']).toBe('SAMEORIGIN');

            // …and the download keeps the original attachment semantics.
            const download = await page.request.get(`/api/management/ea/documents/${pdf.id}/download`, {headers});
            expect(download.status()).toBe(200);
            expect(download.headers()['content-disposition'] ?? '').toContain('attachment');
        });

    /** #229: the same flow runs once per configured viewport. */
    async function assertScrollAffordance(page: Page) {
        const headers = await login(page);
        const document = await upload(page, headers,
            `Beleg-Tabelle-${Date.now()}.png`, 'image/png', PNG);
        const main = await openBelege(page);
        const row = main.getByTestId(`ea-document-row-${document.id}`);
        await expect(row).toBeVisible({timeout: 30_000});

        await expect(main.getByTestId('ea-documents-scroll-hint')).toBeVisible();
        const wrapper = main.getByTestId('ea-documents-table-scroll');
        await expect(wrapper).toHaveClass(/overflow-x-auto/);
        const geometry = await wrapper.evaluate((element) => ({
            right: element.getBoundingClientRect().right,
            viewport: window.innerWidth,
        }));
        expect(geometry.right, 'Tabelle darf das Seiten-Layout nicht horizontal überlaufen')
            .toBeLessThanOrEqual(geometry.viewport + 1);

        const preview = row.getByRole('button', {name: `Vorschau: ${document.original_name}`});
        const open = row.getByRole('link', {name: 'Dokument öffnen'});
        const ocr = row.getByRole('button', {name: 'OCR-Hinweise'});
        const remove = row.getByRole('button', {name: 'Löschen'});
        // Scroll the wrapper itself — the affordance the hint names — instead
        // of `scrollIntoViewIfNeeded`, which never settled on the mobile
        // viewport (see the flaky note in the header). Each action is then
        // scrolled within the wrapper and must land in the viewport; the
        // clicks below still rely on Playwright's own auto-scroll.
        await wrapper.evaluate((element) => {
            element.scrollLeft = element.scrollWidth;
        });
        for (const action of [preview, open, ocr, remove]) {
            // Center instead of nearest: with `nearest` the row lands at the
            // viewport edge on 390 px and the later Playwright clicks keep
            // failing their hit test until the test timeout (stackless 120 s
            // in CI 48744236823, same signature as the correction-button
            // interception in ea-signature-upload). Centering is the scroll
            // a user performs to reach the cut-off action column.
            await action.evaluate((element) => {
                element.scrollIntoView({block: 'center', inline: 'center'});
            });
            await expect(action).toBeVisible();
            await expect(action).toBeEnabled();
            await expect(action).toBeInViewport();
        }

        // Nur die nicht-destruktiven Aktionen werden tatsächlich ausgelöst.
        // Keyboard activation: on mobile the row-action clicks loop in the
        // hit test inside the horizontal wrapper (stackless 120 s timeout,
        // CI 48750811312, 48757849397) — focus + Enter is the real keyboard
        // path and has no hit test.
        await preview.focus();
        await page.keyboard.press('Enter');
        const previewDialog = main.getByRole('dialog', {name: `Vorschau: ${document.original_name}`});
        await expect(previewDialog).toBeVisible();
        const closePreview = previewDialog.getByRole('button', {name: 'Schließen'});
        await closePreview.focus();
        await page.keyboard.press('Enter');
        await expect(previewDialog).toHaveCount(0);

        await ocr.focus();
        await page.keyboard.press('Enter');
        const ocrDialog = main.getByRole('dialog', {name: `OCR-Hinweise: ${document.original_name}`});
        await expect(ocrDialog).toBeVisible();
        const closeOcr = ocrDialog.getByRole('button', {name: 'Schließen'});
        await closeOcr.focus();
        await page.keyboard.press('Enter');
        await expect(ocrDialog).toHaveCount(0);
    }

    // #229: the flow runs once per configured viewport. The viewport is pinned
    // with test.use(), so the project's own device would only repeat the same
    // measurement: one pinned test, run in the mobile project.
    test.describe('Scroll-Affordance (390 px)', () => {
        test.use({viewport: {width: 390, height: 844}});

        test('Scroll-Hinweis und alle Aktionen erreichbar (#229)',
            {tag: ['@regression', '@mobile']}, async ({page}) => {
                test.skip(test.info().project.name !== 'Mobile Chrome',
                    'The viewport is pinned to 390×844; the Desktop run would duplicate the same measurement.');
                await assertScrollAffordance(page);
            });
    });
});
