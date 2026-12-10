import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #403 — EA-Duplikat-Vorschau: eine byte-identische Datei wird im Intake als
 * „dieselbe Datei“ gegenübergestellt (vorhandene Buchungen inklusive), der
 * Standard bleibt „neue Datei behalten“, und erst die ausdrückliche Wahl
 * „Bestehende verwenden“ verknüpft die neue Buchung ohne zweite Datei.
 * Es wird lokal kein Playwright gefahren (RAM-Gate); dies ist das CI-Gate.
 * Alle Locatoren bleiben auf `<main>`.
 */
test.describe('EAR Duplikat-Vorschau (#403)', {lock: 'ea-month-2026-04'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openBookings(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Buchungen' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Datei hochladen' })).toBeVisible();
        await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
        return main;
    }

    test('byte-identische Datei zeigt Vergleich; „Bestehende verwenden“ bucht ohne zweiten Beleg',
        { tag: ['@feature:ea-duplicates'] }, async ({ page }) => {
            const main = await openBookings(page);
            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            const stamp = `${Date.now()}-${Math.random()}`;
            const receiptNo = `R-DUP-${stamp}`;
            const filename = `dup-${stamp}.pdf`;
            const bytes = Buffer.from(`%PDF-1.4 duplicate-e2e-${stamp}\n%%EOF`);

            // Vorhandener Beleg + verknüpfte Buchung über dieselbe Belegnummer.
            const uploaded = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: { name: filename, mimeType: 'application/pdf', buffer: bytes },
                    year: '2026',
                    month: '4',
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(uploaded.status());
            const documentId = (await uploaded.json() as { document: { id: number } }).document.id;

            const entry = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: 2026,
                    month: 4,
                    day: 1,
                    direction: 'expense',
                    kind_type: 'Software',
                    category: 'Software',
                    business_share: 100,
                    amount_cents: 10000,
                    receipt_no: receiptNo,
                    description: 'E2E Duplikat-Bestand',
                },
            });
            expect(entry.status(), await entry.text()).toBe(201);

            const countDocuments = async (): Promise<number> => {
                const response = await page.request.get('/api/management/ea/documents?year=2026', { headers });
                expect(response.ok()).toBe(true);
                const body = await response.json() as { documents: Array<{ receipt_no: string | null }> };
                return body.documents.filter((document) => document.receipt_no === receiptNo).length;
            };
            expect(await countDocuments()).toBe(1);

            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));
            await main.getByLabel('Datei auswählen').setInputFiles({
                name: filename,
                mimeType: 'application/pdf',
                buffer: bytes,
            });
            const decision = await classify;
            expect(decision.status()).toBe(200);
            const body = await decision.json() as {
                kind: string;
                similar_documents?: Array<{ id: number; sha256_match: boolean }>;
            };
            expect(body.kind).toBe('preview');
            const hit = (body.similar_documents ?? []).find((similar) => similar.id === documentId);
            expect(hit).toBeDefined();
            expect(hit?.sha256_match).toBe(true);

            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();
            const similar = preview.getByTestId('ea-intake-similar');
            await expect(similar).toBeVisible();
            await expect(similar).toContainText(filename);
            await expect(similar).toContainText('Dieselbe Datei (identischer Inhalt)');
            await expect(similar).toContainText(receiptNo);
            await expect(similar).toContainText(/100,00/);
            await expect(similar).toContainText('Monat offen');
            await expect(preview.getByTestId('ea-intake-action-keep-new')).toBeVisible();

            // Ausdrückliche Wahl: vorhandener Beleg statt neuer Datei.
            await preview.getByTestId(`ea-intake-similar-use-${documentId}`).click();
            await expect(preview.getByTestId('ea-intake-similar-selected')).toBeVisible();
            await preview.getByTestId('ea-intake-action-expense').click();

            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog).toBeVisible();
            await expect(preview).toHaveCount(0);
            await expect(dialog.getByTestId('ea-entry-existing-document')).toBeVisible();
            await expect(dialog.getByLabel('Belegnummer')).toHaveValue(receiptNo);

            // Das Öffnen des Ziel-Dialogs allein speichert keine zweite Datei.
            expect(await countDocuments()).toBe(1);
        });
});
