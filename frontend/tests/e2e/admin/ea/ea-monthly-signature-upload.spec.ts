import {test, expect, type Page, type Locator} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {browserAuthHeadersFromPage} from '../../helpers/BrowserAuthHeaders';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';

/**
 * #309 — the explicit way back for an externally signed monthly PDF. The
 * normal „PDF herunterladen" button stays side-effect-free; this spec drives
 * the sibling button in the month overview and its two explicit dialog
 * actions. All view locators stay inside <main> (D-10); the year/month rail is
 * the complementary landmark and the tab strip is reached by its role.
 *
 * The month is made complete through the real API: createCorrection(monthly)
 * enforces the same completeness gate as the month PDF. Years 3600+ stay clear
 * of the neighbouring month/close specs (2100…2899) and the Berichtigung spec
 * (3200…3599); the year becomes selectable via `active_years` after booking.
 */
const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
);
const MONTH_NAMES = [
    'Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni',
    'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember',
];

test.describe('EA Monats-PDF — expliziter Signatur-Upload (#309)', () => {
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

    /** One booked expense plus its receipt makes the month complete. */
    async function completeMonth(page: Page, headers: Record<string, string>, year: number, month: number) {
        const receipt = `E2E-SIG-${Date.now()}-${Math.random()}`;
        const booked = await page.request.post('/api/management/ea/entries', {
            headers,
            data: {
                year,
                month,
                day: 4,
                direction: 'expense',
                kind_type: 'Software',
                category: 'Software',
                business_share: 100,
                amount_cents: 10000,
                receipt_no: receipt,
                description: 'E2E expliziter Signatur-Upload',
            },
        });
        expect(booked.status(), await booked.text()).toBe(201);

        const bytes = Buffer.concat([PNG, Buffer.from(`\nnonce-${receipt}`)]);
        const uploaded = await page.request.post('/api/management/ea/documents', {
            headers,
            multipart: {
                file: {name: `${receipt}.png`, mimeType: 'image/png', buffer: bytes},
                year: String(year),
                month: String(month),
                receipt_no: receipt,
            },
        });
        expect([200, 201]).toContain(uploaded.status());
    }

    async function openMonth(page: Page, year: number, month: number): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const main = page.getByRole('main');
        const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
        await expect(yearSelect.locator(`option[value="${year}"]`)).toHaveCount(1, {timeout: 20_000});
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        const rail = page.getByRole('complementary', {name: 'Monate'});
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
        await expect(main.getByRole('heading', {name: `${MONTH_NAMES[month - 1]} ${year}`, exact: true}))
            .toBeVisible();
        return main;
    }

    function openDialog(main: Locator): Locator {
        return main.getByRole('dialog', {name: 'Signierte Monats-PDF hochladen'});
    }

    test('signierbares PDF herunterladen, wiederverwenden und signiert hochladen',
        {tag: ['@feature:ea-signature-upload']}, async ({page}) => {
            const headers = await login(page);
            const year = 3600 + (Math.floor(Date.now() / 1000) % 200);
            const month = 7;
            const mm = String(month).padStart(2, '0');
            await completeMonth(page, headers, year, month);
            const main = await openMonth(page, year, month);

            await main.getByTestId('ea-monthly-signature-open').click();
            const dialog = openDialog(main);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole('button', {name: 'Signierbares Monats-PDF herunterladen'})).toBeVisible();
            await expect(dialog.getByRole('button', {name: 'Signierte PDF hochladen'})).toBeVisible();
            await expect(dialog.getByTestId('ea-monthly-signature-source-hint'))
                .toContainText('Es wird ein neues signierbares Monats-PDF erzeugt.');

            const created = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().includes('/api/management/ea/documents/corrections'));
            const reloaded = page.waitForResponse((response) => {
                const url = new URL(response.url());
                return response.request().method() === 'GET'
                    && url.pathname === '/api/management/ea/documents'
                    && url.searchParams.get('year') === String(year);
            });
            await dialog.getByTestId('ea-monthly-signature-download').click();
            const createdResponse = await created;
            expect(createdResponse.status(), await createdResponse.text()).toBe(201);
            const createdBody = await createdResponse.json() as {
                document: {id: number; original_name: string; signed_at: string | null};
            };
            expect(createdBody.document.original_name).toBe(`Monatsbericht-${year}-${mm}.pdf`);
            expect(createdBody.document.signed_at).toBeNull();
            await reloaded;
            const documentId = createdBody.document.id;
            await expect(dialog.getByTestId('ea-monthly-signature-success'))
                .toContainText('Die signierbare Monats-PDF wurde heruntergeladen.');

            // A second download must reuse the created document instead of
            // creating another unsigned monthly PDF.
            await dialog.getByRole('button', {name: 'Schließen'}).click();
            await main.getByTestId('ea-monthly-signature-open').click();
            const reopened = openDialog(main);
            await expect(reopened.getByTestId('ea-monthly-signature-source-hint'))
                .toContainText('wiederverwendet');
            let createdAgain = false;
            const watchCreation = (request: {method: () => string; url: () => string}) => {
                if (request.method() === 'POST' && request.url().includes('/api/management/ea/documents/corrections')) {
                    createdAgain = true;
                }
            };
            page.on('request', watchCreation);
            await reopened.getByTestId('ea-monthly-signature-download').click();
            await expect(reopened.getByTestId('ea-monthly-signature-success'))
                .toContainText('Die signierbare Monats-PDF wurde heruntergeladen.');
            expect(createdAgain).toBe(false);
            page.off('request', watchCreation);

            // A signed *standard* monthly PDF has no marker: the German
            // rejection must point back to the download action in this dialog.
            const standard = await page.request.get(
                `/api/management/ea/pdf/month?year=${year}&month=${month}`, {headers},
            );
            expect(standard.status()).toBe(200);
            const rejected = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().includes(`/api/management/ea/documents/${documentId}/signed`));
            await reopened.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'standard.pdf',
                mimeType: 'application/pdf',
                buffer: await standard.body(),
            });
            expect((await rejected).status()).toBe(422);
            const alert = reopened.getByTestId('ea-monthly-signature-error');
            await expect(alert).toContainText('Der Beleg-Marker fehlt in der hochgeladenen Datei.');
            await expect(alert).toContainText('Signierbares Monats-PDF herunterladen');

            // The same dialog then accepts the really signed marked bytes.
            const signed = await page.request.post(`/api/test/ea/sign-document/${documentId}`, {headers});
            expect(signed.status()).toBe(200);
            const uploaded = page.waitForResponse((response) =>
                response.request().method() === 'POST'
                && response.url().includes(`/api/management/ea/documents/${documentId}/signed`));
            await reopened.getByTestId('ea-monthly-signature-file').setInputFiles({
                name: 'signiert.pdf',
                mimeType: 'application/pdf',
                buffer: await signed.body(),
            });
            expect((await uploaded).status()).toBe(200);
            await expect(reopened.getByTestId('ea-monthly-signature-success'))
                .toHaveText('Die Signatur wurde hochgeladen.');
            await reopened.getByRole('button', {name: 'Schließen'}).click();

            const documents = await page.request.get(`/api/management/ea/documents?year=${year}`, {headers});
            const signedDocument = (await documents.json() as {
                documents: Array<{id: number; signed_at: string | null}>;
            }).documents.find((document) => document.id === documentId);
            expect(signedDocument?.signed_at).not.toBeNull();
        });

    test.describe('mobil (390 px)', () => {
        test.use({viewport: {width: 390, height: 844}});

        test('beide Aktionen bleiben auf dem Telefon bedienbar',
            {tag: ['@feature:ea-signature-upload', '@mobile']}, async ({page}, testInfo) => {
                test.skip(testInfo.project.name !== 'Mobile Chrome', 'nur das Telefon-Projekt rendert 390 px');
                const headers = await login(page);
                const year = 3600 + (Math.floor(Date.now() / 1000) % 200);
                const month = 8;
                await completeMonth(page, headers, year, month);
                const main = await openMonth(page, year, month);

                await main.getByTestId('ea-monthly-signature-open').click();
                const dialog = openDialog(main);
                await expect(dialog).toBeVisible();
                await expect(dialog.getByRole('button', {name: 'Signierbares Monats-PDF herunterladen'}))
                    .toBeVisible();
                await expect(dialog.getByRole('button', {name: 'Signierte PDF hochladen'})).toBeVisible();
                const box = await dialog.boundingBox();
                expect(box).not.toBeNull();
                expect(box?.width).toBeLessThanOrEqual(390);
            });
    });
});
