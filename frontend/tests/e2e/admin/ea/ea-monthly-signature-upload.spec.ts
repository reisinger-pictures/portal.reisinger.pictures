import {test, expect, type Page, type Locator} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {browserAuthHeadersFromPage} from '../../helpers/BrowserAuthHeaders';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {resetEaMonth} from '../../helpers/EaMonthResetHelper';

/**
 * #311/#316 — the single „Monat signieren" entry point opens one dialog for
 * the whole signature flow. Its download is side-effect-free; the signed PDF is
 * then either picked with the file input or dropped anywhere on the dialog.
 * The user signs the ordinary current Monatsbericht: no marker, no stored
 * unsigned document and no `POST /documents/corrections` on download. The
 * server compares extracted text with the report computed at upload time, so a
 * PDF from before a booking change is rejected with `stale_content`.
 *
 * A real CMS signature cannot be produced inside the browser; the in-browser
 * paths cover download, client validation, a missing signature and a stale
 * upload. The valid signed upload itself is covered by the backend feature
 * test `EaMonthlySignedPdfUploadApiTest` with a real self-signed PAdES signature.
 * The success-path test below mocks only the POST response: it verifies the
 * browser-side global toast and dialog close, not signature verification.
 * MS-13: der echte Dialog-Upload mit CMS-Signatur ist im Correction-Pfad
 * gepinnt (`ea-month-close.spec.ts`, Testroute signiert die gespeicherte
 * Berichtigung); für die Initial-Fassung gibt es kein gespeichertes
 * Dokument, das die Testroute signieren könnte — sie bleibt beim Backend-
 * Feature-Test mit echter PAdES-Signatur (`EaMonthlySignedPdfUploadApiTest`).
 * #402/Item 14 ergänzt den echten Persistenz-Beweis für die Initial-Fassung:
 * der Bericht wird eigens als Dokument gespeichert, damit dieselbe Testroute
 * ihn signieren kann, und real über den Dialog hochgeladen — danach belegt
 * `GET /month` die signierte Fassung auch nach Reload. Die Quelle wird nach
 * dem Signieren wieder gelöscht: ihre Belegnummer stünde sonst im
 * Belegverzeichnis des frisch berechneten Berichts (CI 48720670311,
 * `stale_content`) — ein echter Nutzer speichert die unsignierte Fassung nie
 * als Beleg. Vor dem Download läuft dieselbe Vorbereitung wie im Dialog.
 * #398 adds the intake wiring case: a `signed_monthly` classify verdict
 * auto-uploads without opening the preview dialog (both endpoints mocked;
 * detection and signature verification stay covered by the backend tests).
 *
 * All view locators stay inside <main> (D-10); the year/month rail is the
 * complementary landmark. Seit #404 trägt kein Fiktivjahr Zukunftsbuchungen
 * mehr: das buchbare Jahr 2026 mit je einem exklusiven Monat je Fall
 * (Juli, Oktober, März, August). Keiner dieser Fälle signiert den Monat
 * (nur Downloads, Ablehnungen und ein gemockter Erfolg), aber fremde
 * unbelegte Buchungen im Monat ließen den Bericht mit 422 scheitern —
 * die Monatszuordnung oben hält die Monate frei davon.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);
const MONTH_NAMES = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

test.describe('EA Monats-PDF — expliziter Signatur-Upload (#311)', () => {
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

    /** Receipt for the given number — unique bytes, the upload is sha-idempotent. */
    async function uploadReceipt(
        page: Page,
        headers: Record<string, string>,
        year: number,
        month: number,
        receipt: string,
    ) {
        const bytes = Buffer.concat([PNG, Buffer.from(`\nnonce-${receipt}`)]);
        const uploaded = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.png`, mimeType: 'image/png', buffer: bytes},
                year: String(year),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(uploaded.status());
    }

    /** One booked expense plus its receipt makes the month complete. */
    async function completeMonth(page: Page, headers: Record<string, string>, year: number, month: number) {
        const receipt = `E2E-SIG-${Date.now()}-${Math.random()}`;
        const booked = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 4,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E expliziter Signatur-Upload',
            },
        });
        expect(booked.status(), await booked.text()).toBe(201);
        await uploadReceipt(page, headers, year, month, receipt);
    }

    async function openMonth(page: Page, year: number, month: number): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        return selectMonth(page, year, month);
    }

    /**
     * Rail selection without sidebar navigation — for the state after a
     * reload, which restores the standalone EA view (no portal sidebar to
     * navigate from; the reload below in the Jan test landed exactly there
     * and `navigateTo` timed out on the missing shell link, CI 48744236823).
     */
    async function selectMonth(page: Page, year: number, month: number): Promise<Locator> {
        const main = page.getByRole('main');
        const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect.locator(`option[value="${year}"]`)).toHaveCount(1, {timeout: 20_000});
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        const rail = page.getByRole('complementary', {name: 'Monate'});
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
        await expect(main.getByRole('heading', {name: `${MONTH_NAMES[month - 1]} ${year}`, exact: true}))
            .toBeVisible();
        return main;
    }

    function openDialog(main: Locator): Locator {
        return main.getByRole('dialog', {name: 'Monat signieren'});
    }

    test('aktuellen Monatsbericht laden, Validierung und Ablehnungen sehen',
        {tag: ['@feature:ea-signature-upload'], lock: 'ea-month-2026-07'}, async ({page}) => {
            const headers = await login(page);
            const year = 2026;
            const month = 7;
            await completeMonth(page, headers, year, month);
            const main = await openMonth(page, year, month);

            await main.getByTestId('ea-month-sign').click();
            const dialog = openDialog(main);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('button', {name: 'Aktuellen Monatsbericht herunterladen'})).toBeVisible();
            await expect(dialog.getByRole('button', {name: 'Signierte PDF hochladen'})).toBeVisible();
            await expect(dialog.getByTestId('ea-monthly-signature-source-hint'))
                .toContainText('Es entsteht kein Dokument, solange keine gültige signierte Monats-PDF hochgeladen wird.');

            // The download must not create a correction document (D-124/#311).
            let correctionCreated = false;
            const watchCorrection = (request: {method: () => string; url: () => string}) => {
                if (request.method() === 'POST' && request.url().includes('/api/management/ea/documents/corrections')) {
                    correctionCreated = true;
                }
            };
            page.on('request', watchCorrection);
            await dialog.getByTestId('ea-monthly-signature-download').click();
            await expect(dialog.getByTestId('ea-monthly-signature-success'))
                .toContainText('Der aktuelle Monatsbericht wurde heruntergeladen. Bitte signieren Sie diese Datei extern und legen Sie sie anschließend hier ab.');
            expect(correctionCreated).toBe(false);
            page.off('request', watchCorrection);

            // The client rejects a non-PDF before any upload request.
            await dialog.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'notizen.txt',
                mimeType: 'text/plain',
                buffer: Buffer.from('keine PDF'),
            });
            await expect(dialog.getByTestId('ea-monthly-signature-error'))
                .toContainText('Bitte wählen Sie eine PDF-Datei aus.');

            // The standard report has matching content but no CMS signature.
            const standard = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            expect(standard.status()).toBe(200);
            await dialog.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'monatsbericht.pdf',
                mimeType: 'application/pdf',
                buffer: await standard.body(),
            });
            await expect(dialog.getByTestId('ea-monthly-signature-error'))
                .toContainText('keine gültige Signatur über ihren eigenen Inhalt.');

            // A booking change after the download makes the very same bytes stale.
            await completeMonth(page, headers, year, month);
            await dialog.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'monatsbericht-alt.pdf',
                mimeType: 'application/pdf',
                buffer: await standard.body(),
            });
            const alert = dialog.getByTestId('ea-monthly-signature-error');
            await expect(alert).toContainText(`entspricht nicht dem aktuellen Monatsbericht für ${String(month).padStart(2, '0')}/${year}`);
            await expect(alert).toContainText('Aktuellen Monatsbericht herunterladen');
        });

    test('per Drag-and-Drop abgelegte PDF nimmt denselben Upload-Pfad wie die Dateiauswahl',
        {tag: ['@feature:ea-signature-upload', '@regression'], lock: 'ea-month-2026-10'}, async ({page}) => {
            const headers = await login(page);
            const year = 2026;
            // Kein Quartalsmonat und kein Monat der anderen Fälle dieses
            // Specs: die D-135-Vorprüfung würde sonst den SV-9225-Check vor der
            // Signaturprüfung melden bzw. eine fremde Buchung den Text alt.
            const month = 10;
            await completeMonth(page, headers, year, month);
            const main = await openMonth(page, year, month);

            await main.getByTestId('ea-month-sign').click();
            const dialog = openDialog(main);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByTestId('ea-monthly-signature-drop'))
                .toContainText('Datei hierher ziehen');

            // Der gewöhnliche Monatsbericht ist inhaltlich aktuell, trägt aber
            // keine CMS-Signatur — der Server lehnt ihn mit der deutschen 422 ab.
            const report = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            expect(report.status()).toBe(200);
            const pdfBase64 = (await report.body()).toString('base64');

            // DataTransfer und File entstehen im Browser; der Dialog hört die
            // Drag-Events selbst, nicht der verdeckte Datei-Input.
            const upload = page.waitForRequest((request) =>
                request.method() === 'POST'
                && new URL(request.url()).pathname === '/api/management/ea/documents/monthly-signed');

            await dialog.evaluate((node, encoded) => {
                const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(new File([bytes], 'monatsbericht.pdf', {type: 'application/pdf'}));
                node.dispatchEvent(new DragEvent('dragenter', {bubbles: true, dataTransfer}));
                node.dispatchEvent(new DragEvent('dragover', {bubbles: true, dataTransfer}));
            }, pdfBase64);
            await expect(dialog.getByTestId('ea-monthly-signature-drop-overlay')).toBeVisible();

            await dialog.evaluate((node, encoded) => {
                const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(new File([bytes], 'monatsbericht.pdf', {type: 'application/pdf'}));
                node.dispatchEvent(new DragEvent('drop', {bubbles: true, dataTransfer}));
            }, pdfBase64);

            await expect(dialog.getByTestId('ea-monthly-signature-error'))
                .toContainText('keine gültige Signatur über ihren eigenen Inhalt.');
            expect((await upload).method()).toBe('POST');
            await expect(dialog.getByTestId('ea-monthly-signature-drop-overlay')).toHaveCount(0);
        });

    test('nach erfolgreichem Upload erscheint der globale Toast und der Dialog schließt',
        {tag: ['@feature:ea-signature-upload'], lock: 'ea-month-2026-03'}, async ({page}) => {
            const headers = await login(page);
            const year = 2026;
            // März 2026: der einzige fremde März-Eintrag (gebuchter Beleg der
            // Positionen-Spec) ist belegt und blockiert den Bericht nicht.
            const month = 3;
            await completeMonth(page, headers, year, month);
            const main = await openMonth(page, year, month);

            await main.getByTestId('ea-month-sign').click();
            const dialog = openDialog(main);
            await expect(dialog).toBeVisible();

            // Ein echtes CMS-Signat lässt sich im Browser nicht erzeugen; die
            // gültige PAdES-Unterschrift prüft der Backend-Feature-Test. Hier
            // steht nur die Erfolgsantwort, damit Toast und Schließen im
            // Browser überprüfbar sind.
            const upload = page.waitForRequest((request) =>
                request.method() === 'POST'
                && new URL(request.url()).pathname === '/api/management/ea/documents/monthly-signed');
            await page.route('**/api/management/ea/documents/monthly-signed', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({document: {}}),
                });
            });

            // Der gewöhnliche Monatsbericht ist inhaltlich aktuell; nur die
            // Antwort seines Uploads wird durch den Mock ersetzt.
            const report = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            expect(report.status()).toBe(200);
            await dialog.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'signiert.pdf',
                mimeType: 'application/pdf',
                buffer: await report.body(),
            });

            expect((await upload).method()).toBe('POST');
            const success = 'Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.';
            const globalToast = page.locator('[role="alert"].toast-global');
            await expect(globalToast.locator('.alert-success')).toContainText(success);
            await expect(globalToast).toContainText(success);
            await expect(dialog).toHaveCount(0);
        });

    // #402/Item 14: echter Upload statt Mock — der Bericht wird als Dokument
    // gespeichert, von der Testroute signiert und über den Dialog real
    // hochgeladen. Danach steht er in GET /month und nach Reload in der UI.
    test('echte signierte Monats-PDF persistiert (GET /month + Reload)',
        {tag: ['@feature:ea-signature-upload', '@regression'], lock: 'ea-month-2026-01'}, async ({page}) => {
            const headers = await login(page);
            const year = 2026;
            const month = 1;
            // Locks serialize concurrency, not accumulation (#432): the Desktop
            // and Mobile runs share this shard's database, so the second project
            // (and every retry after a successful first attempt) would otherwise
            // start from the already-signed January — the new booking dirties it
            // and the upload is rejected `correction_required` with an empty
            // toast (CI 48744236823). Same reset seam as ea-month-close /
            // ea-signature-upload.
            await resetEaMonth(page.request, headers, year, month);
            await completeMonth(page, headers, year, month);

            // Mirror the dialog download: preparation assigns the month's
            // numbers before the PDF is rendered, never after it.
            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: {year, month},
            });
            expect(prepared.status(), await prepared.text()).toBe(200);

            const report = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            expect(report.status()).toBe(200);
            const reportBytes = await report.body();

            const stored = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {name: 'monatsbericht-2026-01.pdf', mimeType: 'application/pdf', buffer: reportBytes},
                    year: String(year),
                    month: String(month),
                    receipt_no: `E2E-SIGSRC-${Date.now()}`,
                },
            });
            expect([200, 201]).toContain(stored.status());
            const documentId = (await stored.json() as {document: {id: number}}).document.id;

            const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
            expect(signed.status()).toBe(200);
            const signedBytes = await signed.body();

            // The stored source must not enter the report's receipt directory
            // (`EaReceiptDirectoryService` lists every document with a receipt
            // number): the freshly computed statement at upload time would
            // name this source and reject the signed bytes as stale. A real
            // user never stores the unsigned monthly report as a receipt, so
            // delete the signing source now that its signed bytes exist. The
            // month has no signed proof yet, so the delete cannot dirty it
            // (`EaMonthDirtyService` is a no-op without evidence).
            const removed = await page.request.delete(`/api/management/ea/documents/${documentId}`, {headers});
            expect(removed.ok(), await removed.text()).toBe(true);

            const main = await openMonth(page, year, month);
            await main.getByTestId('ea-month-sign').click();
            const dialog = openDialog(main);
            await expect(dialog).toBeVisible();

            await dialog.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'signiert.pdf',
                mimeType: 'application/pdf',
                buffer: signedBytes,
            });

            const success = 'Die Signatur wurde hochgeladen. Der Monat ist jetzt gegen Änderungen gesperrt.';
            // Diagnostic contract: a rejected upload shows its German server
            // reason in the dialog error element while the toast stays empty.
            // Poll both outcomes so a rejection fails here with that reason
            // (`rejected: …`) instead of an unexplained empty-toast timeout.
            await expect.poll(async () => {
                const toast = await page.locator('[role="alert"].toast-global').textContent({timeout: 200}).catch(() => '');
                if (toast?.includes(success)) return 'success';
                if (await dialog.count() === 0) return 'pending';
                const errorText = await dialog.getByTestId('ea-monthly-signature-error').textContent({timeout: 200}).catch(() => null);
                return errorText ? `rejected: ${errorText}` : 'pending';
            }, {timeout: 15_000}).toBe('success');
            await expect(dialog).toHaveCount(0);

            const stateResponse = await page.request.get(
                `/api/management/ea/month?year=${year}&month=${month}`, {headers});
            expect(stateResponse.ok()).toBe(true);
            const state = await stateResponse.json() as {
                report: {status: string};
                signature: {signed_pdf: boolean};
            };
            expect(state.signature.signed_pdf).toBe(true);
            expect(state.report.status).toBe('closed');

            await page.reload();
            // The reload restores the standalone EA view from the URL — there
            // is no portal sidebar to navigate from, so select the month in
            // the rail directly instead of via SidebarHelper.
            const reopened = await selectMonth(page, year, month);
            await expect(reopened.getByRole('link', {name: 'Signiertes PDF herunterladen'}))
                .toBeVisible({timeout: 20_000});
            await expect(reopened.getByTestId('ea-month-sign')).toHaveCount(0);
        });

    test('Intake lädt die erkannte signierte Monats-PDF ohne Vorschau automatisch hoch (#398)',
        {tag: ['@feature:ea-signature-upload', '@regression'], lock: 'ea-month-2026-07'}, async ({page}) => {
            const headers = await login(page);
            // Kein Fiktivjahr mehr (#404): die frühere Zufalls-Jahrzahl um 3600
            // liegt immer in der Zukunft und wird zu Recht mit 422 abgelehnt.
            // Der Juli 2026 ist der exklusive Monat dieser Datei (Kopfkommentar;
            // nur belegte Buchungen, nie signiert) und bleibt als Fixture-Datum
            // deterministisch in der Vergangenheit. Die Verdrahtung unten ist
            // gemockt, parallele Juli-Buchungen des ersten Falls ändern die
            // Aussagen (Toasttext, kein Vorschau-Dialog) nicht.
            const year = 2026;
            const month = 7;
            await completeMonth(page, headers, year, month);
            const main = await openMonth(page, year, month);
            const documentName = `Monatsbericht-${year}-${String(month).padStart(2, '0')}.pdf`;

            // Verdrahtung only: classify meldet die Erkennung, der Upload
            // antwortet Erfolg. Erkennung/Signatur prüft der Backend-Test.
            await page.route('**/api/management/ea/documents/intake/classify', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        kind: 'signed_monthly',
                        year,
                        month,
                        document_name: documentName,
                        similar_documents: [],
                    }),
                });
            });
            const monthlySigned = page.waitForRequest((request) =>
                request.method() === 'POST'
                && new URL(request.url()).pathname === '/api/management/ea/documents/monthly-signed');
            await page.route('**/api/management/ea/documents/monthly-signed', async (route) => {
                await route.fulfill({
                    status: 200,
                    contentType: 'application/json',
                    body: JSON.stringify({document: {id: 1}}),
                });
            });

            // Der Brand ist geteilt: eine parallele, noch unbelegte Buchung im
            // Juli lässt den Monatsbericht mit 422 scheitern. Die in der 422
            // genannten Belege werden nachgereicht (Muster wie in
            // `ea-month-close-receipts.spec.ts`); der Vollständigkeits-Gate
            // selbst bleibt die geprüfte Vertragsgrenze.
            let report = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            for (let attempt = 0; attempt < 3 && report.status() === 422; attempt++) {
                const body = await report.json() as {missing_receipts?: string[]};
                const missing = body.missing_receipts ?? [];
                if (missing.length === 0) break;
                for (const receiptNo of missing) {
                    await uploadReceipt(page, headers, year, month, receiptNo);
                }
                report = await page.request.get(
                    `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
                );
            }
            expect(report.status()).toBe(200);

            // Der Kopf-Upload ist derselbe Intake wie der Fullpage-Drop.
            await page.locator('header').getByTestId('ea-header-file-input').setInputFiles({
                name: documentName,
                mimeType: 'application/pdf',
                buffer: await report.body(),
            });

            expect((await monthlySigned).method()).toBe('POST');
            const success = `Die signierte Monatsbericht-PDF ${documentName} für ${String(month).padStart(2, '0')}/${year} wurde hochgeladen.`;
            await expect(page.locator('[role="alert"].toast-global')).toContainText(success);
            await expect(main.getByTestId('ea-intake-preview-dialog')).toHaveCount(0);
        });

    test.describe('mobil (390 px)', () => {
        test.use({viewport: {width: 390, height: 844}});

        test('beide Aktionen bleiben auf dem Telefon bedienbar',
            {tag: ['@feature:ea-signature-upload', '@mobile'], lock: 'ea-month-2026-08'}, async ({page}, testInfo) => {
                test.skip(testInfo.project.name !== 'Mobile Chrome', 'nur das Telefon-Projekt rendert 390 px');
                const headers = await login(page);
                const year = 2026;
                const month = 8;
                await completeMonth(page, headers, year, month);
                const main = await openMonth(page, year, month);

                await main.getByTestId('ea-month-sign').click();
                const dialog = openDialog(main);
                await expect(dialog).toBeVisible();
                await expect(dialog.getByRole('button', {name: 'Aktuellen Monatsbericht herunterladen'}))
                    .toBeVisible();
                await expect(dialog.getByRole('button', {name: 'Signierte PDF hochladen'})).toBeVisible();
                const box = await dialog.boundingBox();
                expect(box).not.toBeNull();
                expect(box?.width).toBeLessThanOrEqual(390);
            });
    });
});
