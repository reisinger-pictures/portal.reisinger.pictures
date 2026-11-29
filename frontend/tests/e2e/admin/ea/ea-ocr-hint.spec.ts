import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #54 — E2E-Abdeckung für den OCR-Hinweis (D-82). Seit #160 verarbeitet der
 * Endpunkt auch PDF-Belege: die erste Seite wird mit poppler (`pdftoppm`)
 * gerastert und an Tesseract-deu gegeben. Der Test nutzt bewusst das PDF eines
 * Korrektur-Belegs; die Antwort ist beratend und hängt vom Deployment-Image ab.
 *
 * Deshalb zwei zulässige Ausgänge, beide mit derselben Zeilenanzeige:
 *  - `supported: true` mit dem dokumentierten Antwort-Shape; die Zeile zeigt
 *    die erkannten Hinweise oder „Keine Hinweise erkannt" (Text-PDFs liefern in
 *    CI nicht immer alle Muster).
 *  - `supported: false` nur, wenn der Grund NICHT „OCR ist nur für Bildbelege"
 *    lautet — also ein echtes Umgebungs-/Dokumentproblem (z. B. fehlendes
 *    poppler im noch nicht neu gebauten Basis-Image), eine nicht rasterbare
 *    Seite, ein Raster über der Größenobergrenze oder eine gelesene, aber
 *    textlose erste Seite; und nicht die alte PDF-Ablehnung.
 * In beiden Fällen darf OCR keine Buchung anlegen (advisory-only).
 *
 * Flaky-Historie (siehe #54, CI 45221502609 / 45227149316 / 45229695573 /
 * 45231144898): ein has-Locator auf <main> statt auf der Zeile fand den
 * Status-Alert nicht; `.first()`-Zeilenlocators liefen nach dem SWR-Refetch
 * ins Leere. Die Zeile wird deshalb über den stabilen `Öffnen`-Link
 * (href enthält die Dokument-ID) als `ancestor::tr` bestimmt, wie in der
 * bewährten Signatur-Spec. Playwright läuft hostbedingt nur in CI (RAM-Policy).
 */
test.describe('EAR Belege — OCR-Hinweis (#54, #160)', () => {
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

    test('OCR-Hinweis zeigt die echte Antwort in der Belegzeile', { tag: ['@feature:ea-signature'] }, async ({ page }) => {
        const main = await openBelege(page);

        const created = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().endsWith('/api/management/ea/documents/corrections'));
        // Der Monatsbericht verlangt inzwischen eine vollständige Beleglage
        // (422); der OCR-/Signatur-Flow braucht nur irgendein echtes
        // unsigniertes PDF. „Eigenbeleg" nutzt denselben Endpunkt ohne das
        // Monats-Gate und ist unabhängig vom Belegstand des geteilten Brands.
        await main.getByLabel(/Art des Korrektur-PDF/).selectOption({ label: 'Eigenbeleg' });
        await main.getByRole('button', { name: 'Korrektur-PDF erstellen' }).click();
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
        await row.getByRole('button', { name: 'OCR-Hinweise' }).click();
        const ocrResponse = await ocr;
        expect(ocrResponse.status()).toBe(200);
        const ocrBody = await ocrResponse.json() as {
            ocr: {
                supported: boolean;
                reason?: string;
                text?: string;
                receipt_no?: string | null;
                date?: string | null;
                amount_cents?: number | null;
            };
        };

        // Advisory-only: die Antwort trägt keinen Buchungs-/Journal-Teil und der
        // Buchungsstand der Marke bleibt unverändert.
        expect(ocrBody).not.toHaveProperty('entry');
        expect(await bookingCount(page)).toBe(before);

        expect(typeof ocrBody.ocr.supported).toBe('boolean');

        // Der Hinweis steht in DERSELBEN Zeile, adressiert über das dedizierte
        // data-testid des Hinweis-Spans (nicht über beliebigen Zeilentext).
        const hint = row.getByTestId(`ea-document-ocr-${documentId}`);

        if (ocrBody.ocr.supported) {
            expect(typeof ocrBody.ocr.text).toBe('string');
            expect((ocrBody.ocr.text ?? '').length).toBeGreaterThan(0);
            expect(ocrBody.ocr).toHaveProperty('receipt_no');
            expect(ocrBody.ocr).toHaveProperty('date');
            expect(ocrBody.ocr).toHaveProperty('amount_cents');

            await expect(hint).toBeVisible();
            await expect(hint).toHaveText(/\S/);

            const { receipt_no, date, amount_cents } = ocrBody.ocr;
            if (receipt_no === null && date === null && amount_cents === null) {
                // Ein gelesenes Text-PDF liefert nicht zwingend alle Muster.
                await expect(hint).toHaveText('Keine Hinweise erkannt');
            } else {
                if (receipt_no) expect(await hint.textContent()).toContain(receipt_no);
                if (date) expect(await hint.textContent()).toContain(date);
            }
        } else {
            const reason = ocrBody.ocr.reason ?? '';
            expect(reason).not.toBe('');
            // Die alte PDF-Ablehnung ist überholt (#160): ein PDF ist ein
            // unterstützter Belegtyp, ein `supported: false` darf nur noch ein
            // echtes Umgebungs-/Dokumentproblem beschreiben.
            expect(reason).not.toContain('OCR ist nur für Bildbelege');
            await expect(hint).toBeVisible();
            await expect(hint).toHaveText(reason);
        }
    });
});
