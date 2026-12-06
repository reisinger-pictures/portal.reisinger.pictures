import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';

/**
 * #129 / D-105: der Abschluss prüft dieselbe Belegvollständigkeit wie die
 * Signatur. Ein Monat mit einer Buchung ohne Beleg bleibt offen und die
 * Oberfläche nennt die fehlende Belegnummer auf Deutsch; sobald der Beleg
 * existiert, schließt derselbe Ablauf den Monat ab. D-135 lässt den Upload der
 * signierten Fassung selbst schließen; für eine Änderung danach wird der
 * auditierte Wiederöffnungs-Sonderweg benutzt.
 *
 * Die Buchung und ihr Beleg entstehen über die echten API-Endpunkte, weil das
 * Subjekt des Specs der Abschluss ist, nicht der Buchungsdialog. Bestätigt
 * wird der globale UIContext-Dialog; alle Panel-Locators bleiben auf <main>
 * gescoped (D-10).
 *
 * D-124/D-135 stellen die Vorbedingung: erst die signierte Monatsfassung
 * macht den Abschluss möglich, und das Berichtigungs-PDF entsteht seinerseits
 * nur für einen vollständigen Monat. Der Beleg-Gate wird an einem zunächst
 * vollständigen, signiert und damit geschlossenen Monat geprüft, der über
 * `/ea/month/reopen` wieder geöffnet und um eine beleglose Buchung ergänzt
 * wird; `ea-month-close.spec.ts` pinnt die Signatur-Sperre selbst.
 *
 * Das Wirtschaftsjahr ist pro Lauf eindeutig (2100 + Sekundenmodulo), weil ein
 * abgeschlossener Monat brandweit sperrt und ein früherer Lauf den Test sonst
 * blockiert; die beiden Fälle nutzen getrennte Monate (4 und 5, keine
 * Quartalsmonate wegen des SV-9225-Checks) und sind damit unabhängig
 * voneinander. Desktop only: der Abschluss wird einmal geprüft.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

test.describe('EAR Monatsabschluss verlangt die Beleglage (#129)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Monatsabschluss wird nur einmal geprüft');

    // Pro Lauf eindeutig: ein abgeschlossener Monat sperrt Schreibzugriffe,
    // also darf kein zweiter Lauf dasselbe Jahr verwenden.
    const uniqueYear = 2100 + (Math.floor(Date.now() / 1000) % 800);

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createEntry(page: Page, headers: Record<string, string>, month: number, receipt: string): Promise<void> {
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: uniqueYear,
                month,
                day: 4,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E Monatsabschluss',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
    }

    async function uploadReceipt(
        page: Page,
        headers: Record<string, string>,
        month: number,
        receipt: string,
    ): Promise<void> {
        // Eindeutige Bytes: der Upload ist per sha256 idempotent, ein zweiter
        // Lauf mit denselben Bytes träfe den Beleg des vorherigen Laufs.
        const unique = Buffer.concat([PNG, Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.png`, mimeType: 'image/png', buffer: unique},
                year: String(uniqueYear),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(response.status());
    }

    /** D-124: Berichtigungs-PDF erzeugen, extern signieren, signiert hochladen. */
    async function signMonthPdf(page: Page, headers: Record<string, string>, month: number): Promise<void> {
        const correction = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: {kind: 'monthly', year: uniqueYear, month},
        });
        expect(correction.status(), await correction.text()).toBe(201);
        const documentId = (await correction.json() as {document: {id: number}}).document.id;

        const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
        expect(signed.status()).toBe(200);

        const upload = await page.request.post(`/api/management/ea/documents/${documentId}/signed`, {
            headers,
            multipart: {
                file: {name: 'signiert.pdf', mimeType: 'application/pdf', buffer: await signed.body()},
            },
        });
        expect(upload.status()).toBe(200);
    }

    /** Öffnet den Abschluss-Panel des gepinnten Monats in einem Schritt. */
    async function openMonth(page: Page, month: number): Promise<Locator> {
        await page.goto(`/steuern?bereich=monat&jahr=${uniqueYear}&monat=${month}`);

        // Wie in `ea-month-close.spec.ts`: `getByLabel('Jahr', { exact: true })`
        // findet nichts, weil der Label-TextContent die Optionstexte enthält;
        // der berechnete Name der Combobox ist exakt „Jahr". Der Wert belegt
        // zugleich, dass der Deep-Link das Jahr gesetzt hat.
        const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect).toHaveValue(String(uniqueYear));

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    async function confirmClose(main: Locator, page: Page): Promise<void> {
        const close = main.getByTestId('ea-month-close');
        await expect(close).toBeEnabled();
        await close.click();

        // Der Bestätigungsdialog ist der app-weite UIContext-Dialog. Er wird am
        // Anwendungs-Root gerendert, nicht im Panel; eine Verlagerung wäre ein
        // app-weiter Umbau und ist nicht Teil dieses Specs. D-10 gilt für die
        // Panel-Dialoge, die auf <main> liegen; der globale Confirm wird
        // deshalb über seine eigene Struktur (`ModalDialogShell` mit
        // `modal-global`) statt über einen beliebigen `page`-Dialog adressiert.
        const confirm = page.locator('.modal-global[role="dialog"]');
        await expect(confirm).toBeVisible();
        await expect(confirm).toContainText('Monat abschließen?');
        await confirm.locator('form button[type="submit"]').click();
        await expect(confirm).toHaveCount(0);
    }

    test('sperrt den Abschluss ohne Beleg und nennt die fehlende Belegnummer',
        {tag: ['@feature:ea-month-close']}, async ({page}) => {
            const month = 4;
            const headers = await login(page);
            const receipt = `E2E-CLOSE-${Date.now()}`;
            await createEntry(page, headers, month, receipt);
            await uploadReceipt(page, headers, month, receipt);
            await signMonthPdf(page, headers, month);

            // D-135: der Upload schließt den Monat. Die beleglose Zeile kommt
            // erst nach dem auditierten Wiederöffnen hinzu; der Abschluss ist
            // damit erreichbar und die Belegprüfung antwortet.
            const reopened = await page.request.post('/api/management/ea/month/reopen', {
                headers,
                data: {year: uniqueYear, month},
            });
            expect(reopened.status(), await reopened.text()).toBe(200);

            const missingReceipt = `E2E-CLOSE-MISSING-${Date.now()}`;
            await createEntry(page, headers, month, missingReceipt);

            const main = await openMonth(page, month);
            await confirmClose(main, page);

            const error = main.getByTestId('ea-month-close-error');
            await expect(error).toBeVisible();
            await expect(error).toContainText('unvollständig');
            await expect(error).toContainText('1 Beleg(e) fehlen');
            await expect(error).toContainText(`Fehlende Belege: ${missingReceipt}`);

            // Kein Statuswechsel: der Abschluss bleibt reparierbar, sobald der
            // Beleg existiert.
            await expect(main.getByTestId('ea-month-close')).toBeVisible();
            await expect(main.getByTestId('ea-month-reopen')).toHaveCount(0);

            const report = await page.request.get(
                `/api/management/ea/month?year=${uniqueYear}&month=${month}`,
                {headers},
            );
            expect(report.ok()).toBe(true);
            expect((await report.json() as {report: {status: string}}).report.status).toBe('open');

            // Reparatur: mit dem nachgereichten Beleg schließt derselbe Ablauf.
            await uploadReceipt(page, headers, month, missingReceipt);
            await confirmClose(main, page);
            const closedReport = await page.request.get(
                `/api/management/ea/month?year=${uniqueYear}&month=${month}`,
                {headers},
            );
            expect(closedReport.ok()).toBe(true);
            expect((await closedReport.json() as {report: {status: string}}).report.status).toBe('closed');
        });

    test('schließt den Monat ab, sobald jeder Beleg vorhanden ist',
        {tag: ['@feature:ea-month-close']}, async ({page}) => {
            const month = 5;
            const headers = await login(page);
            const receipt = `E2E-CLOSE-DOC-${Date.now()}`;
            await createEntry(page, headers, month, receipt);
            await uploadReceipt(page, headers, month, receipt);

            // D-135: der Upload der signierten Fassung schließt den Monat; ein
            // separater bestätigungspflichtiger Schritt entfällt.
            await signMonthPdf(page, headers, month);

            const main = await openMonth(page, month);
            // Der Erfolgstext des Abschluss-Dialogs ist lokal und nach dem
            // frischen Seitenaufruf nicht mehr da; Status und Reopen-Button
            // tragen den persistierten Zustand.
            await expect(main.getByText(/Status: abgeschlossen/)).toBeVisible();
            await expect(main.getByTestId('ea-month-reopen')).toBeVisible();
            await expect(main.getByTestId('ea-month-close')).toHaveCount(0);

            const report = await page.request.get(
                `/api/management/ea/month?year=${uniqueYear}&month=${month}`,
                {headers},
            );
            expect(report.ok()).toBe(true);
            expect((await report.json() as {report: {status: string}}).report.status).toBe('closed');
        });
});
