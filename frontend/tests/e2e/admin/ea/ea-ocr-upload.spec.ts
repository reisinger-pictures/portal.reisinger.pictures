import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #183 — E2E-Abdeckung für „Beleg hochladen und im selben Schritt prüfen".
 *
 * Der Upload geht an `POST /api/management/ea/documents/ocr` und antwortet
 * `201 {document, ocr}`. Ein OCR-Ergebnis ist umgebungsabhängig (Tesseract,
 * Rasterisierung), deshalb prüft der Test das **Vertragsverhalten**, nicht den
 * erkannten Text:
 *  - der Beleg existiert nach dem Upload und trägt eine Analyse,
 *  - `GET /ea/documents` liefert dieselbe Analyse nach einem Reload
 *    (gespeichert, nicht nur im Browser),
 *  - OCR legt keine Buchung an.
 *
 * In CI (Image `portal-base:8.5`, tesseract-deu + poppler) ist die Analyse
 * inhaltlich möglich; lokal auf dem Dev-Host läuft Playwright nicht (RAM-Policy).
 * Die Zeile wird über den stabilen `Öffnen`-Link (href enthält die Dokument-ID)
 * als `ancestor::tr` bestimmt, wie in den bewährten Beleg-Specs.
 */
test.describe('EAR Belege — Upload mit OCR (#183)', () => {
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

    /**
     * Buchungen der Marke — die Prüfung gilt der eigenen Belegnummer, nicht dem
     * brand-weiten Stand: andere Specs buchen parallel in dieselbe Marke.
     */
    async function brandEntries(page: Page): Promise<Array<{ receipt_no: string | null }>> {
        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
        const response = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(response.ok(), await response.text()).toBe(true);
        const body = await response.json() as { entries: Array<{ receipt_no: string | null }> };
        return body.entries;
    }

    /** Ein gültiges 1×1-PNG mit einmaligem Anhang, damit der SHA nicht kollidiert. */
    function uniquePng(): Buffer {
        const base = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        return Buffer.concat([base, Buffer.from(`\n<!-- ocr-e2e-${Date.now()}-${Math.random()} -->`)]);
    }

    test('Beleg-Upload prüft im selben Schritt und behält die Analyse nach einem Reload',
        { tag: ['@feature:ea-ocr-upload'] }, async ({ page }) => {
            const main = await openBelege(page);
            const receiptNo = `R-OCR-${Date.now()}`;

            const upload = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/ocr'));

            // Der Belege-Tab enthält auch den CSV-Import mit dem Label
            // „CSV-Datei auswählen"; die exakte Variante bleibt eindeutig
            // (gemessen: 1 Treffer statt 2 beim Substring-Match).
            await main.getByLabel('Datei auswählen', { exact: true }).setInputFiles({
                name: 'ocr-beleg.png',
                mimeType: 'image/png',
                buffer: uniquePng(),
            });
            await main.getByRole('textbox', { name: 'Belegnummer' }).fill(receiptNo);
            await main.getByTestId('ea-document-upload-submit').click();

            const uploadResponse = await upload;
            expect(uploadResponse.status()).toBe(201);
            const body = await uploadResponse.json() as {
                document: { id: number; receipt_no: string | null };
                ocr: { status: 'ok' | 'deviation' | 'unclear' | 'unsupported'; reason_code: string | null };
            };

            expect(body.document.receipt_no).toBe(receiptNo);
            expect(['ok', 'deviation', 'unclear', 'unsupported']).toContain(body.ocr.status);
            // Der Adressat der Analyse ist unser Beleg, nicht die gedruckte Nummer.
            expect(body.ocr).not.toHaveProperty('receipt_no');

            const documentId = body.document.id;
            const row = documentRow(main, documentId);
            await expect(row).toHaveCount(1);

            const analysis = row.getByTestId(`ea-document-ocr-${documentId}`);
            await expect(analysis).toBeVisible();

            const statusLabel = body.ocr.status === 'ok' ? 'Betrag bestätigt'
                : body.ocr.status === 'deviation' ? 'Abweichung zum Entwurf'
                    : body.ocr.status === 'unclear' ? 'Nicht eindeutig'
                        : 'OCR nicht möglich';
            await expect(analysis).toHaveText(new RegExp(statusLabel));

            // Advisory-only: der Upload erzeugt keine Buchung mit dieser
            // Belegnummer. Der brand-weite Buchungsstand taugt nicht als Kriterium
            // — andere Specs buchen parallel in dieselbe Marke.
            expect((await brandEntries(page)).some((entry) => entry.receipt_no === receiptNo),
                'OCR darf keine Buchung erzeugen').toBe(false);

            // Gespeichert, nicht flüchtig: nach einem Reload steht dieselbe
            // Analyse in der Zeile, ohne dass OCR erneut laufen muss. Der
            // aktive Tab steht in der URL (`?bereich=belege`).
            await page.reload();
            const reopenedMain = page.getByRole('main');
            await expect(reopenedMain.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible();

            const reloadedRow = documentRow(reopenedMain, documentId);
            await expect(reloadedRow).toHaveCount(1);
            await expect(reloadedRow.getByTestId(`ea-document-ocr-${documentId}`))
                .toHaveText(new RegExp(statusLabel));
        });
});
