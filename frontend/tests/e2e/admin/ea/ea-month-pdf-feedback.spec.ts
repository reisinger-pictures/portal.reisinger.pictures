import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #271/#274 — Der Monatsbericht muss eine vollständige Beleglage haben. Eine
 * Buchung ohne Beleg lässt den Download mit 422 scheitern; die Oberfläche
 * nennt die fehlende Belegnummer, statt eine rohe JSON-Seite zu zeigen. Der
 * Download läuft jetzt im „Monat signieren"-Dialog; nach dem Beleg-Upload
 * liefert derselbe Dialog-Download das PDF und zeigt die Meldung inline.
 *
 * Das Buchungsjahr ist pro Lauf eindeutig (wie in ea-month-close.spec.ts),
 * damit parallele Läufe sich nicht gegenseitig sperren. Der Monat ist keiner
 * der Quartalsmonate (SV-9225-Check). Navigation und Ansicht folgen dem
 * dokumentierten Weg: Tab → Jahr-Select → Monatsleiste, ohne `page.goto`;
 * alle Locators sind auf <main> gescoped (D-10). Desktop only: der Lauf
 * schreibt ein eigenes Buchungsjahr und lädt einen Beleg hoch.
 */
test.describe('EAR Monatsbericht — Feedback zur Beleglage (#271/#274)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: ein eigenes Buchungsjahr pro Lauf');

    const uniqueYear = 2100 + (Math.floor(Date.now() / 1000) % 800);
    // Monat 8: 9/10/11 gehören den E1-, Kachel- und Abschluss-Specs desselben
    // Jahres-Namensraums.
    const month = 8;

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

    async function openMonthTab(page: Page): Promise<Locator> {
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Monat', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Monatsabschluss', exact: true}))
            .toBeVisible({timeout: 30_000});
        return main;
    }

    async function selectYearAndMonth(page: Page, main: Locator): Promise<void> {
        const yearSelect = page.getByRole('combobox', {name: 'Jahr', exact: true});
        await yearSelect.selectOption(String(uniqueYear));
        await expect(yearSelect).toHaveValue(String(uniqueYear));
        const rail = page.getByRole('complementary', {name: 'Monate'});
        const toggle = rail.getByTestId('ea-months-toggle');
        if (await toggle.isVisible()) await toggle.click();
        await rail.getByTestId(`ea-month-option-${month}`).click();
        // The cockpit heading names the effective month/year, so the PDF
        // assertions below cannot silently run on the default month.
        await expect(main.getByRole('heading', {name: `August ${uniqueYear}`, exact: true})).toBeVisible();
    }

    test('nennt die fehlende Belegnummer und lädt nach dem Upload mit inline-Meldung',
        {tag: ['@regression', '@feature:ea-pdf']}, async ({page}) => {
            const headers = await login(page);
            const receiptNo = `E2E-PDF-${Date.now()}`;

            const entry = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year: uniqueYear,
                    month,
                    day: 12,
                    direction: 'expense',
                    kind_type: 'Software',
                    category: 'Software',
                    description: 'E2E Monatsbericht Beleglage',
                    business_share: 100,
                    amount_cents: 1990,
                    receipt_no: receiptNo,
                },
            });
            expect(entry.status(), await entry.text()).toBe(201);

            const main = await openMonthTab(page);
            await selectYearAndMonth(page, main);

            const signButton = main.getByTestId('ea-month-sign');
            await expect(signButton).toBeEnabled();
            await signButton.click();
            const dialog = main.getByRole('dialog', {name: 'Monat signieren'});
            await expect(dialog).toBeVisible();
            const downloadButton = dialog.getByTestId('ea-monthly-signature-download');

            const failed = page.waitForResponse((response) =>
                new URL(response.url()).pathname === '/api/management/ea/pdf/month'
                && response.status() === 422);
            await downloadButton.click();
            expect((await failed).status()).toBe(422);

            // Die 422-Meldung gehört zum Dialog; der Fehler wird über seinen
            // testid statt über eine beliebige Alert-Rolle im <main> gesucht.
            const alert = dialog.getByTestId('ea-monthly-signature-download-error');
            await expect(alert).toBeVisible();
            await expect(alert).toContainText(receiptNo);
            await expect(alert).toContainText('Fehlende Belege:');

            // Der Beleg entsteht über den echten Upload-Endpunkt. Neue Bytes,
            // damit ein paralleler Lauf nicht denselben sha256 wiederverwendet.
            const pdfBytes = Buffer.concat([
                Buffer.from('%PDF-1.4\n% E2E Monatsbericht Beleglage\n'),
                Buffer.from(`% ${receiptNo}-${Date.now()}-${Math.random()}\n`),
            ]);
            const uploaded = await page.request.post('/api/management/ea/documents', {
                headers,
                multipart: {
                    file: {name: `${receiptNo}.pdf`, mimeType: 'application/pdf', buffer: pdfBytes},
                    year: String(uniqueYear),
                    month: String(month),
                    receipt_no: receiptNo,
                },
            });
            expect([200, 201]).toContain(uploaded.status());

            // #271: the month report is a download, not an inline preview.
            const header = await page.request.get(
                `/api/management/ea/pdf/month?year=${uniqueYear}&month=${month}`,
                {headers},
            );
            expect(header.status()).toBe(200);
            expect(header.headers()['content-disposition'] ?? '').toContain('attachment');

            const download = page.waitForEvent('download');
            await downloadButton.click();
            const report = await download;
            expect(report.suggestedFilename()).toMatch(/\.pdf$/);

            await expect(dialog.getByTestId('ea-monthly-signature-success'))
                .toContainText('Der aktuelle Monatsbericht wurde heruntergeladen.');
            await expect(alert).toHaveCount(0);
        });
});
