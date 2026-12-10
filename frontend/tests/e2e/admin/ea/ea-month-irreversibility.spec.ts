import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { resetEaMonth } from '../../helpers/EaMonthResetHelper';

/**
 * #432 — the irreversible month state as one explicit, locked flow.
 *
 * A month is a shared, irreversible server resource: once the signed monthly
 * PDF is uploaded, `EaMonthlyReport.status = closed` and `closed_at` are
 * persisted; a later run in the same month observes them. `testIsolation`
 * isolates the browser, not the server. Playwright's named test lock
 * (`lock: 'ea-month-2026-12'`) serializes this test against every other test
 * that writes or asserts December 2026 — across files, workers and projects —
 * while tests for other months keep running in parallel.
 *
 * The flow is inherently sequential, so it is one test with named
 * `test.step`s rather than several `.serial` tests:
 *
 *   1. booking without a receipt -> the correction gate names the missing
 *      receipt and the close endpoint refuses with `signed_pdf`
 *   2. upload the receipt, generate/sign/upload the monthly PDF -> `closed`
 *   3. a second close is idempotent (same `closed_at`); a new booking in the
 *      closed month is allowed and marks it dirty per D-136, after which the
 *      close endpoint refuses with `stale_proof`
 *
 * December 2026 is the only writer of that month inside the state shard; the
 * `afterEach` reset also runs after a failed assertion, so a later spec in the
 * same job never sees the dirty state. The `beforeEach` reset makes the suite
 * repeatable locally without `migrate:fresh`; it deletes exactly this period,
 * not the accumulation lock.
 *
 * Note on D-136: `features/ea/05-ui.md` and `06-api-contracts.md` explicitly
 * say writes in a closed month are *not* blocked; they mark the month dirty and
 * require a signed correction. Step 3 proves that shipped contract, not a
 * write lock (the lock is the test-execution mutex).
 */
const YEAR = 2026;
const MONTH = 12;
const LOCK = 'ea-month-2026-12';
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);

