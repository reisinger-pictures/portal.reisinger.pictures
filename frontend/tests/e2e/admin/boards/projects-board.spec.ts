import { test, expect, type Page } from '@playwright/test';
import { extractCookieHeader } from '../../helpers/E2ECookieJar';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';
import { KanbanHelper } from '../../helpers/KanbanHelper';
import {browserAuthHeaders, browserAuthHeadersFromRequest} from '../../helpers/BrowserAuthHeaders';

test.describe('Projekte-Board (Admin)', {lock: 'board-workflow'}, () => {
    // Board-Mutationen verändern das Board live (Karten werden eingefügt/verschoben)
    // und die Tests teilen sich dieselbe (dirty) DB + dieselbe Anfrage-Spalte.
    // Der benannte Playwright-Lock serialisiert alle Board-Mutationen über
    // Dateien, Worker und Projekte hinweg; andere Suites laufen parallel.
    // Siehe features/b2b/11-kanban-board.md (DnD) und #432.

    let helper: E2ESessionHelper;
    let admin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        admin = await helper.createIsolatedUser('admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function setup(page: Page, user: { email: string; password: string }, menuText = 'Projekte', headerText = 'Projekte') {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const kanban = new KanbanHelper(page);
        await auth.login(user.email, user.password);
        await sidebar.navigateTo(menuText);
        await expect(page.locator('main h1')).toContainText(headerText, { timeout: 15000 });
        return { kanban };
    }

    /**
     * Speichert das Create-Modal und wartet auf die POST-Response.
     *
     * Der Listener wird hier VOR dem Klick registriert: `waitForCreate` hängt
     * den `page`-Listener synchron beim Aufruf an, und `Promise.all` wertet
     * seine Argumente links nach rechts aus. Das ist zwingend — der Board-POST
     * ist schnell genug, dass die Response häufig schon da ist, bevor
     * `kanban.submit()` zurückkehrt. Ein `await submit(); await waitForCreate()`
     * kann die Response dann prinzipiell nicht mehr beobachten und verbrennt
     * sein komplettes Budget, obwohl die Mutation erfolgreich war (der
     * Zeitpunkt-Snapshot zeigte die neue Karte bereits auf dem Board und das
     * Modal geschlossen). Das ist kein Timing-Problem, sondern ein
     * Registrierungsproblem — ein größerer Timeout hätte es nur kaschiert.
     */
    function submitAndAwaitCreate(kanban: KanbanHelper) {
        return Promise.all([
            kanban.waitForCreate('/api/management/workflow/projects'),
            kanban.submit(),
        ]);
    }

    test('Admin wird das Projekte-Board mit allen Spalten angezeigt', { tag: ['@smoke'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        await kanban.expectColumn('Anfrage');
        await kanban.expectColumn('Angebot');
        await kanban.expectColumn('Beauftragt');
        await kanban.expectColumn('Rechnung');
        await kanban.expectColumn('Bezahlt');
        await kanban.expectColumn('Veröffentlicht');
        await kanban.expectColumn('Abgeschlossen');
        await kanban.expectColumn('Storniert');
    });

    test('Pflichtfeld-Validierung: Kundenname ist erforderlich', { tag: ['@smoke'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.submit();
        await kanban.expectFieldError('Kundenname', 'Kundenname ist erforderlich');
    });

    test('Admin legt ein neues Projekt an (client_name required)', { tag: ['@smoke'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `E2E Projekt ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await kanban.fillField('Preis', '150,00');
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('.toast')).toContainText('Projekt angelegt');
        await kanban.modalIsClosed();
        await kanban.expectColumn('Anfrage');
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();
    });

    test('Projekt-Dialog verwirft Eingaben erst nach Bestätigung (Escape)', { tag: ['@regression', '@feature:ux-m01'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `Dirty Projekt ${Math.random().toString(36).substring(2, 8)}`;
        const main = page.locator('main');
        const modal = main.locator('.modal-open');
        const confirmModal = page.locator('.modal-global');
        const clientNameField = () => modal.locator('.form-control:has-text("Kundenname")').first().locator('input').first();

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await clientNameField().fill(clientName);

        // Abbrechen im Bestätigungsdialog: das Projekt-Dialog bleibt mit allen
        // Eingaben offen, statt sie still zu verwerfen.
        await page.keyboard.press('Escape');
        await expect(confirmModal).toBeVisible();
        await expect(confirmModal).toContainText('Ungespeicherte Änderungen');
        await confirmModal.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(confirmModal).toHaveCount(0);
        await expect(modal).toBeVisible();
        await expect(clientNameField()).toHaveValue(clientName);

        // Verwerfen: der Dialog schließt und ein neuer Dialog startet leer.
        // Fokus bewusst wieder ins Eingabefeld setzen, damit Escape sicher beim
        // Projekt-Dialog ankommt, auch wenn der Bestätigungsdialog ihn gerade
        // zurückgegeben hat.
        await clientNameField().click();
        await page.keyboard.press('Escape');
        await expect(confirmModal).toBeVisible();
        await confirmModal.getByRole('button', { name: 'Verwerfen' }).click();
        await expect(modal).toHaveCount(0);

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await expect(clientNameField()).toHaveValue('');
        await clientNameField().fill(clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('.toast')).toContainText('Projekt angelegt');
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();
    });

    test('Admin löscht ein Projekt mit Bestätigung', { tag: ['@regression', '@feature:kanban'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `Lösch Projekt ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();

        const card = page.locator('main').getByText(clientName, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        await card.getByRole('button').first().click();

        const confirmModal = page.locator('.modal-global');
        await expect(confirmModal).toBeVisible();
        // Promise VOR dem Klick registrieren — sonst verpasst waitForResponse die
        // (schnelle) DELETE-Response (Race: Board leer, aber Response schon weg).
        const deletePromise = kanban.waitForDelete('/api/management/workflow/projects');
        await confirmModal.getByRole('button', { name: 'Löschen' }).click();
        await deletePromise;

        await expect(page.locator('.toast')).toContainText('Projekt gelöscht');
        await expect(page.locator('main').getByText(clientName, { exact: false })).toHaveCount(0, { timeout: 10000 });
    });

    // This is the sole browser-level native DnD regression. All other status
    // transitions intentionally use the semantic status select below.
    test('Admin verschiebt ein Projekt per Drag & Drop in eine andere Spalte', { tag: ['@regression', '@feature:kanban'] }, async ({ page }) => {
        test.skip(test.info().project.name !== 'Desktop Chrome', 'Drag & Drop ist nur am Desktop verfügbar');
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const { kanban } = await setup(page, superAdmin, 'Workflow', 'Workflow');
        const clientName = `Drag Projekt ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();

        await kanban.dragCard(clientName, 'Beauftragt');

        await kanban.expectColumn('Beauftragt');
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();
    });

    test('Admin verschiebt ein Projekt semantisch in die Storniert-Spalte', { tag: ['@regression', '@feature:kanban'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const { kanban } = await setup(page, superAdmin, 'Workflow', 'Workflow');
        const clientName = `Storno ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();

        await kanban.selectCardStatus(clientName, 'Storniert');

        await kanban.expectColumn('Storniert');
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();
    });

    test('Admin verschiebt ein Projekt über das Karten-Status-Select (Mobile-Fallback, funktioniert auf allen Geräten)', { tag: ['@regression', '@feature:kanban'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `Select Projekt ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();

        await kanban.selectCardStatus(clientName, 'Beauftragt');

        await kanban.expectColumn('Beauftragt');
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();
    });

    test('Admin löscht ein storniertes Projekt mit Bestätigung', { tag: ['@regression', '@feature:kanban'] }, async ({ page }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        const { kanban } = await setup(page, superAdmin, 'Workflow', 'Workflow');
        const clientName = `Storno Del ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('main').getByText(clientName, { exact: false }).first()).toBeVisible();

        await kanban.selectCardStatus(clientName, 'Storniert');

        const card = page.locator('main').getByText(clientName, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        await card.getByRole('button').first().click();

        const confirmModal = page.locator('.modal-global');
        await expect(confirmModal).toBeVisible();
        // Promise VOR dem Klick registrieren (Race: DELETE-Response schneller als Listener).
        const deletePromise = kanban.waitForDelete('/api/management/workflow/projects');
        await confirmModal.getByRole('button', { name: 'Löschen' }).click();
        await deletePromise;

        await expect(page.locator('.toast')).toContainText('Projekt gelöscht');
        await expect(page.locator('main').getByText(clientName, { exact: false })).toHaveCount(0, { timeout: 10000 });
    });

    test('Admin legt ein Projekt mit Notiz an und sieht die Vorschau mit Tooltip auf der Karte', { tag: ['@feature:kanban'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `Notiz Projekt ${Math.random().toString(36).substring(2, 8)}`;
        const note = 'Interne Notiz für die Kartenvorschau';

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await kanban.fillField('Notiz', note);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('.toast')).toContainText('Projekt angelegt');
        await kanban.modalIsClosed();

        const card = page.locator('main').getByText(clientName, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        const notePreview = card.getByText(note, { exact: true });
        await expect(notePreview).toBeVisible();
        await expect(notePreview).toHaveAttribute('data-tip', note);
        await expect(notePreview).toHaveClass(/tooltip/);
    });

    test('Admin sieht auf der Karte das Zugewiesen-Badge mit dem Owner-Namen', { tag: ['@feature:kanban'] }, async ({ page }) => {
        const { kanban } = await setup(page, admin);
        const clientName = `Badge Projekt ${Math.random().toString(36).substring(2, 8)}`;

        await kanban.openCreateModal('Anfrage', 'Neues Projekt');
        await kanban.fillField('Kundenname', clientName);
        await submitAndAwaitCreate(kanban);
        await expect(page.locator('.toast')).toContainText('Projekt angelegt');
        await kanban.modalIsClosed();

        const card = page.locator('main').getByText(clientName, { exact: false }).first()
            .locator('xpath=ancestor::div[contains(@class,"card")][1]');
        const assigneeBadge = card.locator('.badge.badge-outline');
        await expect(assigneeBadge).toHaveCount(1);
        await expect(assigneeBadge).toHaveText(/E2E admin/);
    });

    test('Super-Admin dropt ein Angebot-PDF auf das Board und das Projekt-Formular wird mit Kundenname & E-Mail vorbefüllt', { tag: ['@feature:admin:projects'] }, async ({ page, request }) => {
        // extract-offer (Drop-Extraktion) + invoices/manual (PDF-Erzeugung) erfordern is_super_admin.
        // Ein super_admin sieht den Board-Eintrag als "Workflow" (Sidebar.tsx), nicht "Projekte".
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await setup(page, superAdmin, 'Workflow', 'Workflow');

        // 1) Echtes Angebot-PDF mit eingebettetem Kundenname/-E-Mail über das Backend erzeugen.
        const loginApi = await request.post('/api/auth/login', {
            data: { email: superAdmin.email, password: superAdmin.password },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        if (!loginApi.ok()) throw new Error(`Admin login failed: ${await loginApi.text()}`);
        const cookie = extractCookieHeader(loginApi);
        if (!cookie) throw new Error('Admin login response did not contain an auth cookie');

        const customerName = `Drop Kunde ${Math.random().toString(36).substring(2, 8)}`;
        const customerEmail = `drop-kunde-${Math.random().toString(36).substring(2, 8)}@example.com`;

        const pdfRes = await request.post('/api/management/invoices/manual', {
            data: {
                type: 'offer',
                invoice_number: 'O-DROP-001',
                date: '2026-08-19',
                due_date: '2026-12-31',
                customer_name: customerName,
                customer_email: customerEmail,
                items: [{ type: 'item', description: 'Fotografie', price: 250, qty: 1 }],
            },
            headers: { 'Accept': 'application/pdf', 'Cookie': cookie, ...browserAuthHeaders(cookie)},
        });
        expect(pdfRes.status()).toBe(200);
        const pdfBase64 = (await pdfRes.body()).toString('base64');

        // 2) Native Drop-Simulation: Playwright kennt KEIN dataTransfer in dispatchEvent,
        //    daher echtes DragEvent + DataTransfer im Browser-Kontext aufbauen.
        await page.evaluate(({ selector, fileName, fileBase64 }) => {
            const bytes = Uint8Array.from(atob(fileBase64), (c) => c.charCodeAt(0));
            const file = new File([bytes], fileName, { type: 'application/pdf' });
            const dt = new DataTransfer();
            dt.items.add(file);
            const target = document.querySelector(selector);
            if (!target) throw new Error(`Drop-Target ${selector} nicht gefunden`);
            target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }, { selector: 'main .kanban-grid', fileName: 'angebot.pdf', fileBase64: pdfBase64 });

        // 3) Modal öffnet sich und ist mit den aus dem PDF extrahierten Feldern vorbefüllt.
        const modal = page.locator('.modal-open');
        await expect(modal).toBeVisible({ timeout: 20000 });

        const nameInput = modal.locator('.form-control:has-text("Kundenname")').first().locator('input');
        const emailInput = modal.locator('.form-control:has-text("E-Mail")').first().locator('input');

        await expect(nameInput).toHaveValue(customerName, { timeout: 10000 });
        await expect(emailInput).toHaveValue(customerEmail, { timeout: 10000 });

        await modal.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(modal).toHaveCount(0, { timeout: 5000 });
    });

    // PB-01 (#400): the picker behind the visible "Angebot importieren"
    // button is the mobile-primary path — prove it feeds the same
    // extraction as the drop (the drop test above cannot reach touch).
    test('Super-Admin importiert ein Angebots-PDF über den sichtbaren Picker-Button und das Formular wird vorbefüllt (PB-01)', { tag: ['@feature:admin:projects', '@mobile'] }, async ({ page, request }) => {
        const superAdmin = await helper.createIsolatedUser('super_admin');
        await setup(page, superAdmin, 'Workflow', 'Workflow');

        const loginApi = await request.post('/api/auth/login', {
            data: { email: superAdmin.email, password: superAdmin.password },
            headers: { 'Accept': 'application/json', ...await browserAuthHeadersFromRequest(request) },
        });
        if (!loginApi.ok()) throw new Error(`Admin login failed: ${await loginApi.text()}`);
        const cookie = extractCookieHeader(loginApi);
        if (!cookie) throw new Error('Admin login response did not contain an auth cookie');

        const customerName = `Picker Kunde ${Math.random().toString(36).substring(2, 8)}`;
        const customerEmail = `picker-kunde-${Math.random().toString(36).substring(2, 8)}@example.com`;

        const pdfRes = await request.post('/api/management/invoices/manual', {
            data: {
                type: 'offer',
                invoice_number: 'O-PICKER-001',
                date: '2026-08-19',
                due_date: '2026-12-31',
                customer_name: customerName,
                customer_email: customerEmail,
                items: [{ type: 'item', description: 'Fotografie', price: 250, qty: 1 }],
            },
            headers: { 'Accept': 'application/pdf', 'Cookie': cookie, ...browserAuthHeaders(cookie) },
        });
        expect(pdfRes.status()).toBe(200);
        const pdfBuffer = await pdfRes.body();

        const upload = page.locator('main').getByTestId('projects-board-offer-upload');
        await expect(upload).toBeVisible({ timeout: 15000 });
        await expect(upload).toContainText('Angebot importieren (.pdf)');
        const uploadBox = await upload.boundingBox();
        expect(uploadBox).not.toBeNull();
        expect(uploadBox?.height).toBeGreaterThanOrEqual(44);
        await page.locator('main').getByTestId('projects-board-offer-file').setInputFiles({
            name: 'angebot.pdf',
            mimeType: 'application/pdf',
            buffer: pdfBuffer,
        });

        const modal = page.locator('.modal-open');
        await expect(modal).toBeVisible({ timeout: 20000 });
        const nameInput = modal.locator('.form-control:has-text("Kundenname")').first().locator('input');
        const emailInput = modal.locator('.form-control:has-text("E-Mail")').first().locator('input');
        await expect(nameInput).toHaveValue(customerName, { timeout: 10000 });
        await expect(emailInput).toHaveValue(customerEmail, { timeout: 10000 });
        await modal.getByRole('button', { name: 'Abbrechen' }).click();
        await expect(modal).toHaveCount(0, { timeout: 5000 });
    });
});
