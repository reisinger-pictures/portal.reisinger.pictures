import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #305 — Reisekosten-Ziel des Upload-Intake: die geprüfte Datei wird erst
 * beim ausdrücklichen Speichern der Reise hochgeladen und per `document_id`
 * verknüpft. Ein Drop oder der Zielknopf allein schreibt nichts, und die OCR-
 * Rechnungsnummer wird nie zur Belegnummer der Reise. Alle Locatoren bleiben
 * auf `<main>`.
 */
test.describe('Reisekosten: geprüften Beleg verknüpfen (#305)', () => {
    let helper: E2ESessionHelper;
    let admin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    /** Ein 1×1-PNG mit einmaligem Anhang; der Inhalt ist bewusst kein Beleg. */
    function unknownPng(): Buffer {
        const base = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        return Buffer.concat([base, Buffer.from(`\n<!-- travel-link-e2e-${Date.now()}-${Math.random()} -->`)]);
    }

    async function openBookings(page: Page) {
        await new AuthHelper(page).login(admin.email, admin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Buchungen' })).toBeVisible();
        return main;
    }

    test('Beleg wird erst beim ausdrücklichen Speichern hochgeladen und verknüpft',
        { tag: ['@feature:travel-document-link'] }, async ({ page }) => {
            const main = await openBookings(page);
            const filename = `reisebeleg-${Date.now()}.png`;

            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));

            await main.getByLabel('Datei auswählen').setInputFiles({
                name: filename,
                mimeType: 'image/png',
                buffer: unknownPng(),
            });
            expect((await classify).status()).toBe(200);

            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();

            // Der Zielknopf führt nur in den Reisen-Tab; bis zum Speichern darf
            // kein Upload und keine Reise erzeugt werden.
            const writes: string[] = [];
            const watch = (request: { method: () => string; url: () => string }) => {
                if (request.method() === 'POST' && !request.url().includes('/intake/')) {
                    writes.push(request.url());
                }
            };
            page.on('request', watch);
            await preview.getByTestId('ea-intake-action-travel').click();
            await expect(preview).toHaveCount(0);

            const carried = main.getByTestId('ea-travel-intake-file');
            await expect(carried).toContainText(filename);
            expect(writes).toEqual([]);

            const vehicle = main.getByLabel('Fahrzeug');
            await expect(vehicle.locator('option').first()).toBeAttached();
            await main.getByLabel('Kilometer').fill('120');
            await main.getByLabel('Reisetage', { exact: true }).fill('2');
            await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();
            await expect(main.getByTestId('ea-travel-result')).toBeVisible();
            // Die OCR-Rechnungsnummer darf die eigene Belegnummer nicht belegen.
            await expect(main.getByLabel('Belegnummer', { exact: true })).toHaveValue('');

            const upload = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/ocr'));
            const saved = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/travel'));

            await main.getByRole('button', { name: 'Reise speichern', exact: true }).click();

            expect((await upload).status()).toBe(201);
            const saveResponse = await saved;
            expect(saveResponse.status()).toBe(201);
            const body = await saveResponse.json() as {
                trip: { id: number; document_id: number | null; document_name: string | null; receipt_no: string };
            };
            expect(body.trip.document_id).not.toBeNull();
            expect(body.trip.document_name).toBe(filename);
            // Die Reise behält ihre eigene Nummer; die OCR-Belegnummer wird
            // nicht übernommen (hier: serverseitig vergebener A-Kreis).
            expect(body.trip.receipt_no).toMatch(/^A-\d{4}-\d{3}$/);
            expect(body.trip.receipt_no).not.toContain(filename);

            await expect(main.getByTestId('ea-travel-save-message'))
                .toContainText(`Beleg ${filename} verknüpft.`);
            await expect(main.getByTestId(`ea-travel-trip-document-${body.trip.id}`))
                .toContainText(`Beleg: ${filename}`);
            await expect(carried).toHaveCount(0);
            page.off('request', watch);
        });
});