test.describe('EAR Monat — unumkehrbarer Monatszustand (#432)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};
    let headers: Record<string, string>;

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Abschluss wird einmal geprüft');

    test.beforeEach(async ({page, request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
        await resetEaMonth(page.request, headers, YEAR, MONTH);
    });

    test.afterEach(async ({page}) => {
        // Leave the exclusive month clean even when an assertion above failed:
        // the export spec reads the default (December) month and must not see
        // the dirty state this flow creates. Reuse the authenticated headers —
        // the mutation guard rejects a cross-origin request without them.
        try {
            if (headers) await resetEaMonth(page.request, headers, YEAR, MONTH);
        } finally {
            if (helper) await helper.teardown();
        }
    });

    /** D-136: `GET /ea/month` is the hard evidence for status and dirty flag. */
    async function monthState(page: Page) {
        const response = await page.request.get(
            `/api/management/ea/month?year=${YEAR}&month=${MONTH}`,
            {headers},
        );
        expect(response.ok(), await response.text()).toBe(true);

        return await response.json() as {
            report: {status: string; dirty?: boolean; closed_at: string | null};
            signature: {signed_pdf: boolean; required?: 'initial' | 'correction' | null};
        };
    }

    async function openMonth(page: Page): Promise<Locator> {
        await page.goto(`/steuern?bereich=monat&jahr=${YEAR}&monat=${MONTH}`);
        await expect(page.getByRole('combobox', {name: 'Jahr', exact: true}))
            .toHaveValue(String(YEAR));
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});

        return main;
    }

    async function uploadReceipt(page: Page, receipt: string): Promise<void> {
        const bytes = Buffer.concat([PNG, Buffer.from(`\nnonce-${Date.now()}-${Math.random()}`)]);
        const response = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.png`, mimeType: 'image/png', buffer: bytes},
                year: String(YEAR),
                month: String(MONTH),
                receipt_no: receipt,
            },
        });
        expect([200, 201], await response.text()).toContain(response.status());
    }

    test('Buchung ohne Beleg, Belegnachreichung, Abschluss und Sperre sind ein unumkehrbarer Ablauf',
        {tag: ['@regression', '@feature:ea-month-state'], lock: LOCK}, async ({page}) => {
            const receiptNo = `E2E-IRREVERSIBLE-${Date.now()}`;
            let closedAt: string | null = null;

            await test.step('Buchung ohne Beleg anlegen und den Blocker benennen', async () => {
                const entry = await page.request.post('/api/management/ea/entries', {
                    headers,
                    data: {
                        year: YEAR,
                        month: MONTH,
                        day: 10,
                        direction: 'expense',
                        kind_type: 'Software',
                        category: 'Software',
                        description: 'E2E unumkehrbarer Monatszustand',
                        business_share: 100,
                        amount_cents: 1990,
                        receipt_no: receiptNo,
                    },
                });
                expect(entry.status(), await entry.text()).toBe(201);

                // The close endpoint checks the signed PDF first; the receipt
                // gate is reached through the monthly correction/PDF path.
                const close = await page.request.post('/api/management/ea/month/close', {
                    headers,
                    data: {year: YEAR, month: MONTH},
                });
                expect(close.status(), await close.text()).toBe(422);
                expect((await close.json() as {blocked: string}).blocked).toBe('signed_pdf');

                const correction = await page.request.post('/api/management/ea/documents/corrections', {
                    headers,
                    data: {kind: 'monthly', year: YEAR, month: MONTH},
                });
                expect(correction.status(), await correction.text()).toBe(422);
                const blocked = await correction.json() as {
                    reason?: string;
                    blocked?: string;
                    missing_receipts?: string[];
                    message?: string;
                    action?: string;
                };
                // The corrections 422 carries `action` (the completeness gate),
                // not `reason` — `reason` belongs to the sign-all summary
                // (features/ea/06-api-contracts.md, month completeness).
                expect(blocked.action).toBe('missing_receipts');
                expect(blocked.missing_receipts).toEqual(expect.arrayContaining([receiptNo]));
                expect(String(blocked.message)).toContain('unvollständig');

                const main = await openMonth(page);
                await expect(main.getByTestId('ea-month-close')).toBeDisabled();
                await expect(main.getByTestId('ea-month-close-blocked'))
                    .toContainText('signierte PDF-Fassung');
            });

            await test.step('Beleg nachreichen und den Monat über das signierte PDF schließen', async () => {
                await uploadReceipt(page, receiptNo);

                const correction = await page.request.post('/api/management/ea/documents/corrections', {
                    headers,
                    data: {kind: 'monthly', year: YEAR, month: MONTH},
                });
                expect(correction.status(), await correction.text()).toBe(201);
                const documentId = (await correction.json() as {document: {id: number}}).document.id;

                const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
                expect(signed.status()).toBe(200);

                const upload = await page.request.post(`/api/management/ea/documents/${documentId}/signed`, {
                    headers,
                    multipart: {
                        file: {
                            name: 'signiert.pdf',
                            mimeType: 'application/pdf',
                            buffer: await signed.body(),
                        },
                    },
                });
                expect(upload.status(), await upload.text()).toBe(200);

                const closed = await monthState(page);
                expect(closed.report.status).toBe('closed');
                expect(closed.report.dirty).toBe(false);
                expect(closed.report.closed_at).not.toBeNull();
                expect(closed.signature.signed_pdf).toBe(true);
                expect(closed.signature.required).toBeNull();
                closedAt = closed.report.closed_at;

                const main = await openMonth(page);
                await expect(main.getByText(/Status: abgeschlossen/)).toBeVisible();
                await expect(main.getByTestId('ea-month-close')).toHaveCount(0);
                await expect(main.getByTestId('ea-month-close-blocked')).toHaveCount(0);
                await expect(main.getByTestId('ea-month-dirty-notice')).toHaveCount(0);
                await expect(main.getByTestId('ea-export-month-signed')).toBeVisible();
            });

            await test.step('Abschluss idempotent wiederholen und eine neue Buchung als Dirty markieren', async () => {
                expect(closedAt).not.toBeNull();

                // D-97: a second close keeps the first timestamp and writes no
                // second audit entry.
                const again = await page.request.post('/api/management/ea/month/close', {
                    headers,
                    data: {year: YEAR, month: MONTH},
                });
                expect(again.status(), await again.text()).toBe(200);
                const againBody = await again.json() as {
                    report: {status: string; closed_at: string | null};
                };
                expect(againBody.report.status).toBe('closed');
                expect(againBody.report.closed_at).toBe(closedAt);

                // D-136: the write is allowed and makes the closed month dirty;
                // the stale proof then blocks the next close until a signed
                // correction exists.
                const afterEntry = await page.request.post('/api/management/ea/entries', {
                    headers,
                    data: {
                        year: YEAR,
                        month: MONTH,
                        day: 9,
                        direction: 'expense',
                        kind_type: 'Software',
                        category: 'Software',
                        description: 'E2E Änderung nach Abschluss',
                        business_share: 100,
                        amount_cents: 890,
                        receipt_no: `E2E-IRREVERSIBLE-DIRTY-${Date.now()}`,
                    },
                });
                expect(afterEntry.status(), await afterEntry.text()).toBe(201);

                const dirty = await monthState(page);
                expect(dirty.report.status).toBe('open');
                expect(dirty.report.dirty).toBe(true);
                expect(dirty.report.closed_at).toBeNull();
                expect(dirty.signature.signed_pdf).toBe(true);
                expect(dirty.signature.required).toBe('correction');

                const blockedClose = await page.request.post('/api/management/ea/month/close', {
                    headers,
                    data: {year: YEAR, month: MONTH},
                });
                expect(blockedClose.status(), await blockedClose.text()).toBe(422);
                expect((await blockedClose.json() as {blocked: string}).blocked).toBe('stale_proof');

                const main = await openMonth(page);
                await expect(main).toContainText('Status: Änderungen nach Signatur');
                await expect(main.getByTestId('ea-month-dirty-notice')).toBeVisible();
                await expect(main.getByTestId('ea-month-sign-correction'))
                    .toContainText('Berichtigung signieren');
                await expect(main.getByTestId('ea-month-close')).toHaveCount(0);
            });
        });
});
