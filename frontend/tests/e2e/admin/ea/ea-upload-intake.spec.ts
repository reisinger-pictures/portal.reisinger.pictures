import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #290/#296 — EA-Upload: markierte Rechnung → serverseitige Übernahme,
 * unbekannte Datei → Vorschau → Ziel-Dialog. Es wird lokal kein Playwright
 * gefahren (RAM-Gate); dies ist das CI-Gate. Alle Locatoren bleiben auf `<main>`.
 */
test.describe('EAR Upload-Intake (#290/#296)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openBookings(page: Page) {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        // Der Standardbereich ist „Buchungen"; der Tab-Strip liegt außerhalb
        // von <main> und wird deshalb nicht über einen ungescopten Locator
        // bedient. Der main-scope Heading beweist den geladenen Bereich.
        await expect(main.getByRole('heading', { name: 'Buchungen' })).toBeVisible();
        await expect(main.getByRole('button', { name: 'Datei hochladen' })).toBeVisible();
        await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
        return main;
    }

    /** Ein 1×1-PNG mit einmaligem Anhang; der Inhalt ist bewusst kein Beleg. */
    function unknownPng(): Buffer {
        const base = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
            'base64',
        );
        return Buffer.concat([base, Buffer.from(`\n<!-- intake-e2e-${Date.now()}-${Math.random()} -->`)]);
    }

    test('Picker übernimmt eine markierte Rechnung ohne zweiten Buchungspfad',
        { tag: ['@feature:ea-upload-intake'] }, async ({ page }) => {
            const main = await openBookings(page);
            const now = new Date();
            const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-14`;
            const invoiceNumber = `R-E2E-${Date.now()}`;

            // Echtes Rechnungs-PDF mit gültigem %EAINVOICE:-Marker vom Backend erzeugen.
            const generated = await page.request.post('/api/management/invoices/manual', {
                data: {
                    type: 'invoice',
                    invoice_number: invoiceNumber,
                    date,
                    due_date: date,
                    customer_name: 'Upload E2E',
                    items: [{ type: 'item', description: 'Rechnungsupload', price: 14900, qty: 1 }],
                },
                headers: { 'Accept': 'application/pdf', ...await browserAuthHeadersFromPage(page) },
            });
            expect(generated.status(), await generated.text()).toBe(200);
            const pdf = await generated.body();

            const takeover = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/manual-invoice'));

            // Der versteckte Input trägt bewusst „Datei auswählen", damit der
            // sichtbare Button der einzige „Datei hochladen" bleibt (F4).
            await main.getByLabel('Datei auswählen').setInputFiles({
                name: `${invoiceNumber}.pdf`,
                mimeType: 'application/pdf',
                buffer: pdf,
            });

            const response = await takeover;
            expect(response.status()).toBe(200);
            const body = await response.json() as { status: 'booked' | 'replay'; amount_cents: number };
            expect(['booked', 'replay']).toContain(body.status);
            expect(body.amount_cents).toBe(14900);

            // Der Erfolg wird am main-scope Ergebnis geprüft, nicht am globalen
            // Toast-Host: genau eine Einnahme mit dieser Rechnungsnummer und
            // dem Betrag als deutschem Euro-Text in ganzen Cent.
            await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
            const incomeSection = main.getByTestId('ea-entries-section-income');
            const bookedRow = incomeSection
                .getByTestId('ea-entry-receipt')
                .filter({ hasText: invoiceNumber })
                .locator('xpath=ancestor::tr');
            await expect(bookedRow).toHaveCount(1);
            await expect(bookedRow).toContainText(/149,00/);
        });

    test('unbekannte Datei per Drop → Vorschau → Ausgabe-Dialog bucht nichts',
        { tag: ['@feature:ea-upload-intake'] }, async ({ page }) => {
            const main = await openBookings(page);
            const filename = `unbekannt-${Date.now()}.png`;
            const buffer = unknownPng();

            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));

            // Echter Drag & Drop: Playwright kennt kein dataTransfer in dispatchEvent,
            // daher ein DragEvent mit DataTransfer im Browser aufbauen.
            await page.evaluate(({ selector, name, base64 }) => {
                const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
                const file = new File([bytes], name, { type: 'image/png' });
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(file);
                const target = document.querySelector(selector);
                if (!target) throw new Error('Drop-Zone nicht gefunden');
                target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
            }, {
                selector: 'main [data-testid="ea-upload-dropzone"]',
                name: filename,
                base64: buffer.toString('base64'),
            });

            const decision = await classify;
            expect(decision.status()).toBe(200);
            expect((await decision.json() as { kind: string }).kind).toBe('preview');

            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();
            await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
            await expect(preview.getByTestId('ea-intake-suggestions')).toContainText('Vorschlag — keine Buchungsquelle');

            await preview.getByTestId('ea-intake-action-expense').click();
            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog).toBeVisible();
            await expect(preview).toHaveCount(0);
            await expect(dialog.getByLabel('Beschreibung')).toHaveValue(filename.replace(/\.png$/, ''));
            await expect(dialog.getByLabel('Betrag (€)')).toHaveValue('0,00');

            // Nur der Ziel-Dialog bucht — das bloße Öffnen lässt keine Buchung entstehen.
            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
            expect(entriesResponse.ok()).toBe(true);
            const entries = await entriesResponse.json() as { entries: Array<{ description?: string | null }> };
            expect(entries.entries.some((entry) => entry.description === filename.replace(/\.png$/, ''))).toBe(false);
        });

    test('Drop außerhalb der kleinen Zone auf dem Buchungen-Tab öffnet die Vorschau',
        { tag: ['@feature:document-drop-upload'] }, async ({ page }) => {
            const main = await openBookings(page);
            const filename = `flaeche-${Date.now()}.png`;
            const buffer = unknownPng();

            const classify = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/intake/classify'));

            // Die Ausgaben-Überschrift liegt innerhalb der Buchungsfläche, aber
            // außerhalb der kleinen `ea-upload-dropzone`. Der Drop muss dort
            // trotzdem den Intake-Vorschau-Dialog öffnen.
            await page.evaluate(({ selector, name, base64 }) => {
                const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
                const file = new File([bytes], name, { type: 'image/png' });
                const dataTransfer = new DataTransfer();
                dataTransfer.items.add(file);
                const target = document.querySelector(selector);
                if (!target) throw new Error('Buchungsfläche nicht gefunden');
                target.dispatchEvent(new DragEvent('dragover', { dataTransfer, bubbles: true, cancelable: true }));
                target.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }));
            }, {
                selector: 'main [data-testid="ea-entries-section-expense"]',
                name: filename,
                base64: buffer.toString('base64'),
            });

            const decision = await classify;
            expect(decision.status()).toBe(200);
            const preview = main.getByTestId('ea-intake-preview-dialog');
            await expect(preview).toBeVisible();
            await expect(preview.getByTestId('ea-intake-preview-filename')).toHaveText(filename);
            await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
        });
});
