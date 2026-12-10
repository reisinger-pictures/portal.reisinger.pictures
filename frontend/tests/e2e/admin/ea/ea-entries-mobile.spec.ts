import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * BE-15/BE-06/BE-08/BE-12: die Buchungen-Kartenansicht wird im echten
 * Mobile-Chrome-Projekt bewiesen — Validierung und Speichern über den Dialog,
 * eine lange Belegnummer ohne Umbruch in der Karte, eine eigene Nummer in
 * der Karte und die fokussierbare Prüf-Pill mit vollem Hinweistext. Jede
 * Buchung wird zusätzlich per GET belegt (BE-16-Muster aus
 * `ea-entries-receipt-multiple.spec.ts`): Jahr aus dem Banner-Select lesen,
 * API-Schreibzugriffe, Reload, Sichtprüfung in der Karte.
 *
 * Panel-Locators bleiben in <main> gescoped (D-10), der Jahr-Select im Banner.
 */
test.describe('EAR Buchungen auf dem Telefon — Kartenansicht (BE-15)', () => {
    test.skip(({ isMobile }) => !isMobile, 'Die Kartenansicht läuft nur im Mobile-Chrome-Projekt.');

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };
    let year: number;

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function login(page: Page): Promise<Record<string, string>> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        return { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
    }

    /** Größtes wirklich angebotenes Jahr wählen; Buchungen-Tab im Jahres-Scope. */
    async function bootBuchungen(page: Page): Promise<Record<string, string>> {
        const headers = await login(page);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        const yearSelect = page.getByRole('banner').getByRole('combobox', { name: 'Jahr', exact: true });
        await expect(yearSelect).toBeVisible();
        const options = await yearSelect.evaluate((element) =>
            Array.from((element as HTMLSelectElement).options)
                .map((option) => Number(option.value))
                .filter((candidate) => Number.isInteger(candidate) && candidate > 0),
        );
        expect(options.length).toBeGreaterThan(0);
        year = Math.max(...options);
        await yearSelect.selectOption(String(year));
        await expect(yearSelect).toHaveValue(String(year));

        await page.getByRole('tab', { name: 'Buchungen' }).click();
        await expect(page.getByRole('main').getByRole('heading', { name: 'Buchungen', exact: true }))
            .toBeVisible({ timeout: 30_000 });
        await page.getByRole('main').getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
        return headers;
    }

    /** API-Schreibzugriffe umgehen SWR; ein Reload holt die Zeilen frisch. */
    async function reloadBuchungen(page: Page): Promise<Locator> {
        await page.reload();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', { name: 'Buchungen', exact: true }))
            .toBeVisible({ timeout: 30_000 });
        await expect(page.getByRole('banner').getByRole('combobox', { name: 'Jahr', exact: true }))
            .toHaveValue(String(year));
        return main;
    }

    async function fetchEntry(page: Page, headers: Record<string, string>, receipt: string) {
        const response = await page.request.get(`/api/management/ea/entries?year=${year}`, { headers });
        expect(response.ok()).toBe(true);
        const body = await response.json() as {
            entries: Array<{ receipt_no: string | null; amount_cents: number }>;
        };
        const found = body.entries.find((item) => item.receipt_no === receipt);
        if (!found) throw new Error(`entry ${receipt} is missing from GET /api/management/ea/entries`);
        return found;
    }

    /** Eine Zeile der Kartenansicht am Mobil-Viewport. */
    function cardOf(main: Locator, receipt: string): Locator {
        return main.getByTestId('ea-entries-section-expense')
            .locator('article:visible')
            .filter({ hasText: receipt })
            .first();
    }

    test('validiert und speichert im Dialog, die Karte hält die lange Belegnummer einzeilig (BE-15/BE-12)',
        { tag: ['@mobile', '@regression', '@feature:ea-entries-mobile'] }, async ({ page }) => {
            const headers = await bootBuchungen(page);
            const main = page.getByRole('main');
            const receipt = `E2E-MOBIL-${Date.now()}-LANGER-TOKEN-UMLAUT`;

            await main.getByRole('button', { name: '+ Ausgabe' }).click();
            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog).toBeVisible();
            const save = dialog.getByRole('button', { name: 'Buchung speichern' });
            await expect(save).toBeDisabled();

            await dialog.locator('select[name="kindType"]').selectOption({ label: 'Software' });
            await dialog.getByLabel('Betrag (€)').fill('100');
            await dialog.getByLabel('Belegnummer').fill(receipt);
            await dialog.getByLabel('Beschreibung').fill('E2E Mobile Buchung');
            await expect(save).toBeEnabled();
            await save.click();
            await expect(dialog).toHaveCount(0);

            // Persistenz per GET, unabhängig vom gerenderten DOM.
            expect((await fetchEntry(page, headers, receipt)).amount_cents).toBe(10000);

            const card = cardOf(main, receipt);
            await expect(card).toBeVisible();
            await expect(card).toContainText('Software');

            // BE-12: die lange Belegnummer bleibt in der Karte einzeilig.
            const receiptCell = card.getByTestId('ea-entry-receipt-card');
            await expect(receiptCell).toContainText(receipt);
            const lineCount = await receiptCell.evaluate((element) => {
                const range = document.createRange();
                range.selectNodeContents(element);
                return range.getClientRects().length;
            });
            expect(lineCount).toBe(1);

            // BE-06: die Kernaktionen der Karte sind mindestens 44 px hoch.
            const edit = card.getByRole('button', { name: 'Bearbeiten' });
            const editBox = await edit.boundingBox();
            expect(editBox).not.toBeNull();
            expect(editBox!.height).toBeGreaterThanOrEqual(44);
        });

    test('zeigt eigene Nummer und fokussierbare Prüf-Pill in der Karte (BE-15/BE-08)',
        { tag: ['@mobile', '@regression', '@feature:ea-entries-mobile'] }, async ({ page }) => {
            const headers = await bootBuchungen(page);
            const receipt = `E2E-MOBIL-WEB-${Date.now()}`;
            const ownReceipt = `E2E-EIGEN-${Date.now()}`;

            const created = await page.request.post('/api/management/ea/entries', {
                headers,
                data: {
                    year, month: 5, day: 1, direction: 'expense', kind_type: 'Wareneinkäufe',
                    category: 'Wareneinkäufe', business_share: 100, amount_cents: 10000,
                    description: 'E2E Mobile Wareneinkauf', receipt_no: receipt,
                    own_receipt_no: ownReceipt,
                },
            });
            expect(created.status()).toBe(201);
            expect((await fetchEntry(page, headers, receipt)).amount_cents).toBe(10000);

            const main = await reloadBuchungen(page);
            const card = cardOf(main, receipt);
            await expect(card).toBeVisible();

            // Eigene Nummer steht in der Karte (BE-15).
            await expect(card).toContainText(ownReceipt);

            // BE-08: die offene WEB-Prüfung ist in der Karte sichtbar und per
            // Tastatur erreichbar — fokussierbar mit vollem Hinweis als Name.
            const pill = card.getByText(/Wareneingang ohne zugeordneten Lieferschein/).first();
            await expect(pill).toBeVisible();
            const pillElement = pill.locator('xpath=ancestor::span[@tabindex="0"][1]');
            await expect(pillElement).toHaveAttribute('tabindex', '0');
            // Der accessible Name trägt die volle Meldung (Nachricht + Hinweis);
            // die Nachricht ist durch ea-entry-validation.spec.ts als stabil
            // belegt, der Hinweis ist serverseitig formuliert.
            await expect(pillElement).toHaveAttribute(
                'aria-label',
                expect.stringContaining('Wareneingang ohne zugeordneten Lieferschein'),
            );
        });
});
