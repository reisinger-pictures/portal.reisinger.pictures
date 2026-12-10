import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';

/**
 * #129 / D-105: der Abschluss prüft dieselbe Belegvollständigkeit wie die
 * Signatur. Ein Monat mit einer Buchung ohne Beleg bleibt offen und die
 * Oberfläche nennt die fehlende Belegnummer auf Deutsch; sobald der Beleg
 * existiert, schließt derselbe Ablauf den Monat ab.
 *
 * D-124/D-135: der Upload der signierten Monatsfassung schließt den Monat
 * selbst. D-136: eine anschließende steuerlich relevante Änderung macht ihn
 * automatisch dirty (`status='open'`, `dirty=true`, `closed_at=null`,
 * `signature.required='correction'`); es gibt keinen Wiederöffnungs-Endpunkt.
 * Der D-105-Beleggate wird deshalb beim Upload der signierten Berichtigung
 * geprüft — nur mit vollständiger Beleglage schließt dieser den Monat wieder.
 *
 * Die Buchung und ihr Beleg entstehen über die echten API-Endpunkte, weil das
 * Subjekt des Specs der Abschluss ist, nicht der Buchungsdialog. Alle
 * Panel-Locators bleiben auf <main> gescoped (D-10).
 *
 * Seit #404 scheitern Zukunftsbuchungen mit 422, ein Fiktivjahr trägt
 * deshalb nichts mehr: das buchbare Jahr 2026 mit den Monaten
 * April (Fall 1, zählt die fehlenden Belege exakt) und Juni (Fall 2).
 * Der Juni ist zugleich der einzige Monat mit dem SV-9225-Check (D-118,
 * 06-api-contracts.md: nur Q2 im Monat 6): der Abschluss verlangt dort die
 * gebuchte Quartalszahlung (38,85 €, KZ 9225) als Ausgabe. Fall 2 legt sie
 * deshalb als vollständige Fixture an, statt den Check zu umgehen — er bleibt
 * die geprüfte Vertragsgrenze. Der Brand ist geteilt und die Shards laufen
 * parallel, eine alphabetische Reihenfolge trägt deshalb nicht mehr:
 * `signMonthPdf` repariert fremde unbelegte Buchungen im Zielmonat über die
 * 422-Namen, bevor die Monats-PDF entsteht. Desktop only: der Abschluss wird
 * einmal geprüft.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

test.describe('EAR Monatsabschluss verlangt die Beleglage (#129)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Monatsabschluss wird nur einmal geprüft');

    // Buchbares Jahr 2026 (#404); Zielmonate dieses Specs sind April und Juni.
    const year = 2026;

    // Die SV-Quartalszahlung aus Fall 2 ist eine Fixture, kein Zustand: die
    // Erinnerung „SV-Buchung fehlt" ist der Ausgangszustand von
    // `ea-sv-booking.spec.ts`, deshalb wird die Zeile nach dem Test wieder
    // entfernt (Muster wie dort).
    let svFixtureEntries: Array<{id: number; headers: Record<string, string>}> = [];

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        svFixtureEntries = [];
    });

    test.afterEach(async ({page}) => {
        try {
            for (const {id, headers} of svFixtureEntries) {
                const removed = await page.request.delete(`/api/management/ea/entries/${id}`, {headers});
                expect(removed.ok(), await removed.text()).toBe(true);
            }
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function createEntry(page: Page, headers: Record<string, string>, month: number, receipt: string): Promise<void> {
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: year,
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
                year: String(year),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(response.status());
    }

    /**
     * D-118/06-api-contracts: nur der Juni trägt den SV-9225-Check; ohne die
     * gebuchte Q2-Quartalszahlung blockiert er den Abschluss (38,85 € laut
     * gepinntem Zahlungsplan, `EaSvBookingReminder::QUARTER_TARGET_CENTS`).
     * Die Zahlung entsteht als belegte Ausgabe mit KZ 9225 (Art „SV-Beiträge"),
     * also genau so, wie der Check sie verlangt — er bleibt wirksam.
     */
    async function bookQ2SvPayment(page: Page, headers: Record<string, string>): Promise<void> {
        const receipt = `E2E-CLOSE-SV-${Date.now()}-${Math.random()}`;
        const response = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month: 6,
                day: 4,
                direction: 'expense',
                kind_type: 'SV-Beiträge',
                category: 'SV-Beiträge',
                business_share: 100,
                amount_cents: 3885,
                receipt_no: receipt,
                description: 'E2E Monatsabschluss: SV Q2',
            },
        });
        expect(response.status(), await response.text()).toBe(201);
        const entryId = (await response.json() as {entry: {id: number}}).entry.id;
        svFixtureEntries.push({id: entryId, headers});
        await uploadReceipt(page, headers, 6, receipt);
    }

    /** D-135: Berichtigungs-PDF (Monatsbericht) erzeugen, signieren, hochladen. */
    async function signMonthPdf(page: Page, headers: Record<string, string>, month: number): Promise<void> {
        // Der Monats-Gate (06-api: kind=monthly) gilt auch für die Erzeugung:
        // ein unvollständiger Monat erzeugt kein Monats-PDF. Der E2E-Brand ist
        // geteilt — fremde unbelegte Buchungen im Monat (z. B. die R-Nummer aus
        // den Wortlaut-Specs im Juni) werden deshalb über die in der 422
        // genannten Belegnummern repariert und die Erzeugung wiederholt. Der
        // Gate selbst bleibt die zu prüfende Vertragsgrenze.
        let correction = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: {kind: 'monthly', year: year, month},
        });
        for (let attempt = 0; attempt < 3 && correction.status() === 422; attempt++) {
            const body = await correction.json() as {missing_receipts?: string[]};
            const missing = body.missing_receipts ?? [];
            if (missing.length === 0) break;
            for (const receipt of missing) {
                await uploadReceipt(page, headers, month, receipt);
            }
            correction = await page.request.post('/api/management/ea/documents/corrections', {
                headers,
                data: {kind: 'monthly', year: year, month},
            });
        }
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
        expect(upload.status(), await upload.text()).toBe(200);
    }

    /**
     * D-136: signierte Berichtigung erzeugen und hochladen. Der Upload ist der
     * einzige Abschlussweg für einen dirty gewordenen Monat und prüft dabei
     * dieselbe Beleglage (D-105).
     */
    async function uploadSignedBerichtigung(page: Page, headers: Record<string, string>, month: number) {
        const correction = await page.request.post('/api/management/ea/documents/corrections', {
            headers,
            data: {kind: 'berichtigung', year: year, month},
        });
        expect(correction.status(), await correction.text()).toBe(201);
        const documentId = (await correction.json() as {document: {id: number}}).document.id;

        const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
        expect(signed.status()).toBe(200);

        return page.request.post(`/api/management/ea/documents/${documentId}/signed`, {
            headers,
            multipart: {
                file: {name: 'berichtigung-signiert.pdf', mimeType: 'application/pdf', buffer: await signed.body()},
            },
        });
    }

    /** D-136: `GET /ea/month` ist die harte Evidenz für Status und Dirty-Flag. */
    async function monthState(page: Page, headers: Record<string, string>, month: number) {
        const response = await page.request.get(
            `/api/management/ea/month?year=${year}&month=${month}`,
            {headers},
        );
        expect(response.ok()).toBe(true);
        return await response.json() as {
            report: {status: string; dirty?: boolean; closed_at: string | null};
            signature: {signed_pdf: boolean; required?: 'initial' | 'correction' | null};
        };
    }

    /** Öffnet den Abschluss-Panel des gepinnten Monats in einem Schritt. */
    async function openMonth(page: Page, month: number): Promise<Locator> {
        await page.goto(`/steuern?bereich=monat&jahr=${year}&monat=${month}`);

        // Wie in `ea-month-close.spec.ts`: `getByLabel('Jahr', { exact: true })`
        // findet nichts, weil der Label-TextContent die Optionstexte enthält;
        // der berechnete Name der Combobox ist exakt „Jahr". Der Wert belegt
        // zugleich, dass der Deep-Link das Jahr gesetzt hat.
        const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect).toHaveValue(String(year));

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    test('sperrt den Abschluss ohne Beleg und nennt die fehlende Belegnummer',
        {tag: ['@feature:ea-month-close'], lock: 'ea-month-2026-04'}, async ({page}) => {
            const month = 4;
            const headers = await login(page);
            const receipt = `E2E-CLOSE-${Date.now()}`;
            await createEntry(page, headers, month, receipt);
            await uploadReceipt(page, headers, month, receipt);
            // D-135: der Upload der signierten Fassung schließt den Monat.
            await signMonthPdf(page, headers, month);

            const clean = await monthState(page, headers, month);
            expect(clean.report.status).toBe('closed');
            expect(clean.report.dirty).toBe(false);

            // D-136: echte Buchung in den geschlossenen Monat — der Audit-
            // Schreibpfad markiert ihn dirty, es gibt kein Wiederöffnen.
            const missingReceipt = `E2E-CLOSE-MISSING-${Date.now()}`;
            await createEntry(page, headers, month, missingReceipt);

            const dirty = await monthState(page, headers, month);
            expect(dirty.report.status).toBe('open');
            expect(dirty.report.dirty).toBe(true);
            expect(dirty.report.closed_at).toBeNull();
            expect(dirty.signature.required).toBe('correction');
            expect(dirty.signature.signed_pdf).toBe(true);

            const main = await openMonth(page, month);
            await expect(main.getByTestId('ea-month-dirty-notice')).toBeVisible();
            await expect(main.getByTestId('ea-month-sign-correction')).toContainText('Berichtigung signieren');
            await expect(main.getByTestId('ea-month-close')).toHaveCount(0);

            // D-105 bleibt der harte Gate des D-136-Abschlusswegs: die
            // signierte Berichtigung wird wegen der fehlenden Beleglage
            // abgewiesen, bevor der Monat geschlossen wird.
            const blocked = await uploadSignedBerichtigung(page, headers, month);
            expect(blocked.status()).toBe(422);
            const blockedBody = await blocked.json() as Record<string, unknown>;
            // Die Upload-Vorprüfung antwortet mit `reason`, der manuelle
            // Abschluss-Endpunkt mit `blocked` — beide tragen denselben Code.
            expect(blockedBody.reason ?? blockedBody.blocked).toBe('missing_receipts');
            expect(blockedBody.missing_receipts).toEqual(expect.arrayContaining([missingReceipt]));
            expect(blockedBody.count).toBe(1);
            const blockedMessage = String(blockedBody.action ?? blockedBody.message);
            expect(blockedMessage).toContain('unvollständig');
            expect(blockedMessage).toContain('1 Beleg(e) fehlen');

            // Kein Statuswechsel: der Abschluss bleibt reparierbar, sobald der
            // Beleg existiert.
            const stillDirty = await monthState(page, headers, month);
            expect(stillDirty.report.status).toBe('open');
            expect(stillDirty.report.dirty).toBe(true);

            // Reparatur: mit dem nachgereichten Beleg schließt die signierte
            // Berichtigung den Monat erneut (neue Nachweisgrenze).
            await uploadReceipt(page, headers, month, missingReceipt);
            const closedUpload = await uploadSignedBerichtigung(page, headers, month);
            expect(closedUpload.status(), await closedUpload.text()).toBe(200);
            expect((await closedUpload.json() as {closed: boolean}).closed).toBe(true);

            await page.reload();
            await expect(page.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
                .toBeVisible({timeout: 30_000});
            await expect(main.getByText(/Status: abgeschlossen/)).toBeVisible();
            await expect(main.getByTestId('ea-month-dirty-notice')).toHaveCount(0);

            const closed = await monthState(page, headers, month);
            expect(closed.report.status).toBe('closed');
            expect(closed.report.dirty).toBe(false);
            expect(closed.report.closed_at).not.toBeNull();
            expect(closed.signature.required).toBeNull();
        });

    test('schließt den Monat ab, sobald jeder Beleg vorhanden ist',
        {tag: ['@feature:ea-month-close'], lock: 'ea-month-2026-06'}, async ({page}) => {
            const month = 6;
            const headers = await login(page);
            // D-118: der Juni schließt nur mit gebuchter Q2-Quartalszahlung.
            await bookQ2SvPayment(page, headers);
            const receipt = `E2E-CLOSE-DOC-${Date.now()}`;
            await createEntry(page, headers, month, receipt);
            await uploadReceipt(page, headers, month, receipt);

            // D-135: der Upload der signierten Fassung schließt den Monat; ein
            // separater bestätigungspflichtiger Schritt entfällt.
            await signMonthPdf(page, headers, month);

            const main = await openMonth(page, month);
            // Der Erfolgstext des Uploads ist lokal und nach dem frischen
            // Seitenaufruf nicht mehr da; Status und Download-Link tragen den
            // persistierten Zustand.
            await expect(main.getByText(/Status: abgeschlossen/)).toBeVisible();
            await expect(main.getByTestId('ea-export-month-signed')).toBeVisible();
            await expect(main.getByTestId('ea-month-dirty-notice')).toHaveCount(0);
            await expect(main.getByTestId('ea-month-sign-correction')).toHaveCount(0);
            await expect(main.getByTestId('ea-month-close')).toHaveCount(0);

            const report = await monthState(page, headers, month);
            expect(report.report.status).toBe('closed');
            expect(report.report.dirty).toBe(false);
            expect(report.report.closed_at).not.toBeNull();
            expect(report.signature.signed_pdf).toBe(true);
            expect(report.signature.required).toBeNull();
        });
});
