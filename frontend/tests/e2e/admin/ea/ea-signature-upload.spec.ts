import { test, expect, type Page, type Locator, type Request } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { resetEaMonth } from '../../helpers/EaMonthResetHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * FRONTEND-ONLY E2E coverage for the "unsigned PDF → external signing →
 * re-upload with content binding" flow. The backend contract is implemented in
 * parallel; these tests exercise the UI as specified there:
 *   POST /api/management/ea/documents/corrections            → 201 {document}
 *   POST /api/management/ea/documents/{id}/signed            → 200 / 422
 *   GET  /api/management/ea/documents/{id}/signed/download   → PDF bytes
 *
 * D-136 (#321): a tax-relevant write after the signed month PDF makes the month
 * dirty; the signed Berichtigung becomes the new proof and its upload closes
 * the month again. The Berichtigung test below drives that full cycle through
 * real writes — the former reopen endpoint no longer exists.
 *
 * Navigation is SPA-only (sidebar + tabs). All views are scoped to <main>
 * (D-10 in features/e2e-test-strategy.md). This spec was written by inspection:
 * Playwright cannot run on the development host, so its gates belong to CI.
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
 * - "Berichtigung nach der Signatur erzeugen, signieren und
 *   Monatsabschluss-Prüfung" (CI 48893544769): the tab-remount documents
 *   refetch fell inside SWR's 2s dedupingInterval since the signed-upload
 *   fetch, so the #451 readiness stayed stale and the create button
 *   remained disabled; fixed by outlasting the window and proving the
 *   refetch via the documents GET (see the inline comment at the test).
 *   Recurred in CI 51866911318 (Desktop Chrome, 3 retries): a late
 *   `revalidateEa()` from the signed upload started a browser documents GET
 *   after the fixed 2.1s sleep, so SWR's `dedupingInterval` was still active
 *   at the tab remount. SWR 2.5.1 clears its FETCH dedupe entry 2 s after
 *   the fetcher resolves (response body parsed), not from response headers;
 *   fixed by tracking in-flight and finished browser documents GETs and
 *   waiting until none is in flight and 2.5 s have passed since the last
 *   `requestfinished` before switching tabs.
 */
test.describe('EAR Belege — externe Signatur mit Inhaltsprüfung', {lock: 'ea-month-2026-09'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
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

    async function openBelege(page: Page) {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible({ timeout: 20_000 });
        // The table (and its headers) renders only when the selected month has
        // documents; on a fresh database the default month is empty. The #275
        // column assertion therefore belongs after the correction exists, not
        // here — see `createCorrection`.
        return main;
    }

    /**
     * Derive the row from the stable "Öffnen" download link (its href carries
     * the document id). The signature upload now lives in a separate card
     * outside the table, so both can be located independently.
     */
    function correctionRow(main: Locator, documentId: number): Locator {
        const openLink = main.locator(`a[href="/api/management/ea/documents/${documentId}/download"]`);
        return openLink.locator('xpath=ancestor::tr');
    }

    function signedUploadCard(main: Locator, documentId: number): Locator {
        return main.getByTestId(`ea-signed-upload-card-${documentId}`);
    }

    /**
     * Activate the create button via keyboard (focus + Enter).
     *
     * On the 390 px viewport Playwright's click keeps failing its hit test:
     * after its own scroll alignment the click point lands on the preceding
     * month label (`<span class="label-text">Monat des Korrektur-PDF</span>`
     * intercepts pointer events, CI 48744236823/48750811312) and retries
     * until the test timeout, even with pre-centering. The button sits in
     * its own action row below the grid (`EaDocumentsPanel.tsx`
     * `form-actions mt-4`), so this is scroll alignment, not layout
     * overlap. Focus + Enter is the real keyboard path and has no hit test.
     */
    async function activateCorrectionCreate(main: Locator) {
        // Keyboard activation (focus + Enter): on the 390px mobile viewport
        // Playwright's click keeps failing its hit test — after its own
        // scroll alignment the click point lands on the preceding month
        // label and retries until the test timeout (CI 48744236823,
        // 48750811312), even with pre-centering. Focus + Enter is the real
        // keyboard path and has no hit test.
        const createButton = main.getByRole('button', { name: 'Korrektur-PDF erstellen' });
        await expect(createButton).toBeEnabled({ timeout: 20_000 });
        await createButton.focus();
        await main.page().keyboard.press('Enter');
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
        // unsigniertes PDF. „Interne Ausgabe" nutzt denselben Endpunkt ohne das
        // Monats-Gate und ist unabhängig vom Belegstand des geteilten Brands.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Interne Ausgabe' });
        await activateCorrectionCreate(main);
        const response = await created;
        expect(response.status()).toBe(201);
        const body = await response.json() as { document: { id: number; status: string } };
        expect(body.document.status).toBe('unsigned');
        await expect(main.getByRole('link', { name: 'Unsigniertes Korrektur-PDF herunterladen' }))
            .toHaveAttribute('href', `/api/management/ea/documents/${body.document.id}/download`);
        // #275: only a correction PDF has a signature step. The correction now
        // exists, so the table and this header are rendered.
        await expect(main.getByRole('columnheader', { name: 'Signatur (Berichtigungs-PDF)' })).toBeVisible();
        return body.document.id;
    }

    test('Korrektur-PDF erstellen, extern signieren und signiertes PDF hochladen', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        await login(page);
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const row = correctionRow(main, documentId);
        const uploadCard = signedUploadCard(main, documentId);
        const signedInput = uploadCard.getByLabel(/Signiertes PDF hochladen für/);
        await expect(row.getByText('Unsigniert', { exact: true })).toBeVisible();
        await expect(signedInput).toHaveCount(1);
        // #279: the upload rules are visible before the first attempt.
        await expect(uploadCard).toContainText('PDF, max. 10 MB, exakt die heruntergeladene Datei.');
        await expect(uploadCard).toContainText('Die Signatur ist eine inkrementelle Änderung – den Marker nicht entfernen.');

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
        await login(page);
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const uploadCard = signedUploadCard(main, documentId);
        let posted = false;
        page.on('request', (request) => {
            if (request.method() === 'POST' && request.url().includes(`/api/management/ea/documents/${documentId}/signed`)) {
                posted = true;
            }
        });

        await uploadCard.getByLabel(/Signiertes PDF hochladen für/).setInputFiles({
            name: 'zu-gross.pdf',
            mimeType: 'application/pdf',
            buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
        });

        await expect(uploadCard.getByRole('alert')).toContainText('Die Datei ist größer als 10 MB.');
        expect(posted).toBe(false);
    });

    test('fehlgeschlagene Inhaltsprüfung zeigt Fehler und nächsten Schritt', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        await login(page);
        const main = await openBelege(page);
        const documentId = await createCorrection(page, main);

        const row = correctionRow(main, documentId);
        const uploadCard = signedUploadCard(main, documentId);
        const signedInput = uploadCard.getByLabel(/Signiertes PDF hochladen für/);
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

        const alert = uploadCard.getByRole('alert');
        await expect(alert).toBeVisible();
        await expect(alert).toContainText(String(body.error));
        await expect(alert).toContainText(String(body.action));
        await expect(row.getByRole('link', { name: 'Signiertes PDF herunterladen' })).toHaveCount(0);
    });

    /**
     * #268/D-136: die Berichtigung ist ein eigenes Dokument, das erst nach der
     * Signatur des Monatsberichts und nur bei danach geänderten Buchungen
     * entsteht. Der Upload der signierten Berichtigung schließt den durch
     * diese Änderung dirty gewordenen Monat atomar und setzt eine neue
     * Nachweisgrenze; die D-124-Klausel „kein Abschlussnachweis" ist dafür
     * superseded. Der Test deckt den vollständigen Zyklus ab.
     */
    test('Berichtigung nach der Signatur erzeugen, signieren und Monatsabschluss-Prüfung', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        // Der Monatsbericht verlangt eine vollständige Beleglage: jede Buchung
        // braucht ein EaDocument mit derselben Belegnummer im selben Monat,
        // sonst lehnt `createCorrection` mit 422 ab. Deshalb bekommt jede hier
        // gebuchte Zeile sofort einen passenden Beleg (selbes API-Muster wie in
        // `ea-month-close-receipts.spec.ts`). Die zweite Buchung nach der
        // Signatur bleibt der Auslöser für die Berichtigung — ein Dokument
        // ändert nichts an der Buchung selbst.
        //
        // Der E2E-Brand wird zwischen Specs und Shards geteilt, die parallel
        // laufen. Eine fremde, unbelegte Zeile im gewählten Monat lässt
        // `missingReceipts()` die Completeness-Prüfung scheitern — auch wenn
        // alle eigenen Zeilen belegt sind (CI 48598904888: `E2E-SCOPE-B-…-M`
        // aus `ea-month-scope.spec.ts` im September). Seit #404 trägt kein
        // Fiktivjahr mehr: dieser Test schreibt in den September 2026 und
        // repariert die in der 422 genannten fremden Belegnummern unten,
        // bevor die Monats-PDF entsteht; der Gate selbst bleibt Vertrag.
        const headers = await login(page);
        // SWR 2.5.1 loescht seinen FETCH-Dedupe-Eintrag erst 2 s, nachdem
        // der Fetcher aufgeloest ist (Response-Body geparst), nicht ab den
        // Response-Headern (CI 51866911318: eine verspaetete revalidateEa()
        // aus dem signierten Upload liess den Mount-Refetch im Dedupe-Fenster
        // untergehen). Deshalb Browser-GETs auf In-Flight und Abschluss
        // ueberwachen und vor dem Tab-Wechsel warten, bis keiner mehr laeuft
        // und 2,5 s seit dem letzten `requestfinished` vergangen sind
        // (0,5 s Puffer fuer das JSON-Parsing im Fetcher). page.request.get
        // unten nutzt einen eigenen Context und beruehrt den SWR-Cache nicht.
        const isDocumentsGet = (request: Request) =>
            request.method() === 'GET'
            && request.url().includes('/api/management/ea/documents?year=');
        let documentsRequestsInFlight = 0;
        let lastDocumentsRequestFinishedAt = 0;
        const finishDocumentsRequest = () => {
            documentsRequestsInFlight = Math.max(0, documentsRequestsInFlight - 1);
            lastDocumentsRequestFinishedAt = Date.now();
        };
        page.on('request', (request) => {
            if (isDocumentsGet(request)) documentsRequestsInFlight += 1;
        });
        page.on('requestfinished', (request) => {
            if (isDocumentsGet(request)) finishDocumentsRequest();
        });
        page.on('requestfailed', (request) => {
            if (isDocumentsGet(request)) finishDocumentsRequest();
        });
        const year = 2026;
        // Kein Quartalsmonat (SV-9225): die D-135-Vorprüfung würde die
        // Monatsbericht-Signatur sonst vor der Inhaltsprüfung blockieren.
        const month = 9;
        const mm = String(month).padStart(2, '0');

        // Der Spec erwartet einen unberührten Monat (`signed_pdf === false`).
        // Ein früherer Lauf im selben Monat hinterlässt aber genau diese
        // Signatur — der E2E-Reset macht den Lauf lokal und in einem
        // wiederverwendeten Job wiederholbar (Locks regeln nur die
        // Gleichzeitigkeit, nicht die Akkumulation; #432).
        await resetEaMonth(page.request, headers, year, month);

        /** Beleg zur Buchung hochladen, damit der Monat vollständig ist. */
        async function uploadReceipt(receiptNo: string) {
            // Jeder Upload erzeugt eine eigene Dokumentzeile (der SHA-256 wird
            // gespeichert, aber nicht als Idempotenzschlüssel geprüft). Die
            // eigenen Bytes verhindern, dass ein zweiter Lauf einen Beleg
            // eines früheren Laufs im geteilten Brand wiederverwendet.
            const png = Buffer.from(
                'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
                'base64',
            );
            const bytes = Buffer.concat([png, Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
            const document = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {name: `${receiptNo}.png`, mimeType: 'image/png', buffer: bytes},
                    year: String(year),
                    month: String(month),
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(document.status());
        }

        async function book(receiptNo: string, description: string) {
            const entry = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year,
                    month,
                    day: 15,
                    direction: 'expense',
                    kind_type: 'Software',
                    category: 'Software',
                    description,
                    business_share: 100,
                    amount_cents: 1990,
                    receipt_no: receiptNo,
                },
            });
            expect(entry.status()).toBe(201);
            await uploadReceipt(receiptNo);
        }

        // Vor dem Mounten des Cockpits anlegen: `active_years` wird einmal beim
        // Laden gelesen, erst die Buchung macht das Jahr im Selector wählbar.
        await book(`E2E-BERICHTIGUNG-VOR-${Date.now()}`, 'E2E Berichtigung — Ausgangsbuchung');

        const main = await openBelege(page);
        const yearSelect = page.getByRole('combobox', { name: 'Jahr', exact: true });
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));
        const toggle = page.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await page.getByTestId(`ea-month-option-${month}`).click();

        const monthPayload = async () => {
            const response = await page.request.get(`/api/management/ea/month?year=${year}&month=${month}`, { headers });
            expect(response.ok()).toBeTruthy();
            return await response.json() as {
                report: { status: string; dirty?: boolean; closed_at: string | null };
                signature: { signed_pdf: boolean; required?: 'initial' | 'correction' | null };
                close: { blockers: Array<{ code: string; message: string }> };
            };
        };

        // Vor der signierten Monatsbericht-PDF bleibt der Abschluss gesperrt.
        const before = await monthPayload();
        expect(before.signature.signed_pdf).toBe(false);
        expect(before.close.blockers.map((blocker) => blocker.code)).toContain('SIGNED_PDF');
        expect(before.close.blockers.find((blocker) => blocker.code === 'SIGNED_PDF')?.message)
            .toContain('Monatsbericht als PDF');

        // Monatsbericht über die UI erzeugen und extern signieren. Der
        // Korrektur-Monat ist ein eigenes Feld: die Monatsleiste allein setzt
        // ihn nicht, sonst nimmt der Cockpit-Monat (Dezember) den PDF-Namen.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Monatsbericht' });
        await main.getByLabel('Monat des Korrektur-PDF').selectOption(String(month));
        // `createCorrection` ruft nach dem POST `documents.mutate()` auf. Der
        // Refresh-GET muss vor dem Klick registriert werden, sonst ist er schon
        // vorbei, wenn die 201-Antwort gelesen ist. Schlägt die Erzeugung mit
        // 422 `missing_receipts` fehl (fremde unbelegte Zeile im geteilten
        // Brand), werden die genannten Belege über die API repariert und der
        // Klick mit frisch registrierten Wartefunktionen wiederholt — der Gate
        // bleibt bestehen, die abschließende 201-Prüfung unten unverändert.
        let monthlyRefreshed: ReturnType<Page['waitForResponse']> | undefined;
        let monthlyResponse: Awaited<ReturnType<Page['waitForResponse']>> | undefined;
        let monthlyBody = '';
        for (let attempt = 0; attempt < 3; attempt++) {
            const refreshed = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/documents'
                    && url.searchParams.get('year') === String(year)
                    && response.status() === 200;
            });
            const created = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().includes('/api/management/ea/documents/corrections'));
            await activateCorrectionCreate(main);
            monthlyResponse = await created;
            // Die Antwort trägt bei 422 die Number und die fehlenden Belegnummern;
            // als Assertions-Nachricht landet sie in künftigen CI-Logs.
            monthlyBody = await monthlyResponse.text();
            if (monthlyResponse.status() === 201) {
                monthlyRefreshed = refreshed;
                break;
            }
            if (monthlyResponse.status() !== 422) break;
            refreshed.catch(() => undefined);
            const missing: string[] = (() => {
                try {
                    return (JSON.parse(monthlyBody) as {missing_receipts?: string[]}).missing_receipts ?? [];
                } catch {
                    return [];
                }
            })();
            if (missing.length === 0) break;
            for (const receiptNo of missing) {
                await uploadReceipt(receiptNo);
            }
        }
        expect(monthlyResponse?.status(), monthlyBody).toBe(201);
        const monthlyDocument = (JSON.parse(monthlyBody) as {
            document: {id: number; original_name: string; year: number; month: number};
        }).document;
        const monthlyName = `Monatsbericht-${year}-${mm}.pdf`;
        expect(
            monthlyDocument,
            `POST corrections returned 201 with ${monthlyBody}, expected ${monthlyName} for year ${year} and month ${month}`,
        ).toMatchObject({original_name: monthlyName, year, month});
        const monthlyId = monthlyDocument.id;

        // Das Panel friert die letzte geladene Liste ein (`lastLoaded`); erst
        // der Refetch kann die neue Zeile liefern. Im Fehlerzustand steht die
        // echte "Erneut laden"-Schaltfläche bereit; im Normalzustand genügt der
        // mutate() des Erzeugens, dessen GET oben registriert wurde. Die
        // Zeilenprüfung wartet auf diesen GET mit der Dokument-ID, nicht auf
        // einen Zufallstreffer im geteilten Brand. `.first()` deckt einen Retry
        // mit gleichem Dateinamen ab; geprüft bleibt der exakte Name in `<main>`.
        const documentsError = main.locator('div.card')
            .filter({ hasText: 'Die Belegliste konnte nicht geladen werden' });
        const reload = documentsError.getByRole('button', { name: 'Erneut laden' });
        if (await reload.count() > 0) await reload.first().click();
        const refreshed = await monthlyRefreshed!;
        const refreshedBody = await refreshed.json() as {documents: Array<{id: number}>};
        expect(
            refreshedBody.documents.some((document) => document.id === monthlyId),
            `GET /api/management/ea/documents?year=${year} did not contain document ${monthlyId} (${monthlyName}) after creation`,
        ).toBe(true);
        await expect(main.getByText(monthlyName).first()).toBeVisible();

        async function sign(documentId: number) {
            const signedResponse = await page.request.post(`/api/test/ea/sign-document/${documentId}`, { headers });
            expect(signedResponse.status()).toBe(200);
            const row = correctionRow(main, documentId);
            await signedUploadCard(main, documentId).getByLabel(/Signiertes PDF hochladen für/).setInputFiles({
                name: 'signiert.pdf',
                mimeType: 'application/pdf',
                buffer: await signedResponse.body(),
            });
            await expect(row.getByRole('link', { name: 'Signiertes PDF herunterladen' })).toBeVisible();
        }

        await sign(monthlyId);

        // D-135/D-136: der Upload hat den Monat sauber geschlossen. Erst eine
        // echte Buchung danach wird ihn dirty machen.
        const signedState = await monthPayload();
        expect(signedState.report.status).toBe('closed');
        expect(signedState.report.dirty).toBe(false);
        expect(signedState.report.closed_at).not.toBeNull();
        expect(signedState.signature.signed_pdf).toBe(true);
        expect(signedState.signature.required).toBeNull();

        // Ohne nachträgliche Änderung gibt es keine Berichtigung (422). Die
        // Prüfung läuft vor dem ersten Schreibvorgang, damit der leere Fall
        // weiterhin geprüft wird.
        const empty = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: { kind: 'berichtigung', year, month },
        });
        expect(empty.status()).toBe(422);
        expect(((await empty.json()) as { message: string }).message).toContain('Seit der Signatur');

        // Buchungen in derselben Sekunde wie die Signatur werden erkannt:
        // Signatur- und Auditzeit speichern Mikrosekunden und werden strikt
        // verglichen — ein Warten auf die nächste Sekunde entfällt.

        // Nach der Signatur wird eine weitere Buchung erfasst. Der echte
        // Schreibvorgang macht den Monat dirty; es gibt kein Wiederöffnen.
        await book(`E2E-BERICHTIGUNG-NACH-${Date.now()}`, 'E2E Berichtigung — nach Signatur');
        const dirtyState = await monthPayload();
        expect(dirtyState.report.status).toBe('open');
        expect(dirtyState.report.dirty).toBe(true);
        expect(dirtyState.report.closed_at).toBeNull();
        expect(dirtyState.signature.required).toBe('correction');
        expect(dirtyState.signature.signed_pdf).toBe(true);

        // #451: Die „Korrektur-PDF erstellen"-Schaltfläche hängt an der
        // Berichtigungsbereitschaft der geladenen Belegliste. Die Buchung
        // oben lief über die API und hat diese Liste nicht neu geladen
        // (eine UI-Buchung ruft dagegen `revalidateEa()`) — die
        // Bereitschaft bliebe „nicht erlaubt" und der Knopf deaktiviert.
        // Ein Tab-Wechsel mountet das Belege-Panel neu; SWR revalidiert die
        // Dokumente beim Mount (nur Focus-Revalidierung ist aus) und holt
        // die frische Bereitschaft. Ein Reload scheidet aus: nach ihm steht
        // die Application-Shell ohne den Portal-Sidebar-Link bereit, über
        // den `openBelege` sonst navigiert (CI 48890891019).
        //
        // Die Mount-Revalidierung darf aber nicht im SWR-Dedupe-Fenster
        // (Default 2 s nach Auflösung des Fetchers, siehe oben) untergehen —
        // sonst bleibt die Bereitschaft von vor der Buchung stehen und der
        // Knopf für immer deaktiviert (CI 48893544769, enabled-Timeout an
        // dieser Stelle). Deshalb das Fenster ablaufen lassen und den Refetch
        // per Response abwarten.
        const readinessResponse = await page.request.get(
            `/api/management/ea/documents?year=${year}`, { headers });
        expect(readinessResponse.ok(), await readinessResponse.text()).toBe(true);
        const readiness = (await readinessResponse.json() as {
            berichtigung_readiness?: Array<{ month: number; allowed: boolean }>;
        }).berichtigung_readiness?.find((entry) => entry.month === month);
        expect(readiness?.allowed, 'API-Bereitschaft nach der Buchung').toBe(true);

        await expect.poll(
            () => documentsRequestsInFlight === 0
                && (lastDocumentsRequestFinishedAt === 0
                    || Date.now() - lastDocumentsRequestFinishedAt > 2_500),
            { timeout: 20_000, intervals: [100, 250, 500] },
        ).toBe(true);
        const documentsRefreshed = page.waitForResponse((response) =>
            response.request().method() === 'GET'
            && response.url().includes(`/api/management/ea/documents?year=${year}`),
            { timeout: 20_000 });
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true }))
            .toBeVisible({ timeout: 20_000 });
        expect((await documentsRefreshed).ok()).toBe(true);

        // Berichtigung über die UI erzeugen: Monat ist Pflicht, Hinweis sichtbar.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Berichtigung' });
        await expect(main.getByTestId('ea-berichtigung-hint')).toContainText('nach der Signatur');
        const monthSelect = main.getByLabel('Monat des Korrektur-PDF');
        await expect(monthSelect).toBeEnabled();
        expect(await monthSelect.getAttribute('required')).not.toBeNull();
        await expect(monthSelect).toHaveValue(String(month));
        await expect(main.getByRole('button', { name: 'Korrektur-PDF erstellen' }))
            .toBeEnabled({ timeout: 20_000 });

        const correctionCreated = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes('/api/management/ea/documents/corrections'));
        await activateCorrectionCreate(main);
        const correctionResponse = await correctionCreated;
        // Die Antwort trägt bei 422 die konkrete Ablehnung; als Assertions-
        // Nachricht landet sie in künftigen CI-Logs.
        const correctionText = await correctionResponse.text();
        expect(correctionResponse.status(), correctionText).toBe(201);
        const correctionBody = JSON.parse(correctionText) as { document: { id: number; original_name: string } };
        expect(correctionBody.document.original_name).toBe(`Berichtigung-${year}-${mm}.pdf`);
        await expect(main.getByText(`Berichtigung-${year}-${mm}.pdf`).first()).toBeVisible();

        await sign(correctionBody.document.id);

        // D-136: die signierte Berichtigung ist der neue Nachweis und schließt
        // den Monat atomar; die historische Monats-PDF bleibt downloadbar.
        const after = await monthPayload();
        expect(after.report.status).toBe('closed');
        expect(after.report.dirty).toBe(false);
        expect(after.report.closed_at).not.toBeNull();
        expect(after.signature.required).toBeNull();
        expect(after.signature.signed_pdf).toBe(true);
        expect(after.close.blockers.map((blocker) => blocker.code)).not.toContain('SIGNED_PDF');
        const signedBerichtigung = await page.request.get(
            `/api/management/ea/documents/${correctionBody.document.id}/signed/download`, {headers});
        expect(signedBerichtigung.status()).toBe(200);
        expect((await signedBerichtigung.body()).subarray(0, 5).toString()).toBe('%PDF-');

        // Neue Nachweisgrenze: jede spätere Änderung macht ihn erneut dirty.
        await book(`E2E-BERICHTIGUNG-NACH-SIGN-${Date.now()}`, 'E2E Berichtigung — nach signierter Berichtigung');
        const redirtied = await monthPayload();
        expect(redirtied.report.status).toBe('open');
        expect(redirtied.report.dirty).toBe(true);
        expect(redirtied.report.closed_at).toBeNull();
        expect(redirtied.signature.required).toBe('correction');
    });
});
