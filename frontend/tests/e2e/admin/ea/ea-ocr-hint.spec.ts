import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #54/#160/#183 — E2E-Abdeckung für die OCR-Analyse (D-82, #183). Seit #160
 * verarbeitet der Endpunkt auch PDF-Belege: die erste Seite wird mit poppler
 * (`pdftoppm`) gerastert und an Tesseract-deu gegeben. Der Test nutzt bewusst
 * das PDF eines Korrektur-Belegs; die Antwort hängt vom Deployment-Image ab.
 *
 * Seit #183 ist die Antwort gespeichert und typisiert: `{document, ocr}` mit
 * `ocr.status` ∈ `ok|deviation|unclear|unsupported`. Die Zeile zeigt den
 * deutschen Status unabhängig vom Ausgang; `unsupported` trägt den typisierten
 * `reason_code` und den deutschen `reason`. In jedem Fall darf OCR keine
 * Buchung anlegen (advisory-only).
 *
 * Flaky-Historie (siehe #54, CI 45221502609 / 45227149316 / 45229695573 /
 * 45231144898): ein has-Locator auf <main> statt auf der Zeile fand den
 * Status-Alert nicht; `.first()`-Zeilenlocators liefen nach dem SWR-Refetch
 * ins Leere. Die Zeile wird deshalb über den stabilen `Öffnen`-Link
 * (href enthält die Dokument-ID) als `ancestor::tr` bestimmt, wie in der
 * bewährten Signatur-Spec. Playwright läuft hostbedingt nur in CI (RAM-Policy).
 */
test.describe('EAR Belege — OCR-Analyse (#54, #160, #183)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openBelege(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible();
        return main;
    }

    function documentRow(main: Locator, documentId: number): Locator {
        return main
            .locator(`a[href="/api/management/ea/documents/${documentId}/download"]`)
            .locator('xpath=ancestor::tr');
    }

    /** Buchungsstand der Marke — OCR darf ihn nicht verändern (beratend, D-82). */
    async function bookingCount(page: Page): Promise<number> {
        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
        const response = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(response.ok()).toBe(true);
        const body = await response.json() as { entries: unknown[] };
        return body.entries.length;
    }

    test('OCR-Analyse zeigt die echte Antwort in der Belegzeile', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        const main = await openBelege(page);

        const created = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/documents/corrections'));
        // Der Monatsbericht verlangt inzwischen eine vollständige Beleglage
        // (422); der OCR-/Signatur-Flow braucht nur irgendein echtes
        // unsigniertes PDF. „Interne Ausgabe" nutzt denselben Endpunkt ohne das
        // Monats-Gate und ist unabhängig vom Belegstand des geteilten Brands.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Interne Ausgabe' });
        // Center before click (see ea-signature-upload.spec.ts
        // clickCorrectionCreate): Playwright's minimal scroll aligns the
        // button at the viewport edge on 390 px and the hit test lands on
        // the preceding month field instead (CI 48744236823).
        const createButton = main.getByRole('button', { name: 'Korrektur-PDF erstellen' });
        await createButton.evaluate((element) => {
            element.scrollIntoView({ block: 'center', inline: 'nearest' });
        });
        await createButton.click();
        const createResponse = await created;
        expect(createResponse.status()).toBe(201);
        const body = await createResponse.json() as { document: { id: number } };
        const documentId = body.document.id;

        const row = documentRow(main, documentId);
        await expect(row).toHaveCount(1);

        const before = await bookingCount(page);

        const ocr = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith(`/api/management/ea/documents/${documentId}/ocr`));
        // Same edge-alignment remedy inside the horizontal table scroll
        // wrapper: center the row action before clicking (block nearest in
        // the preview spec's loop showed the same mobile hit-test loop).
        const ocrButton = row.getByRole('button', { name: 'OCR-Hinweise' });
        await ocrButton.evaluate((element) => {
            element.scrollIntoView({ block: 'center', inline: 'center' });
        });
        await ocrButton.click();
        // #228: der Klick muss sofort sichtbar antworten — der Dialog öffnet
        // sich vor der Antwort, die kompakte Zeile bleibt zusätzlich erhalten.
        await expect(main.getByRole('dialog', { name: /^OCR-Hinweise: / })).toBeVisible();
        const ocrResponse = await ocr;
        expect(ocrResponse.status()).toBe(200);
        const ocrBody = await ocrResponse.json() as {
            document: { id: number; ocr: { status: string } | null };
            ocr: {
                status: 'ok' | 'deviation' | 'unclear' | 'unsupported';
                reason_code: string | null;
                reason: string | null;
                text: string | null;
                external_receipt_no: string | null;
                date: string | null;
                amount_cents: number | null;
                expected_amount_cents: number | null;
                candidates: unknown[];
            };
        };

        // Advisory-only: die Antwort trägt keinen Buchungs-/Journal-Teil und der
        // Buchungsstand der Marke bleibt unverändert.
        expect(ocrBody).not.toHaveProperty('entry');
        expect(await bookingCount(page)).toBe(before);

        expect(['ok', 'deviation', 'unclear', 'unsupported']).toContain(ocrBody.ocr.status);
        // Die gespeicherte Analyse kommt mit dem Beleg zurück (#183).
        expect(ocrBody.document.ocr?.status).toBe(ocrBody.ocr.status);

        // Der Hinweis steht in DERSELBEN Zeile, adressiert über das dedizierte
        // data-testid des Analyse-Spans (nicht über beliebigen Zeilentext).
        const hint = row.getByTestId(`ea-document-ocr-${documentId}`);
        await expect(hint).toBeVisible();

        const statusLabel = ocrBody.ocr.status === 'ok' ? 'Betrag bestätigt'
            : ocrBody.ocr.status === 'deviation' ? 'Abweichung zum Entwurf'
                : ocrBody.ocr.status === 'unclear' ? 'Nicht eindeutig'
                    : 'OCR nicht möglich';
        await expect(hint).toHaveText(new RegExp(statusLabel));

        if (ocrBody.ocr.status === 'unsupported') {
            // Ein echter Umgebungs-/Dokumentgrund, nicht die alte PDF-Ablehnung.
            expect(ocrBody.ocr.reason_code).not.toBeNull();
            expect(ocrBody.ocr.reason ?? '').not.toBe('');
            expect(ocrBody.ocr.reason ?? '').not.toContain('OCR ist nur für Bildbelege');
            expect(await hint.textContent()).toContain(ocrBody.ocr.reason ?? '');
        } else if (ocrBody.ocr.external_receipt_no !== null) {
            // Die im Beleg gedruckte Nummer, niemals unsere `receipt_no`.
            expect(await hint.textContent()).toContain(ocrBody.ocr.external_receipt_no);
        }
    });
});
