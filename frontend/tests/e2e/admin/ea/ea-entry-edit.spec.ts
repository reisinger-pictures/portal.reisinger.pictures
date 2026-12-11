import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #93 / D-95: a journal booking is edited and deleted from its own row, not
 * through a generic booking form. The edit dialog is prefilled from the record
 * and keeps the direction fixed; the delete dialog names receipt, amount and
 * month before anything disappears. Both write paths are verified against the
 * API, and the row itself is verified through the markup that is actually
 * rendered at the viewport (`article:visible, tr:visible`), because the panel
 * renders a mobile card and a desktop table side by side.
 *
 * Locators are scoped to <main> and the booking's own row (D-10).
 */
test.describe('EAR Buchungen bearbeiten und löschen (#93)', {lock: 'ea-month-2026-05'}, () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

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

    async function openBuchungen(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Buchungen'}).click();
        const main = page.getByRole('main');
        // The panel renders its own loading card first; the heading appears
        // only once the year's bookings are loaded. Under parallel mobile load
        // that can exceed the 5 s default of `expect`.
        await expect(main.getByRole('heading', {name: 'Buchungen', exact: true})).toBeVisible({timeout: 30_000});
        // #264: the list follows the cockpit month by default; these fixtures
        // live in May, so the year scope keeps them visible.
        await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
        return main;
    }

    /** The booking row that is rendered at this viewport (card or table). */
    function visibleEntry(main: Locator, receipt: string): Locator {
        return main.locator('#ea-buchungen')
            .locator('article:visible, tr:visible')
            .filter({hasText: receipt})
            .first();
    }

    async function createEntry(page: Page, headers: Record<string, string>, receipt: string): Promise<void> {
        const created = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year: 2026,
                month: 5,
                day: 1,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E Ausgangsbuchung',
            },
        });
        expect(created.status()).toBe(201);
    }

    /** A stored PDF with the booking's receipt number — the read-only document link. */
    async function uploadReceipt(
        page: Page, headers: Record<string, string>, receipt: string, fileName: string,
    ): Promise<number> {
        const uploaded = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {
                    name: fileName,
                    mimeType: 'application/pdf',
                    buffer: Buffer.from(`%PDF-1.4\n% E2E ${fileName}\n`),
                },
                year: '2026',
                month: '5',
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(uploaded.status());
        const body = await uploaded.json() as {document: {id: number}};
        return body.document.id;
    }

    interface E2eDocument {
        id: number;
        original_name: string;
        receipt_no: string | null;
    }

    async function documents(page: Page, headers: Record<string, string>): Promise<E2eDocument[]> {
        const response = await page.request.get('/api/management/ea/documents?year=2026', {headers});
        expect(response.ok()).toBe(true);
        return (await response.json() as {documents: E2eDocument[]}).documents;
    }

    test('bearbeitet eine Buchung mit vorbelegten Werten und löscht sie nach Bestätigung',
        {tag: ['@feature:ea-entry-edit']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const receipt = `E2E-EDIT-${suffix}`;
            const changedReceipt = `E2E-EDIT-NEU-${suffix}`;
            const ownReceipt = `E2E-EIGEN-${suffix}`;

            // Create the record through the real API before the tab mounts, so
            // the panel loads it with the year's bookings. The subject of this
            // spec is editing/deleting, not the creation dialog.
            const created = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: 2026,
                    month: 5,
                    day: 1,
                    direction: 'expense',
                    kind_type: 'Software',
                    // D-119: die Kategorie ist Pflicht und der Katalogname der Art.
                    category: 'Software',
                    business_share: 60,
                    amount_cents: 10000,
                    receipt_no: receipt,
                    description: 'E2E Ausgangsbuchung',
                },
            });
            expect(created.status()).toBe(201);

            const main = await openBuchungen(page);

            const row = visibleEntry(main, receipt);
            await expect(row).toBeVisible();
            await expect(row).toContainText('100,00 €');

            // Presentation starts here.
            await row.getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(editDialog).toBeVisible();
            // Prefill: the dialog carries the stored record, not empty defaults.
            await expect(editDialog.getByLabel('Datum')).toHaveValue('2026-05-01');
            await expect(editDialog.getByLabel('Betrag (€)')).toHaveValue('100,00');
            await expect(editDialog.getByLabel('Betriebsanteil (%)')).toHaveValue('60');
            // `exact` ist Pflicht: „Eigene Belegnummer" enthält „Belegnummer" und
            // würde sonst zwei Felder treffen (Strict-Mode).
            await expect(editDialog.getByLabel('Belegnummer', { exact: true })).toHaveValue(receipt);
            // #172: the own reference is its own optional field, not the receipt.
            await expect(editDialog.getByLabel('Eigene Belegnummer', { exact: true })).toHaveValue('');
            // D-107: the category is a required catalog selection derived from
            // the kind; the description is a separate required text field.
            await expect(editDialog.getByLabel('Kategorie')).toHaveValue('Software');
            await expect(editDialog.getByLabel('Beschreibung')).toHaveValue('E2E Ausgangsbuchung');
            // D-95: the direction is fixed by the entry and is not selectable.
            await expect(editDialog).toContainText('Die Richtung ist durch die Buchung festgelegt: Ausgabe.');

            await editDialog.getByLabel('Kategorie').selectOption('Büromaterialien');
            await editDialog.getByLabel('Beschreibung').fill('E2E Buchung');
            await editDialog.getByLabel('Betrag (€)').fill('123,45');
            await editDialog.getByLabel('Belegnummer', { exact: true }).fill(changedReceipt);
            await editDialog.getByLabel('Eigene Belegnummer', { exact: true }).fill(ownReceipt);
            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(editDialog).toHaveCount(0);

            const updatedRow = visibleEntry(main, changedReceipt);
            await expect(updatedRow).toBeVisible();
            await expect(updatedRow).toContainText('123,45 €');
            await expect(updatedRow).toContainText(ownReceipt);
            await expect(updatedRow).not.toContainText('Kategorie fehlt');
            await expect(updatedRow).not.toContainText('Beschreibung fehlt');
            await expect(visibleEntry(main, receipt)).toHaveCount(0);

            // The PUT reached the journal: amount, receipt and the two checks'
            // inputs are the new ones.
            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(entriesResponse.ok()).toBe(true);
            const entries = (await entriesResponse.json() as {
                entries: Array<{
                    id: number;
                    direction: string;
                    amount_cents: number;
                    receipt_no: string | null;
                    own_receipt_no: string | null;
                    month: number;
                    category: string | null;
                    description: string | null;
                }>;
            }).entries;
            const updated = entries.find((entry) => entry.receipt_no === changedReceipt);
            if (!updated) throw new Error(`entry ${changedReceipt} is missing from GET /api/management/ea/entries`);
            expect(updated.amount_cents).toBe(12345);
            expect(updated.direction).toBe('expense');
            expect(updated.month).toBe(5);
            expect(updated.category).toBe('Büromaterialien');
            expect(updated.description).toBe('E2E Buchung');
            expect(updated.receipt_no).toBe(changedReceipt);
            expect(updated.own_receipt_no).toBe(ownReceipt);

            // Delete asks with receipt, amount and month, and cancelling keeps it.
            await updatedRow.getByRole('button', {name: 'Löschen'}).click();
            const deleteDialog = main.getByRole('dialog', {name: 'Buchung löschen?'});
            await expect(deleteDialog).toBeVisible();
            await expect(deleteDialog).toContainText(changedReceipt);
            await expect(deleteDialog).toContainText('123,45 €');
            await expect(deleteDialog).toContainText('Mai 2026');
            await deleteDialog.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(deleteDialog).toHaveCount(0);
            await expect(updatedRow).toBeVisible();

            await updatedRow.getByRole('button', {name: 'Löschen'}).click();
            await expect(main.getByRole('dialog', {name: 'Buchung löschen?'})).toBeVisible();
            await main.getByRole('dialog', {name: 'Buchung löschen?'})
                .getByRole('button', {name: 'Buchung löschen'}).click();
            await expect(main.getByRole('dialog', {name: 'Buchung löschen?'})).toHaveCount(0);
            await expect(visibleEntry(main, changedReceipt)).toHaveCount(0);

            const afterResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(afterResponse.ok()).toBe(true);
            const after = (await afterResponse.json() as {
                entries: Array<{receipt_no: string | null}>;
            }).entries;
            expect(after.some((entry) => entry.receipt_no === changedReceipt)).toBe(false);
        });

    /**
     * #233: Die Belegvorschau gehört in den Bearbeiten-Dialog. Ersetzen ist
     * keine zweite Aktion in einem anderen Tab, sondern Teil des einen
     * Speicherns: alter Beleg weg, neuer Beleg unter derselben Nummer, geänderte
     * Buchungsfelder — alles nach einem Klick.
     */
    test('zeigt den Beleg im Dialog und ersetzt ihn mit einem Speichern (#233)',
        {tag: ['@feature:ea-entry-edit', '@regression']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const receipt = `E2E-PDF-${suffix}`;
            const oldName = `alter-beleg-${suffix}.pdf`;
            const newName = `neuer-beleg-${suffix}.pdf`;
            await createEntry(page, headers, receipt);
            const oldId = await uploadReceipt(page, headers, receipt, oldName);

            const main = await openBuchungen(page);
            await visibleEntry(main, receipt).getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(editDialog).toBeVisible();

            // Same-Origin-Vorschau des bereits hinterlegten Belegs — kein
            // window.open, kein anderer Tab.
            await expect(editDialog.getByTitle(`Vorschau ${oldName}`))
                .toHaveAttribute('src', `/api/management/ea/documents/${oldId}/preview`);

            const pickerLabel = editDialog.getByText('Beleg auswählen', {exact: true});
            await expect(pickerLabel).toBeVisible();
            const pickerBox = await pickerLabel.boundingBox();
            expect(pickerBox).not.toBeNull();
            if (test.info().project.name === 'Mobile Chrome') {
                expect(pickerBox?.height).toBeGreaterThanOrEqual(44);
            }
            await editDialog.getByLabel('Beleg auswählen').setInputFiles({
                name: newName,
                mimeType: 'application/pdf',
                buffer: Buffer.from(`%PDF-1.4\n% ersetzt ${oldId}\n`),
            });
            await expect(editDialog).toContainText(newName);
            await editDialog.getByLabel('Beschreibung').fill('E2E Beleg getauscht');
            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(editDialog).toHaveCount(0);

            const stored = await documents(page, headers);
            expect(stored.some((document) => document.id === oldId)).toBe(false);
            expect(stored.some((document) => document.receipt_no === receipt
                && document.original_name === newName)).toBe(true);

            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(entriesResponse.ok()).toBe(true);
            const entries = (await entriesResponse.json() as {
                entries: Array<{receipt_no: string | null; description: string | null; amount_cents: number}>;
            }).entries;
            const updated = entries.find((entry) => entry.receipt_no === receipt);
            expect(updated).toBeDefined();
            expect(updated?.description).toBe('E2E Beleg getauscht');
            expect(updated?.amount_cents).toBe(10000);
        });

    test('löscht den Beleg im selben Speichervorgang wie die Buchung (#233)',
        {tag: ['@feature:ea-entry-edit', '@regression']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const receipt = `E2E-REMOVE-${suffix}`;
            await createEntry(page, headers, receipt);
            const oldId = await uploadReceipt(page, headers, receipt, `beleg-${suffix}.pdf`);

            const main = await openBuchungen(page);
            await visibleEntry(main, receipt).getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(editDialog).toBeVisible();
            await editDialog.getByRole('checkbox', {name: 'Aktuellen Beleg löschen'}).check();
            await expect(editDialog).toContainText('Der aktuelle Beleg wird beim Speichern gelöscht.');
            await editDialog.getByLabel('Beschreibung').fill('E2E Beleg gelöscht');
            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();

            // #231: removing a receipt deletes a stored file, so the save asks
            // first. The global confirm lives outside <main>, like the
            // month-close confirmation — addressed by role/name (BE-16), not
            // by its styling class.
            const confirm = page.getByRole('dialog', { name: 'Beleg löschen?' });
            await expect(confirm).toBeVisible();
            await expect(confirm).toHaveAccessibleName('Beleg löschen?');
            await confirm.getByRole('button', {name: 'Abbrechen', exact: true}).click();
            await expect(confirm).toHaveCount(0);
            await expect(editDialog).toBeVisible();
            expect((await documents(page, headers)).some((document) => document.id === oldId)).toBe(true);

            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(confirm).toBeVisible();
            await expect(confirm).toHaveAccessibleName('Beleg löschen?');
            await confirm.getByRole('button', {name: 'Beleg löschen', exact: true}).click();
            await expect(editDialog).toHaveCount(0);

            expect((await documents(page, headers)).some((document) => document.id === oldId)).toBe(false);
            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            const entries = (await entriesResponse.json() as {
                entries: Array<{receipt_no: string | null; description: string | null}>;
            }).entries;
            expect(entries.some((entry) => entry.receipt_no === receipt
                && entry.description === 'E2E Beleg gelöscht')).toBe(true);
        });

    /**
     * #234: Der Schließen-Button darf nicht als verwaistes „✕" in die Feldfläche
     * umbrechen. Die Position wird am gerenderten Dialog gemessen, der Name
     * über die zugängliche Beschriftung geprüft.
     */
    test('schließt über die benannte Schließen-Aktion oben rechts (#234)',
        {tag: ['@feature:ea-entry-edit', '@regression']}, async ({page}) => {
            const headers = await login(page);
            const receipt = `E2E-CLOSE-${Date.now()}`;
            await createEntry(page, headers, receipt);

            const main = await openBuchungen(page);
            await visibleEntry(main, receipt).getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(editDialog).toBeVisible();

            const close = editDialog.getByRole('button', {name: 'Schließen'});
            await expect(close).toBeVisible();
            await expect(close.locator('svg')).toBeVisible();
            // Eine einzige Verwerfen-Aktion: „Abbrechen" unten hatte dieselbe Wirkung.
            await expect(editDialog.getByRole('button', {name: 'Abbrechen'})).toHaveCount(0);

            const dialogBox = await editDialog.boundingBox();
            const closeBox = await close.boundingBox();
            expect(dialogBox).not.toBeNull();
            expect(closeBox).not.toBeNull();
            expect(closeBox!.y - dialogBox!.y).toBeLessThan(100);
            expect(dialogBox!.x + dialogBox!.width - closeBox!.x - closeBox!.width).toBeLessThan(60);

            await close.click();
            await expect(editDialog).toHaveCount(0);
            await expect(visibleEntry(main, receipt)).toBeVisible();
        });

    /**
     * #393-HIGH1/#402: eine gebuchte Vorbereitung trägt vor der
     * Abschlussvorbereitung keine Nummer (`receipt_no: null`) — der
     * Bearbeiten-Dialog öffnet sie nummerlos, das Feld ist kein
     * Pflichtfeld, und eine explizite Übernahme der Systemkategorie vergibt
     * keine neue Belegnummer.
     */
    test('bearbeitet eine nummerlose mark-paid-Buchung ohne Belegnummer zu vergeben',
        {tag: ['@feature:ea-entry-edit', '@regression'], lock: ['ea-month-2026-05', 'ea-number-series-2026']},
        async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const description = `E2E-NULLNR-${suffix}`;
            // Die fremde Abschlussvorbereitung eines Nachbar-Specs kann die
            // R-Nummer jahresweit vergeben (Muster wie RE-02 in
            // ea-invoice-correction.spec.ts) — der Versuch startet dann
            // mit einer frischen Vorbereitung und eigenem Betrag neu.
            let entryId: number | null = null;
            let amountText = '';
            let main: Locator | null = null;

            for (let attempt = 0; attempt < 3 && entryId === null; attempt++) {
                const amountCents = 140000 + Number(String(Date.now()).slice(-4)) + attempt * 11;
                amountText = `${(amountCents / 100).toLocaleString('de-DE', {minimumFractionDigits: 2, maximumFractionDigits: 2})} €`;
                const preparation = await page.request.post('/api/management/ea/invoice-preparations', {
                    headers,
                    data: {year: 2026, month: 5, day: 12, amount_cents: amountCents},
                });
                expect(preparation.status(), await preparation.text()).toBe(201);
                const preparationId = (await preparation.json() as {preparation: {id: number}}).preparation.id;

                const paid = await page.request.put(`/api/management/ea/invoice-preparations/${preparationId}/mark-paid`, {
                    headers,
                    data: {paid_date: '2026-05-20'},
                });
                expect(paid.status(), await paid.text()).toBe(200);
                const paidBody = await paid.json() as {entry: {id: number; receipt_no: string | null} | null};
                if (paidBody.entry === null || paidBody.entry.receipt_no !== null) continue;

                if (attempt > 0) await page.reload();
                const candidateMain = await openBuchungen(page);
                const row = candidateMain.locator('#ea-buchungen')
                    .locator('article:visible, tr:visible')
                    .filter({hasText: amountText})
                    .first();
                await expect(row).toBeVisible({timeout: 20_000});
                if (await row.getByTestId('ea-entry-invoice-number-pending').count() === 1) {
                    entryId = paidBody.entry.id;
                    main = candidateMain;
                }
            }

            if (entryId === null || main === null) {
                throw new Error('keine nummerlose mark-paid-Buchung herstellbar');
            }
            const targetId = entryId;
            const readyMain = main;

            const row = readyMain.locator('#ea-buchungen')
                .locator('article:visible, tr:visible')
                .filter({hasText: amountText})
                .first();
            await row.getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = readyMain.getByRole('dialog', {name: 'Einnahme bearbeiten'});
            await expect(editDialog).toBeVisible();

            const receiptField = editDialog.getByLabel('Belegnummer', {exact: true});
            await expect(receiptField).toHaveValue('');
            expect(await receiptField.evaluate((element: HTMLInputElement) => element.required)).toBe(false);

            const categoryMismatch = editDialog.getByTestId('ea-entry-category-mismatch');
            await expect(categoryMismatch).toContainText('Rechnung');
            await categoryMismatch.getByRole('button', {name: 'Kategorie aus der Art übernehmen'}).click();
            await expect(categoryMismatch).toHaveCount(0);
            await editDialog.getByLabel('Beschreibung').fill(description);
            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();
            await expect(editDialog).toHaveCount(0);

            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            expect(entriesResponse.ok()).toBe(true);
            const entries = (await entriesResponse.json() as {
                entries: Array<{id: number; receipt_no: string | null; description: string | null; category: string | null}>;
            }).entries;
            const updated = entries.find((entry) => entry.id === targetId);
            expect(updated?.receipt_no).toBeNull();
            expect(updated?.description).toBe(description);
            expect(updated?.category).toBe('Dienstleistung');
        });

    /**
     * #402/Item 2 (Teil-Save): der neue Beleg wird hochgeladen, bevor die
     * Buchung gespeichert wird. Scheitert der PUT mit 422 (hier per Route
     * ersetzt — die ehrliche Frontend-Meldung ist der Gegenstand, die
     * serverseitige 422-Semantik pinnen die Backend-Tests), bleibt das
     * Original erhalten, die Buchung unverändert, und die Meldung sagt
     * ausdrücklich, dass der neue Beleg bereits im Speicher liegt.
     */
    test('meldet ehrlich, wenn der Beleg liegt, der Buchungs-Save aber scheitert (Teil-Save)',
        {tag: ['@feature:ea-entry-edit', '@regression']}, async ({page}) => {
            const headers = await login(page);
            const suffix = Date.now();
            const receipt = `E2E-TEIL-${suffix}`;
            const newName = `teil-beleg-${suffix}.pdf`;
            await createEntry(page, headers, receipt);
            const oldId = await uploadReceipt(page, headers, receipt, `alt-${suffix}.pdf`);

            const beforeResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            const before = (await beforeResponse.json() as {
                entries: Array<{id: number; receipt_no: string | null; description: string | null}>;
            }).entries.find((entry) => entry.receipt_no === receipt);
            if (!before) throw new Error(`entry ${receipt} is missing from GET /api/management/ea/entries`);

            await page.route(`**/api/management/ea/entries/${before.id}`, async (route) => {
                if (route.request().method() !== 'PUT') {
                    await route.continue();
                    return;
                }
                await route.fulfill({
                    status: 422,
                    contentType: 'application/json',
                    body: JSON.stringify({
                        message: 'Die Verarbeitung ist fehlgeschlagen.',
                        errors: {date: ['Das Buchungsdatum darf nicht in der Zukunft liegen.']},
                    }),
                });
            });

            const main = await openBuchungen(page);
            await visibleEntry(main, receipt).getByRole('button', {name: 'Bearbeiten'}).click();
            const editDialog = main.getByRole('dialog', {name: 'Ausgabe bearbeiten'});
            await expect(editDialog).toBeVisible();
            await editDialog.getByLabel('Beleg auswählen').setInputFiles({
                name: newName,
                mimeType: 'application/pdf',
                buffer: Buffer.from(`%PDF-1.4\n% teil ${suffix}\n`),
            });
            await editDialog.getByLabel('Beschreibung').fill('E2E Teil-Save darf nicht speichern');
            await editDialog.getByRole('button', {name: 'Buchung speichern'}).click();

            const alert = editDialog.getByRole('alert');
            await expect(alert).toBeVisible({timeout: 20_000});
            await expect(alert).toContainText('Das Buchungsdatum darf nicht in der Zukunft liegen.');
            await expect(alert).toContainText(
                'wurde bereits hochgeladen; die Buchung wurde nicht gespeichert und der bisherige Beleg bleibt erhalten.');
            await expect(editDialog).toBeVisible();

            // Der neue Beleg liegt im Dokumentenspeicher, das Original bleibt.
            const stored = await documents(page, headers);
            expect(stored.some((document) => document.id === oldId)).toBe(true);
            const uploaded = stored.find((document) => document.original_name === newName);
            if (!uploaded) throw new Error(`neuer Beleg ${newName} fehlt in GET /api/management/ea/documents`);
            await expect(alert).toContainText(`Der neue Beleg (Dokument ${uploaded.id}) wurde bereits hochgeladen`);

            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', {headers});
            const entries = (await entriesResponse.json() as {
                entries: Array<{id: number; description: string | null}>;
            }).entries;
            expect(entries.find((entry) => entry.id === before.id)?.description).toBe('E2E Ausgangsbuchung');
        });
});
