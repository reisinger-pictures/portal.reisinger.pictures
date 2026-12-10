import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * EAR "Signatur" tab — batch signature for every open month.
 *
 * Backend contract (implemented in parallel):
 *   POST /api/management/ea/signatures/sign-all
 *     body    {year?, provider, status?, note?}
 *     response {created: [...], skipped: [{month, reason}], count}
 * The backend derives the eligible months, so this spec never asserts a fixed
 * month list; it asserts that the UI renders the response it received.
 *
 * Navigation is SPA-only (sidebar + tab), and every locator is scoped to the
 * <main> landmark (D-10 in features/e2e-test-strategy.md). Desktop only: the
 * flow is identical on mobile and the batch writes brand-wide signature rows,
 * so running both projects would duplicate the same evidence.
 *
 * Since #404 no future booking year can carry a fixture entry any more, so
 * this spec runs on the bookable year 2026 — but only in the serial shard,
 * whose database no other EA booking spec shares. `sign-all` signs every
 * complete month `1…current month` of the selected year — an empty month
 * included — and there is no endpoint to lift a signature: a tax-relevant
 * write into a signed month marks it dirty and needs a signed Berichtigung
 * to close it again (D-136). In the EA/Public shard that would lock months
 * for the specs running beside it; in the serial shard the only EA spec is
 * the booking-kinds administration, which writes no bookings. 2026 becomes
 * selectable through `active_years`, which the document-less fixture entry
 * below feeds.
 */
