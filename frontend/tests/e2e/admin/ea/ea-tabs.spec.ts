import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('EAR cockpit navigation', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super-Admin besucht alle dreizehn EAR-Tabs und prüft je ein semantisches Landmark', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await expect(page).toHaveURL(/\/steuern/);
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 })).toBeVisible();
        await expect(page.getByRole('tablist')).toBeVisible();

        // Reihenfolge und heading-Texte entsprechen TABS/tabLabel in ManagementEaView.tsx.
        const tabLandmarks: { id: string; tab: string; heading: string }[] = [
            { id: 'buchungen', tab: 'Buchungen', heading: 'Buchungen' },
            { id: 'wareneingang', tab: 'Wareneingang', heading: 'Wareneingang' },
            { id: 'belege', tab: 'Belege', heading: 'Belege' },
            { id: 'anlagen', tab: 'Anlagenverzeichnis', heading: 'Anlagenverzeichnis' },
            { id: 'nutzungseinlagen', tab: 'Nutzungseinlagen', heading: 'Nutzungseinlagen' },
            { id: 'monat', tab: 'Monat', heading: 'Monatsabschluss' },
            { id: 'auswertungen', tab: 'Auswertungen', heading: 'Auswertungen' },
            { id: 'reisen', tab: 'Reisen', heading: 'Reisekosten' },
            { id: 'steuer', tab: 'Steuer', heading: 'Einkommensteuer' },
            { id: 'ust', tab: 'USt', heading: 'Umsatzsteuer' },
            { id: 'antraege', tab: 'Anträge', heading: 'Anträge' },
            { id: 'signatur', tab: 'Signatur', heading: 'Signatur' },
            { id: 'einstellungen', tab: 'Einstellungen', heading: 'Unternehmensdaten' },
        ];

        for (const { id, tab, heading } of tabLandmarks) {
            await test.step(`Tab ${tab}`, async () => {
                const tabButton = page.getByRole('tab', { name: tab, exact: true });
                // The Anlagen panel is tall; after its heading assertion the
                // page can still be settling at a lower scroll position. Bring
                // the tab back into view so the click cannot land on a neighbour
                // in the 12-tab strip.
                await tabButton.scrollIntoViewIfNeeded();
                await tabButton.click();
                // The tab is URL-driven (selectTab → `bereich`). The History API
                // updates the URL synchronously, while the React render of the
                // selected panel can lag under parallel CI load. The panel
                // heading is rendered from the very same `tab` value as the
                // button's `aria-selected` (both are `tab === id`), so waiting
                // for it proves the selection actually committed — a stronger
                // end-state check than asserting the redundant ARIA attribute
                // inside a short 5s window. D-10: keep the scope on <main>.
                await expect(page).toHaveURL(new RegExp(`bereich=${id}(?:&|$)`), {timeout: 20_000});
                await expect(main.getByRole('heading', { name: heading, exact: true })).toBeVisible({timeout: 30_000});
            });
        }
    });

    test('Anlagen-Tab und Privat-Tab zeigen je ein Verzeichnis', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        // D-10: Panel-Inhalte bleiben auf das main-Landmark gescopt. Seit
        // 2026-11-28 sind AV und Nutzungseinlagen zwei eigenständige Tabs.
        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();

        const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        const privatePanel = main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]');
        await expect(businessPanel.getByRole('heading', { name: 'Anlagenverzeichnis' })).toBeVisible();
        await expect(privatePanel).toHaveCount(0);
        await expect(businessPanel.getByRole('button', { name: 'Anlagegut anlegen' })).toBeVisible();

        await page.getByRole('tab', { name: 'Nutzungseinlagen', exact: true }).click();
        await expect(main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
            .getByRole('heading', { name: 'Nutzungseinlagen' })).toBeVisible();
        await expect(main.locator('[data-testid="ea-assets-panel"][data-scope="business"]')).toHaveCount(0);
        await expect(main.locator('[data-testid="ea-assets-panel"][data-scope="nutzungseinlage"]')
            .getByRole('button', { name: 'Anlagegut anlegen' })).toBeVisible();
    });

    test('Monatsleiste bietet keine wirkungslose Monats- oder Jahranlage', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        // Der Monatsdatensatz entsteht implizit beim Abschließen
        // (EaMonthController::close() per updateOrCreate) und wird ohne Zeile
        // als `open` gelesen. Eine explizite Anlage hätte keine sichtbare
        // Wirkung; die Leiste bietet sie deshalb nicht an. Seit Test-User-
        // Blocker #3 sind alle zwölf Monate wählbar, auch leere. D-10: die
        // Leiste liegt im aside-Landmark, gescopt über ein semantisches Landmark.
        const monthControls = page.getByRole('complementary');
        // #155/#167: unterhalb von `lg` startet die Liste eingeklappt hinter
        // einer Zusammenfassungszeile, damit der Inhalt im ersten Viewport beginnt.
        // Auf Desktop ist der Umschalter nicht sichtbar und die Liste offen.
        const monthToggle = monthControls.getByTestId('ea-months-toggle');
        // Unter `lg` startet die Leiste eingeklappt; der Umschalter erscheint
        // erst, wenn die Ansicht nach dem Laden gemountet ist. Ein bloßes
        // `isVisible()` direkt nach der Navigation war false und hat den Klick
        // still übersprungen — danach war die eingeklappte Liste verborgen.
        // Auf Desktop bleibt die Liste offen und der Umschalter ist nicht da.
        if (test.info().project.name === 'Mobile Chrome') {
            await expect(monthToggle).toBeVisible();
            await monthToggle.click();
            await expect(monthToggle).toHaveAttribute('aria-expanded', 'true');
        }
        await expect(monthControls.getByText('Alle Monate des Jahres sind wählbar; ein Marker kennzeichnet Monate mit Buchungen.')).toBeVisible();

        await expect(monthControls.getByTestId('ea-month-option-1')).toBeVisible();
        await expect(monthControls.getByTestId('ea-month-option-12')).toBeVisible();
        await expect(monthControls.getByRole('button', { name: 'Neuer Monat' })).toHaveCount(0);
        await expect(monthControls.getByRole('button', { name: 'Ganzes Jahr anlegen' })).toHaveCount(0);
    });

    test('blendet die Blätter-Pfeile genau dann ein, wenn die Tabs nicht in die Leiste passen', { tag: ['@feature:ea'] }, async ({ page }) => {
        test.skip(test.info().project.name !== 'Desktop Chrome', 'Nur die breite Leiste ist hier die Frage');

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        // #155: die Zusicherung ist die Invariante, nicht eine Pixelbreite. Wie
        // breit dreizehn Tabs rendern, hängt an den Font-Metriken der Plattform;
        // „passen die Tabs ohne die Pfeile in die Zeile?" und „sind die Pfeile
        // sichtbar?" müssen sich immer ergänzen. Gemessen wird die Zeile
        // (`parent`), weil die Pfeile deren Breite mitbenutzen: die Leiste selbst
        // ist bei sichtbaren Pfeilen um 2×32 px plus Abstände schmaler.
        const tablist = page.getByRole('tablist');
        await expect(tablist).toBeVisible();
        const fitsWithoutArrows = await tablist.evaluate((element) => {
            const row = element.parentElement;
            return row !== null && element.scrollWidth <= row.clientWidth;
        });

        for (const name of ['Vorherige Bereiche anzeigen', 'Weitere Bereiche anzeigen']) {
            const arrow = page.getByRole('button', { name });
            if (fitsWithoutArrows) {
                await expect(arrow).toBeHidden();
            } else {
                await expect(arrow).toBeVisible();
            }
        }
    });

    test('CSV-Import der Belege zeigt deutsches Datei-Label und ein Import-Ergebnis', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Belege', exact: true }).click();
        await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible({timeout: 20_000});

        await expect(main.getByRole('heading', { name: 'Buchungen importieren (CSV)' })).toBeVisible();
        await expect(main.getByText('CSV-Datei', { exact: true })).toBeVisible();
        await expect(main.getByText('CSV-Datei auswählen', { exact: true })).toBeVisible();

        // Nur die Kopfzeile: der Import erzeugt keine Buchungen und kollidiert
        // damit nicht mit den parallelen Desktop-/Mobile-Projekten.
        const csv = 'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil\n';
        await main.getByLabel('CSV-Datei auswählen').setInputFiles({
            name: 'e2e-import.csv',
            mimeType: 'text/csv',
            buffer: Buffer.from(csv, 'utf-8'),
        });
        await expect(main.getByText('e2e-import.csv', { exact: true })).toBeVisible();

        await main.getByRole('button', { name: 'CSV importieren' }).click();
        await expect(main.getByRole('status').filter({ hasText: 'Import abgeschlossen' }))
            .toContainText('Import abgeschlossen: 0 angelegt, 0 übersprungen, davon 0 Duplikate.');
    });

    // #402/Item 5: der befüllte Import — 2 gültige Zeilen, dieselbe
    // Ausgabezeile als Duplikat in derselben Datei, eine Zeile ohne Betrag.
    // Bestand und Ergebnis werden per GET und nach Reload belegt; der
    // Kopfzeilen-Fall oben bleibt der schnelle Label-Test ohne Buchungen.
    test('CSV-Import mit Zeilen legt zwei Buchungen an und meldet Duplikat plus Fehler',
        { tag: ['@feature:ea'], lock: 'ea-month-2026-05' }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);

            await auth.login(superAdmin.email, superAdmin.password);
            const headers = {...await browserAuthHeadersFromPage(page), 'Accept': 'application/json'};
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await page.getByRole('tab', { name: 'Belege', exact: true }).click();
            await expect(main.getByRole('heading', { name: 'Belege', exact: true })).toBeVisible({timeout: 20_000});

            const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            const expenseReceipt = `E2E-CSV-A-${suffix}`;
            const incomeReceipt = `E2E-CSV-E-${suffix}`;
            const invalidReceipt = `E2E-CSV-X-${suffix}`;
            const expenseRow = `15.05.2026;Ausgabe;Software;E2E CSV Ausgabe;100,00;100;${expenseReceipt}`;
            const csv = [
                'Datum;Richtung;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
                expenseRow,
                `16.05.2026;Einnahme;Vermietung Einnahmen;E2E CSV Einnahme;200,00;100;${incomeReceipt}`,
                expenseRow,
                `17.05.2026;Ausgabe;Software;E2E CSV kaputt;kein-betrag;100;${invalidReceipt}`,
                '',
            ].join('\n');

            await main.getByLabel('CSV-Datei auswählen').setInputFiles({
                name: 'e2e-import-zeilen.csv',
                mimeType: 'text/csv',
                buffer: Buffer.from(csv, 'utf-8'),
            });
            await main.getByRole('button', { name: 'CSV importieren' }).click();
            await expect(main.getByRole('status').filter({ hasText: 'Import abgeschlossen' }))
                .toContainText('Import abgeschlossen: 2 angelegt, 2 übersprungen, davon 1 Duplikat.');

            const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
            expect(entriesResponse.ok()).toBe(true);
            const entries = (await entriesResponse.json() as {
                entries: Array<{
                    receipt_no: string | null;
                    direction: string;
                    amount_cents: number;
                    business_share: number;
                }>;
            }).entries;
            const storedExpense = entries.filter((entry) => entry.receipt_no === expenseReceipt);
            expect(storedExpense).toHaveLength(1);
            expect(storedExpense[0]?.direction).toBe('expense');
            expect(storedExpense[0]?.amount_cents).toBe(10000);
            expect(storedExpense[0]?.business_share).toBe(100);
            const storedIncome = entries.find((entry) => entry.receipt_no === incomeReceipt);
            expect(storedIncome?.direction).toBe('income');
            expect(storedIncome?.amount_cents).toBe(20000);
            expect(entries.some((entry) => entry.receipt_no === invalidReceipt)).toBe(false);

            await page.reload();
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
            await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();
            for (const receipt of [expenseReceipt, incomeReceipt]) {
                const row = main.locator('#ea-buchungen').locator('article:visible, tr:visible')
                    .filter({ hasText: receipt }).first();
                await expect(row).toBeVisible({ timeout: 20_000 });
            }
        });

    test('Monat zeigt den 💡-Kopfhinweis (EUE-116)', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Monat', exact: true }).click();

        await expect(main.getByRole('heading', { name: 'Monatsabschluss' })).toBeVisible({timeout: 20_000});
        await expect(main.getByText(/Rechenaufwendige Kalkulation/)).toBeVisible();
    });

    test('Auswertungen zeigen BE-ART, BA-ART und ZA als sichtbare Matrizen', { tag: ['@feature:ea-analytics'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Auswertungen', exact: true }).click();

        // D-10: alle Panel-Inhalte bleiben auf das main-Landmark gescopt.
        await expect(main.getByRole('heading', { name: /Auswertungsmatrizen/ })).toBeVisible({ timeout: 20_000 });
        await expect(main.getByRole('heading', { name: 'Einnahmen nach Art (BE-ART)' })).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Ausgaben nach Art (BA-ART)' })).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Zahlungsart (ZA)' })).toBeVisible();
    });

    test('ZA zeigt SOLL und Abweichung getrennt für Einnahmen und Ausgaben', { tag: ['@feature:ea-za-soll'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await page.getByRole('tab', { name: 'Auswertungen', exact: true }).click();

        await expect(main.getByRole('heading', { name: 'Zahlungsart (ZA)' })).toBeVisible({ timeout: 20_000 });
        await expect(main.getByRole('columnheader', { name: 'SOLL E/A' })).toBeVisible();
        await expect(main.getByText('Z / A · SE / SA / K').first()).toBeVisible();
        // Jede Zahlartenzeile weist beide SOLL-Seiten aus, auch ohne gesetzte Werte.
        await expect(main.getByText(/SE .* · SA .* · K /).first()).toBeVisible();
    });
});
