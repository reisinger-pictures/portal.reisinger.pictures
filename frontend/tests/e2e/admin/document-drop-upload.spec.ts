import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../helpers/E2ESessionHelper';
import { SidebarHelper } from '../helpers/SidebarHelper';

/**
 * #297 — drag & drop as an additional starting action for document uploads,
 * in a B2B document flow (manual invoice import) and an EA booking flow
 * (Beleg upload). The native picker stays in both flows and is checked as the
 * keyboard/pointer equivalent. All view locators are scoped to `<main>`
 * (D-10); only the toast host is global, as in the existing document specs.
 *
 * Playwright cannot run locally on this host (RAM gate) — CI is the gate.
 */
test.describe('Dokument-Upload per Drag & Drop (#297)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    /**
     * Playwright's `dispatchEvent` has no `dataTransfer`; build a real
     * DragEvent with a DataTransfer in the page, like the #290 intake spec.
     */
    async function dropFile(
        page: Page,
        selector: string,
        name: string,
        mimeType: string,
        bytes: Buffer,
    ) {
        await page.evaluate(({selector, name, mimeType, base64}) => {
            const binary = atob(base64);
            const content = Uint8Array.from(binary, (character) => character.charCodeAt(0));
            const file = new File([content], name, {type: mimeType});
            const dataTransfer = new DataTransfer();
            dataTransfer.items.add(file);
            const target = document.querySelector(selector);
            if (!target) throw new Error('Drop-Zone nicht gefunden');
            target.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles: true, cancelable: true}));
        }, {selector, name, mimeType, base64: bytes.toString('base64')});
    }

    test('B2B: Angebot per Drop in die manuelle Rechnung importieren',
        { tag: ['@feature:document-drop-upload'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            await new SidebarHelper(page).navigateTo('Manuelle Rechnung');
            const main = page.getByRole('main');
            await expect(main.getByRole('heading', {name: /Manuelle Rechnung/})).toBeVisible();
            await expect(main.getByTestId('manual-invoice-dropzone')).toBeVisible();
            // Der ursprüngliche Picker bleibt vorhanden und bedienbar. Das
            // `getByLabel` findet das versteckte `<input>`, nicht das Label —
            // Sichtbarkeit gilt daher dem Label, dem Input nur die Anwesenheit.
            await expect(main.locator('label').filter({ hasText: 'Angebot importieren (.pdf)' })).toBeVisible();
            await expect(main.getByLabel('Angebot importieren (.pdf)')).toBeAttached();

            const now = new Date();
            // #404: das Angebotsdatum darf nicht in der Zukunft liegen — der
            // erste Tag des laufenden Monats ist immer erlaubt.
            const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
            // `due_date` steuert die JWT-`exp` des eingebetteten Angebots
            // (features/infrastructure/18): ein Datum in der Vergangenheit
            // (z. B. der Monatserste) macht das frisch erzeugte PDF beim
            // Import sofort zu einem abgelaufenen Angebot. Das Zahlungsziel
            // bleibt laut #404 frei — wie im Backend-Test +30 Tage.
            const due = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 30);
            const dueDate = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
            const generated = await page.request.post('/api/management/invoices/manual', {
                data: {
                    type: 'offer',
                    invoice_number: `A-DROP-${Date.now()}`,
                    date,
                    due_date: dueDate,
                    customer_name: 'Drop E2E',
                    items: [{type: 'item', description: 'Drop Position', price: 14900, qty: 100}],
                },
                headers: {'Accept': 'application/pdf', ...await browserAuthHeadersFromPage(page)},
            });
            expect(generated.status(), await generated.text()).toBe(200);

            await dropFile(
                page,
                'main [data-testid="manual-invoice-dropzone"]',
                'angebot-drop.pdf',
                'application/pdf',
                await generated.body(),
            );

            await expect(page.locator('.toast')).toContainText('Angebotsdaten erfolgreich übernommen!', {timeout: 15000});
            await expect(main.locator('.form-control')
                .filter({hasText: 'Name / Ansprechpartner'}).locator('input')).toHaveValue('Drop E2E');
        });

    test('EA: Beleg per Drop in den Upload übernehmen und buchen',
        { tag: ['@feature:document-drop-upload'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            await new SidebarHelper(page).navigateTo('EA Rechnung');
            const main = page.getByRole('main');
            await page.getByRole('tab', {name: 'Belege', exact: true}).click();
            await expect(main.getByRole('heading', {name: 'Belege', exact: true})).toBeVisible({timeout: 30000});

            const zone = main.getByTestId('ea-document-upload-dropzone');
            await expect(zone).toBeVisible();
            // Der native Picker bleibt auch hier die Tastatur-Äquivalenz.
            await expect(main.getByLabel('Datei auswählen', {exact: true})).toBeVisible();

            const filename = `beleg-drop-${Date.now()}.pdf`;
            await dropFile(
                page,
                'main [data-testid="ea-document-upload-dropzone"]',
                filename,
                'application/pdf',
                Buffer.from('%PDF-1.4\n%%EOF'),
            );

            await expect(main.getByText(filename)).toBeVisible();
            await main.getByRole('textbox', {name: 'Belegnummer'}).fill(`R-DROP-${Date.now()}`);
            const upload = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().endsWith('/api/management/ea/documents/ocr'));
            await main.getByTestId('ea-document-upload-submit').click();

            const response = await upload;
            expect(response.status(), await response.text()).toBe(201);
            const body = await response.json() as {document: {original_name: string}};
            expect(body.document.original_name).toBe(filename);
        });
});
