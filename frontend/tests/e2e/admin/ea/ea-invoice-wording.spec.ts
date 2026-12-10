import { test, expect, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

// RE-10: die Vorschau reserviert nichts; die Nummer wird erst beim
// Generieren verbindlich reserviert (Wortlaut wie im Produkt).
const SUGGESTION_HINT = 'Die Nummer ist ein Vorschlag des Servers und wird erst beim Generieren reserviert.';
const DUE_TEXT = 'Zahlbar sofort nach Erhalt der Rechnung.';

interface Preparation {
    id: number;
    // #384: null bis die Abschlussvorbereitung die Nummer vergibt.
    invoice_number: string | null;
    amount_cents: number;
    paid_at: string | null;
}

interface BookedEntry {
    id: number;
    receipt_no: string | null;
    amount_cents: number;
    external_id: string | null;
}

const jsonHeaders = async (page: Page) => ({
    ...await browserAuthHeadersFromPage(page),
    'Accept': 'application/json',
});

/**
 * #199 (F10) und D-132 (#290): die Wortwahl hat zwei Orte. In der EA-Buchhaltung
 * ist „Datei hochladen" der Einstieg für Rechnungen; der Launcher
 * „Rechnung vorbereiten" existiert nicht mehr. Die Rechnungsdaten selbst
 * gehören ins getrennte Manuelle-Rechnungs-Formular mit „Rechnungsdetails" und
 * dem Fälligkeitstext. Der ehemalige Vorbereitungsdialog ist nicht mehr
 * erreichbar; die zwei von ihm gedeckten Serververträge (verbindliche
 * R-Nummer, Buchung erst mit Zahlungsdatum) bleiben unten über dieselben
 * Endpunkte geprüft. Vorbereitung und Mark-paid sind damit API-only
 * (kein UI-Einstieg mehr, D-132) und werden hier bzw. in
 * `ea-invoice-correction.spec.ts` über die Endpunkte geprüft; der manuelle
 * Rechnungs-Download (#402/Item 13) läuft dagegen über das echte Formular.
 */
test.describe('EA Rechnung einheitliche Wortwahl (#199, D-132)', {lock: ['ea-month-2026-06', 'ea-number-series-2026']}, () => {
    // Serial: beide Fälle lesen den shared non-reserving next-number-Zähler;
    // parallele Worker könnten denselben Vorschlag sehen und verbrauchen.
    test.describe.configure({ mode: 'serial' });

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Upload ist der Rechnungseintritt; das Formular heißt „Rechnungsdetails" und nennt den Fälligkeitstext',
        { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const sidebar = new SidebarHelper(page);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            // Die Tab-Leiste steht als Geschwister von <main>; nur der
            // Tab-Locator ist seitenweit, alle geprüften Elemente bleiben im
            // <main>-Scope.
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();

            await expect(main.getByRole('button', { name: 'Datei hochladen' })).toBeVisible({ timeout: 20_000 });
            await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
            await expect(main.getByRole('button', { name: 'Rechnung vorbereiten' })).toHaveCount(0);
            await expect(main.getByRole('button', { name: 'Rechnung erstellen' })).toHaveCount(0);

            // Das getrennte Formular trägt die Rechnungswortwahl: kein
            // vorbereiteter Dialog mit Zahlungsdatum, sondern Rechnungsdetails
            // mit deutschem Zahlungsziel/Fälligkeitstext.
            // Deep-Link statt SidebarHelper: /steuern mountet mit „Monate" ein
            // zweites complementary-Landmark, das den generischen
            // Sidebar-Locator mehrdeutig macht (wie in ea-booking-dialogs).
            await page.goto('/admin-manual-invoice');
            await expect(page).toHaveURL(/.*\/admin-manual-invoice/);
            await expect(main.getByRole('heading', { name: 'Rechnungsdetails' })).toBeVisible({ timeout: 20_000 });
            const belegnummer = main.locator('.form-control').filter({ hasText: 'Belegnummer' }).locator('input');
            await expect(belegnummer).toHaveValue(/^R-\d{4}-\d{3,}$/);
            await expect(main.getByText(SUGGESTION_HINT, { exact: true })).toBeVisible();
            await expect(main.locator('.form-control').filter({ hasText: 'Rechnungsdatum' })).toBeVisible();
            await expect(main.locator('.form-control').filter({ hasText: 'Zahlungsziel / Fälligkeitstext' })).toBeVisible();
            await expect(main.getByText(DUE_TEXT, { exact: true })).toBeVisible();
        });

    // #265/#384: die Vorschau ist ein unverbindlicher Vorschlag. Die Nummer
    // entsteht weder beim Anlegen noch aus der Eingabe des Clients, sondern
    // ausschließlich in der Abschlussvorbereitung.
    test('#265/#384: die R-Nummer entsteht erst in der Abschlussvorbereitung und erscheint danach in der Liste',
        { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = await jsonHeaders(page);
            const year = 2026;

            const previewResponse = await page.request.get(
                `/api/management/ea/invoice-preparations/next-number?year=${year}`, { headers });
            expect(previewResponse.status(), await previewResponse.text()).toBe(200);
            const preview = await previewResponse.json() as { invoice_number: string };
            expect(preview.invoice_number).toMatch(/^R-\d{4}-\d{3,}$/);
            expect(preview.invoice_number.startsWith(`R-${year}-`)).toBe(true);

            // Der Schreibpfad übernimmt den Vorschlag nicht verbindlich; die
            // mitgelieferte Nummer wird verworfen.
            const created = await page.request.post('/api/management/ea/invoice-preparations', {
                headers,
                data: {
                    invoice_number: preview.invoice_number,
                    year,
                    month: 6,
                    day: 14,
                    amount_cents: 14900,
                    note: 'E2E Wortwahl',
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            const createdBody = await created.json() as { preparation: Preparation };
            expect(createdBody.preparation.invoice_number).toBeNull();
            expect(createdBody.preparation.paid_at).toBeNull();

            const list = await page.request.get(`/api/management/ea/invoice-preparations?year=${year}`, { headers });
            expect(list.status(), await list.text()).toBe(200);
            const listBody = await list.json() as { preparations: Preparation[] };
            expect(listBody.preparations.some((entry) =>
                entry.id === createdBody.preparation.id && entry.invoice_number === null)).toBe(true);

            // Das Anlegen reserviert nichts: dieselbe Vorschau bleibt möglich.
            const nextResponse = await page.request.get(
                `/api/management/ea/invoice-preparations/next-number?year=${year}`, { headers });
            expect(nextResponse.status(), await nextResponse.text()).toBe(200);
            const next = await nextResponse.json() as { invoice_number: string };
            expect(next.invoice_number).toBe(preview.invoice_number);

            // Erst die Abschlussvorbereitung vergibt die Nummer.
            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: { year, month: 6 },
            });
            expect(prepared.status(), await prepared.text()).toBe(200);

            const afterList = await page.request.get(`/api/management/ea/invoice-preparations?year=${year}`, { headers });
            expect(afterList.status(), await afterList.text()).toBe(200);
            const afterBody = await afterList.json() as { preparations: Preparation[] };
            const assigned = afterBody.preparations.find((entry) => entry.id === createdBody.preparation.id);
            expect(assigned?.invoice_number).toMatch(new RegExp(`^R-${year}-\\d{3,}$`));

            // Nach der Vergabe darf die nächste Vorschau sie nicht erneut anbieten.
            const followingResponse = await page.request.get(
                `/api/management/ea/invoice-preparations/next-number?year=${year}`, { headers });
            expect(followingResponse.status(), await followingResponse.text()).toBe(200);
            const following = await followingResponse.json() as { invoice_number: string };
            expect(following.invoice_number).not.toBe(assigned?.invoice_number);
        });

    test('#104/#384: das Zahlungsdatum bucht die vorbereitete Rechnung und setzt „Bezahlt"; die R-Nummer folgt bei der Abschlussvorbereitung',
        { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            const headers = await jsonHeaders(page);
            const year = 2026;

            const previewResponse = await page.request.get(
                `/api/management/ea/invoice-preparations/next-number?year=${year}`, { headers });
            expect(previewResponse.status(), await previewResponse.text()).toBe(200);
            const preview = await previewResponse.json() as { invoice_number: string };
            expect(preview.invoice_number).toMatch(/^R-\d{4}-\d{3,}$/);

            const created = await page.request.post('/api/management/ea/invoice-preparations', {
                headers,
                data: {
                    invoice_number: preview.invoice_number,
                    year,
                    month: 6,
                    day: 14,
                    amount_cents: 14900,
                },
            });
            expect(created.status(), await created.text()).toBe(201);
            const createdBody = await created.json() as { preparation: Preparation };
            const id = createdBody.preparation.id;
            // #384: die mitgelieferte Nummer wird verworfen, vergeben wird später.
            expect(createdBody.preparation.invoice_number).toBeNull();
            expect(createdBody.preparation.paid_at).toBeNull();

            // Erst das Zahlungsdatum schaltet hart auf bezahlt und bucht —
            // die Vorbereitung allein ist keine Buchung. Die Buchung trägt
            // noch keine Nummer; ihre stabile Identität ist die Vorbereitung.
            const paid = await page.request.put(`/api/management/ea/invoice-preparations/${id}/mark-paid`, {
                headers,
                data: { paid_date: `${year}-06-20` },
            });
            expect(paid.status(), await paid.text()).toBe(200);
            const paidBody = await paid.json() as { preparation: Preparation; entry: BookedEntry | null };
            expect(paidBody.preparation.paid_at).not.toBeNull();
            expect(paidBody.entry?.receipt_no).toBeNull();
            expect(paidBody.entry?.external_id).toBe(`invoice-preparation:${id}`);
            expect(paidBody.entry?.amount_cents).toBe(14900);

            const entries = await page.request.get(`/api/management/ea/entries?year=${year}`, { headers });
            expect(entries.status(), await entries.text()).toBe(200);
            const entriesBody = await entries.json() as { entries: BookedEntry[] };
            const booked = entriesBody.entries.filter((entry) => entry.external_id === `invoice-preparation:${id}`);
            expect(booked).toHaveLength(1);
            expect(booked[0]!.amount_cents).toBe(14900);

            // Ein erneuter Zahlungsaufruf ist ein No-Op: keine zweite Buchung.
            const replay = await page.request.put(`/api/management/ea/invoice-preparations/${id}/mark-paid`, {
                headers,
                data: { paid_date: `${year}-06-20` },
            });
            expect(replay.status(), await replay.text()).toBe(200);
            const replayBody = await replay.json() as { entry: BookedEntry | null };
            expect(replayBody.entry?.id).toBe(paidBody.entry?.id);

            // Die Abschlussvorbereitung schreibt die R-Nummer auf die Buchung.
            const prepared = await page.request.post('/api/management/ea/closing-preparation', {
                headers,
                data: { year, month: 6 },
            });
            expect(prepared.status(), await prepared.text()).toBe(200);

            const after = await page.request.get(`/api/management/ea/entries?year=${year}`, { headers });
            expect(after.status(), await after.text()).toBe(200);
            const afterBody = await after.json() as { entries: BookedEntry[] };
            const afterBooked = afterBody.entries.filter((entry) => entry.external_id === `invoice-preparation:${id}`);
            expect(afterBooked).toHaveLength(1);
            expect(afterBooked[0]!.receipt_no).toMatch(new RegExp(`^R-${year}-\\d{3,}$`));
        });

    // #402/Item 13: der manuelle Rechnungs-Download über das echte Formular —
    // die Server-Vorschau steht im Request-Body, der Dateiname trägt die
    // reservierte Nummer (`Rechnung-R-<Jahr>-….pdf`).
    test('Manuelle Rechnung generiert die PDF mit der Vorschau-Nummer aus dem Formular',
        { tag: ['@feature:ea-invoice-wording'] }, async ({ page }) => {
            await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
            await page.goto('/admin-manual-invoice');
            const main = page.getByRole('main');
            await expect(main.getByRole('heading', { name: 'Rechnungsdetails' })).toBeVisible({ timeout: 20_000 });

            const belegnummer = main.locator('.form-control').filter({ hasText: 'Belegnummer' }).locator('input');
            await expect(belegnummer).toHaveValue(/^R-\d{4}-\d{3,}$/);
            const previewNumber = await belegnummer.inputValue();

            await main.locator('.form-control').filter({ hasText: 'Name / Ansprechpartner' }).locator('input')
                .fill(`E2E Download ${Date.now()}`);
            await main.locator('.form-control').filter({ hasText: 'Titel / Name' }).locator('input').first()
                .fill('E2E Download-Leistung');
            await main.locator('.form-control').filter({ hasText: 'Preis / Stück' }).locator('input').first()
                .fill('149,00');

            const downloadPromise = page.waitForEvent('download');
            const requestPromise = page.waitForRequest((request) =>
                request.method() === 'POST'
                && new URL(request.url()).pathname === '/api/management/invoices/manual');
            const generate = main.getByRole('button', { name: 'PDF Generieren' });
            await expect(generate).toBeEnabled();
            await generate.click();

            const [download, request] = await Promise.all([downloadPromise, requestPromise]);
            expect(download.suggestedFilename()).toMatch(/^Rechnung-R-\d{4}-\d{3,}\.pdf$/);
            const body = JSON.parse(request.postData() ?? '{}') as {invoice_number?: string};
            expect(body.invoice_number).toBe(previewNumber);
        });
});