test.describe('EAR Signatur — Sammelsignatur offener Monate', {lock: [
        'ea-month-2026-01', 'ea-month-2026-02', 'ea-month-2026-03', 'ea-month-2026-04',
        'ea-month-2026-05', 'ea-month-2026-06', 'ea-month-2026-07', 'ea-month-2026-08',
        'ea-month-2026-09', 'ea-month-2026-10', 'ea-month-2026-11', 'ea-month-2026-12',
    ]}, () => {
    /** Batch-Jahr 2026 — sicher nur in der Serial-Shard-Datenbank (siehe Kopf). */
    const batchYear = 2026;
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};
    let fixtureEntryId: number | null = null;

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Batch-Flow wird nur einmal geprüft');

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        fixtureEntryId = null;
    });

    /**
     * Die Fixture-Buchung ist der einzige Grund, warum 2026 im Jahres-Selector
     * steht (`active_years` speist den Selector, `ManagementEaView`). Sie bleibt
     * bewusst ohne Belegdokument — die Belegnummer hat kein passendes
     * `EaDocument`: der Januar wird dadurch als `missing_receipts` übersprungen
     * und ist nach dem Batch weiter beschreibbar, sodass die Buchung hier wieder
     * entfernt werden kann.
     */
    test.afterEach(async ({page}) => {
        try {
            if (fixtureEntryId !== null) {
                const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
                const removed = await page.request.delete(`/api/management/ea/entries/${fixtureEntryId}`, {headers});
                expect(removed.ok(), `Batch-Fixture-Buchung nicht entfernt: ${await removed.text()}`).toBe(true);
            }
        } finally {
            if (helper) await helper.teardown();
        }
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
    }

    async function openSignatureTab(page: Page): Promise<Locator> {
        const sidebar = new SidebarHelper(page);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Signatur', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Signatur', exact: true})).toBeVisible({timeout: 20_000});
        return main;
    }

    test('erfasst offene Monate und meldet Anzahl sowie übersprungene Monate', {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
        const headers = await login(page);

        // Vor dem Mounten des Cockpits: der Jahres-Selector liest `active_years`
        // einmal beim Laden, die Fixture muss also schon stehen.
        const fixture = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: batchYear,
                month: 1,
                day: 10,
                direction: 'expense',
                kind_type: 'Software',
                // D-119: die Kategorie ist Pflicht und der Katalogname der Art.
                category: 'Software',
                business_share: 100,
                amount_cents: 1000,
                receipt_no: `E2E-SIG-${Date.now()}`,
                description: 'E2E Sammelsignatur-Fixture',
            },
        });
        expect(fixture.status(), `Batch-Fixture-Buchung nicht angelegt: ${await fixture.text()}`).toBe(201);
        fixtureEntryId = (await fixture.json() as {entry: {id: number}}).entry.id;

        const main = await openSignatureTab(page);

        // Der Batch hält sich aus 2026 heraus (siehe Dateikommentar).
        // Der Jahres-Wechsel sitzt im Seitenkopf. `getByLabel('Jahr',
        // { exact: true })` matcht hier nicht, weil der Label-TextContent die
        // Optionstexte enthält (gemessen: Substring 1, exact 0); die Rolle samt
        // berechnetem Namen ist eindeutig und exakt.
        const yearSelect = page.getByRole('combobox', { name: 'Jahr', exact: true });
        await yearSelect.selectOption(String(batchYear));
        await expect(yearSelect).toHaveValue(String(batchYear));

        const open = main.getByTestId('ea-signature-batch-open');
        await expect(open).toBeVisible();
        // MS-01: ehrlich als Erfassung labeln, nicht als Signieren selbst.
        await expect(open).toContainText('Alle offenen Monate als signiert erfassen');
        await expect(main.getByTestId('ea-signature-open')).toBeVisible();

        await open.click();
        const dialog = main.getByTestId('ea-signature-batch-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('nur vollständige Monate bis einschließlich des aktuellen Monats');
        await expect(dialog).toContainText('Bereits signierte Monate bleiben unverändert.');

        // #251: the affected months are named before the confirmation click.
        // January of 2026 carries the fixture entry without a document, so it
        // must be listed as incomplete while February is ready to sign.
        await expect(dialog.getByTestId('ea-signature-batch-preview')).toContainText('Betroffene Monate');
        await expect(dialog.getByTestId('ea-signature-batch-month-1')).toContainText('unvollständig');
        await expect(dialog.getByTestId('ea-signature-batch-month-2')).toContainText('offen – wird als signiert erfasst');
        await expect(dialog.getByTestId('ea-signature-batch-preview-count')).toContainText('Monate werden als signiert erfasst.');
        // MS-01: der Dialog selbst sagt, dass der Batch nur erfasst — kein PDF-Upload, kein Abschluss.
        await expect(dialog.getByTestId('ea-signature-batch-explanation')).toContainText('Es wird keine PDF hochgeladen und kein Monat abgeschlossen.');
        await expect(dialog.getByTestId('ea-signature-batch-explanation')).toContainText('signierte Monats-PDF laden Sie anschließend je Monat');

        const requested = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes('/api/management/ea/signatures/sign-all'));

        await dialog.getByLabel('Anbieter').selectOption({label: 'Test-Signaturdienst'});
        await dialog.getByLabel('Notiz').fill('E2E Sammelsignatur');
        await dialog.getByTestId('ea-signature-batch-confirm').click();

        const response = await requested;
        expect(response.ok()).toBeTruthy();
        const body = await response.json() as {
            created: {month: number}[];
            skipped: {month: number; reason: string}[];
            count: number;
        };

        await expect(dialog).toHaveCount(0);
        const result = main.getByTestId('ea-signature-batch-result');
        await expect(result).toBeVisible();
        // "<count> Signatur erfasst." / "<count> Signaturen erfasst."
        await expect(result).toContainText(`${body.count} Signatur`);
        await expect(result).toContainText('Bereits signierte Monate blieben unverändert.');
        // The spec chose the test provider, so the batch result carries the
        // non-binding note independent of how many months were eligible.
        await expect(result).toContainText('Testanbieter: Diese Signaturen ersetzen keine rechtsverbindliche Signatur.');

        if (body.skipped.length > 0) {
            await expect(result).toContainText('Übersprungene Monate:');
            // MS-02: die API liefert englische Codes; die UI zeigt deutsche Sätze.
            const reasonLabel: Record<string, string> = {
                missing_receipts: 'unvollständig',
                pending_afa: 'Abschlussvorbereitung ausstehend',
                already_signed: 'bereits signiert',
            };
            for (const entry of body.skipped) {
                const label = reasonLabel[entry.reason] ?? `Unbekannter Grund (${entry.reason})`;
                await expect(result).toContainText(label);
                if (entry.reason in reasonLabel) {
                    await expect(result).not.toContainText(entry.reason);
                }
            }
        }

        // MS-13: der Erfolg ist keine reine Response-Anzeige — jede erfasste
        // Signatur steht danach in der persistierten Signaturliste (GET).
        const persisted = await page.request.get(`/api/management/ea/signatures?year=${batchYear}`, {headers});
        expect(persisted.ok(), `Signaturliste nicht lesbar: ${await persisted.text()}`).toBe(true);
        const persistedBody = await persisted.json() as {signatures: {month: number; provider: string}[]};
        for (const created of body.created) {
            const row = persistedBody.signatures.find((signature) => signature.month === created.month);
            expect(row, `Signatur für Monat ${created.month} fehlt in der GET-Liste`).toBeDefined();
            expect(row?.provider).toBe('test-signaturdienst');
        }
    });

    // #402/Item 4 (#392-F3): der Batch bereitet das Jahr vor dem Lauf vor —
    // die Dezember-AfA wird erst durch diese Vorbereitung gebucht. Die
    // Buchung wird vor/nach dem Batch per GET belegt; der Dezember ist nur
    // signierbar, wenn er im Plan liegt (laufender Dezember oder später).
    // In der seriellen Datei kann der erste Fall den Dezember schon erfasst
    // haben — dann steht er in der Vorschau auf „bereits signiert“ statt
    // „pending_afa“; der AfA-Nachweis vor/nach bleibt davon unberührt.
    test('Batch bucht die offene Dezember-AfA über die Vorbereitung und signiert den Dezember',
        {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();

            const fixture = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: batchYear,
                    month: 1,
                    day: 10,
                    direction: 'expense',
                    kind_type: 'Software',
                    category: 'Software',
                    business_share: 100,
                    amount_cents: 1000,
                    receipt_no: `E2E-AFA-${suffix}`,
                    description: 'E2E Dezember-AfA-Fixture',
                },
            });
            expect(fixture.status(), `AfA-Fixture-Buchung nicht angelegt: ${await fixture.text()}`).toBe(201);
            fixtureEntryId = (await fixture.json() as {entry: {id: number}}).entry.id;

            const assetName = `E2E-AFA-DEZ-${suffix}`;
            const assetResponse = await page.request.post('/api/management/ea/assets', {
                headers,
                data: {
                    name: assetName,
                    invoice_no: `R-${assetName}`,
                    supplier: 'Lieferant',
                    purchase_date: '2026-01-15',
                    cost_cents: 240000,
                    useful_life_years: 3,
                    business_share: 100,
                    method: 'linear',
                },
            });
            expect(assetResponse.status(), `AfA-Gut nicht angelegt: ${await assetResponse.text()}`).toBe(201);
            const asset = (await assetResponse.json() as {asset: {id: number}}).asset;
            const afaReceipt = `AV-${asset.id}-${batchYear}`;

            const afaEntries = async () => {
                const list = await page.request.get(`/api/management/ea/entries?year=${batchYear}`, {headers});
                expect(list.ok(), `Buchungsliste nicht lesbar: ${await list.text()}`).toBe(true);
                return ((await list.json()) as {
                    entries: Array<{
                        receipt_no: string | null;
                        month: number;
                        day: number;
                        direction: string;
                        amount_cents: number;
                    }>;
                }).entries.filter((entry) => entry.receipt_no === afaReceipt);
            };
            expect(await afaEntries()).toHaveLength(0);

            const now = new Date();
            const decemberEligible = now.getFullYear() > batchYear
                || (now.getFullYear() === batchYear && now.getMonth() === 11);

            const main = await openSignatureTab(page);
            const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
            await yearSelect.selectOption(String(batchYear));
            await expect(yearSelect).toHaveValue(String(batchYear));

            await main.getByTestId('ea-signature-batch-open').click();
            const dialog = main.getByTestId('ea-signature-batch-dialog');
            await expect(dialog).toBeVisible();
            if (decemberEligible) {
                await expect(dialog.getByTestId('ea-signature-batch-month-12'))
                    .toContainText(/Abschlussvorbereitung ausstehend|bereits signiert/);
            }

            const requested = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().includes('/api/management/ea/signatures/sign-all'));
            await dialog.getByLabel('Anbieter').selectOption({label: 'Test-Signaturdienst'});
            await dialog.getByLabel('Notiz').fill('E2E Dezember-AfA');
            await dialog.getByTestId('ea-signature-batch-confirm').click();
            expect((await requested).ok()).toBeTruthy();
            await expect(dialog).toHaveCount(0);

            // Die Vorbereitung hat die 31.12.-AfA gebucht (240000 / 3 Jahre).
            const booked = await afaEntries();
            expect(booked).toHaveLength(1);
            expect(booked[0]?.month).toBe(12);
            expect(booked[0]?.day).toBe(31);
            expect(booked[0]?.direction).toBe('expense');
            expect(booked[0]?.amount_cents).toBe(80000);

            if (decemberEligible) {
                const signatures = await page.request.get(`/api/management/ea/signatures?year=${batchYear}`, {headers});
                expect(signatures.ok(), `Signaturliste nicht lesbar: ${await signatures.text()}`).toBe(true);
                const signatureBody = await signatures.json() as {
                    signatures: Array<{month: number; provider: string}>;
                };
                expect(signatureBody.signatures.some(
                    (signature) => signature.month === 12 && signature.provider === 'test-signaturdienst',
                )).toBe(true);

                const monthState = await page.request.get(
                    `/api/management/ea/month?year=${batchYear}&month=12`, {headers});
                expect(monthState.ok()).toBe(true);
                const state = await monthState.json() as {signature: {status: string}};
                expect(state.signature.status).toBe('signed');
            }
        });

    test('Abbrechen schließt den Sammel-Dialog ohne Signatur', {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
        await login(page);
        let wrote = false;
        page.on('request', (request) => {
            if (request.method() === 'POST' && request.url().includes('/api/management/ea/signatures/sign-all')) {
                wrote = true;
            }
        });
        const main = await openSignatureTab(page);

        await main.getByTestId('ea-signature-batch-open').click();
        const dialog = main.getByTestId('ea-signature-batch-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog.getByTestId('ea-signature-batch-preview')).toBeVisible();

        await dialog.getByRole('button', {name: 'Abbrechen'}).click();
        await expect(dialog).toHaveCount(0);
        await expect(main.getByTestId('ea-signature-batch-result')).toHaveCount(0);
        expect(wrote).toBe(false);
    });

    test('unterscheidet die manuelle Erfassung vom Abschluss über die signierte Monats-PDF (#276)', {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
        await login(page);
        const main = await openSignatureTab(page);

        await expect(main).toContainText(
            'Die manuelle Erfassung dokumentiert nur; der Abschluss erfordert den Upload der signierten Monats-PDF über „Monat signieren" in der Monatsübersicht.');
        const toReceipts = main.getByTestId('ea-signature-open-receipts');
        await expect(toReceipts).toContainText('Zu den Belegen');

        await toReceipts.click();
        await expect(main.getByRole('heading', {name: 'Belege', exact: true})).toBeVisible();
    });
});
