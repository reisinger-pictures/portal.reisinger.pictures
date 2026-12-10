import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('EAR sub-application', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super-Admin moves through the EAR tabs, books an entry, calculates travel and VAT and compares the depreciation', { tag: ['@feature:ea'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);

        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        await expect(page).toHaveURL(/\/steuern/);
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 })).toBeVisible();
        await expect(page.getByRole('tablist')).toBeVisible();
        await expect(main.getByRole('heading', { name: 'Übersicht 2026' })).toBeVisible();

        // Stammdaten: gepinnte Kataloge und Reise-Pauschale Inland.
        await page.getByRole('tab', { name: 'Einstellungen' }).click();
        await expect(main.getByRole('heading', { name: 'Stammdaten und Kataloge' })).toBeVisible();
        await expect(main).toContainText('Inland: 30,00 € Tag und 17,00 € Nächtigung.');
        await expect(main.getByRole('heading', { name: 'Feiertage' })).toBeVisible();

        // Buchung anlegen: D-95/#86 — je Buchungsart ein eigener Dialog, es gibt
        // keinen generischen „+ Buchung"-Button mehr.
        await page.getByRole('tab', { name: 'Buchungen' }).click();
        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(dialog).toBeVisible();
        await dialog.getByLabel('Monat').selectOption({ label: 'Mai' });
        // Der zugrunde liegende <select> trägt den registrierten Feldnamen
        // `kindType`. `getByLabel('Art')` wäre hier mehrdeutig, seit das neue
        // Feld `Zahlungsart` den Teilstring „Art" enthält (strict-mode violation).
        await dialog.locator('select[name="kindType"]').selectOption({ label: 'Software' });
        await dialog.getByLabel('Betrag (€)').fill('100');
        await dialog.getByLabel('Betriebsanteil (%)').fill('60');
        // #80: Datum und Belegnummer sind Pflicht; die Nummer ist vorbelegt.
        await expect(dialog.getByLabel('Datum')).not.toBeEmpty();
        // Eindeutige Belegnummer: der E2E-Brand wird zwischen Läufen geteilt.
        const receiptNo = `E2E-BUCH-${Date.now()}`;
        await dialog.getByLabel('Belegnummer').fill(receiptNo);
        // D-104: Beschreibung ist Pflicht und wird im Formular geprüft.
        await dialog.getByLabel('Beschreibung').fill('E2E Softwarelizenz');
        // EUE-005/006: Zahlungsart und Projekt sind im Buchungsdialog wählbar.
        await expect(dialog.getByLabel('Zahlungsart')).toBeVisible();
        await dialog.getByLabel('Zahlungsart').selectOption({ label: 'Bar' });
        await expect(dialog.getByLabel('Projekt')).toBeVisible();
        // EUE-039/040: USt-Behandlung (Reverse Charge / IG-Erwerb) ist wählbar.
        await expect(dialog.getByLabel('USt-Behandlung')).toBeVisible();
        await dialog.getByLabel('USt-Behandlung').selectOption({ label: 'IG-Erwerb 20 %' });
        await dialog.getByRole('button', { name: 'Buchung speichern' }).click();
        await expect(dialog).toHaveCount(0);

        // BE-16: der Create ist über die echte API belegt, nicht nur über die
        // Dialog-Schließung — die Buchung ist persistiert (Betrag/Anteil).
        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
        const entriesResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(entriesResponse.ok()).toBe(true);
        const storedEntry = ((await entriesResponse.json()) as {
            entries: Array<{ receipt_no: string | null; amount_cents: number; business_share: number }>;
        }).entries.find((entry) => entry.receipt_no === receiptNo);
        expect(storedEntry?.amount_cents).toBe(10000);
        expect(storedEntry?.business_share).toBe(60);

        // #264: the lists follow the cockpit month (December when this runs),
        // but the booking above is in May. Switch to the year scope so the row
        // is actually in the rendered list.
        await main.getByTestId('ea-entries-scope-switch').getByRole('checkbox').check();

        // EUR entries are brand-scoped; a super-admin shares the default brand
        // with the parallel Mobile project, so scope to the first matching entry
        // instead of relying on a single table-wide cell. The Buchungen panel
        // renders a table on desktop and cards below the md breakpoint, and both
        // markups stay in the DOM — :visible selects the one actually rendered
        // at this viewport, so each shard verifies its own visible list rather
        // than the hidden counterpart (Playwright also matches display:none).
        const bookedEntry = main.locator('#ea-buchungen').locator('article:visible, tr:visible').filter({ hasText: receiptNo }).first();
        await expect(bookedEntry).toContainText('Software');
        await expect(bookedEntry).toContainText('60 %');
        await expect(bookedEntry).toContainText('60,00 €');

        // BE-16: auch nach einem Reload ist die Zeile aus der API da — kein
        // reiner SWR-Cache-Treffer.
        await page.reload();
        await expect(main.getByRole('heading', { name: 'Buchungen', exact: true }))
            .toBeVisible({ timeout: 30_000 });
        await expect(bookedEntry).toContainText('60,00 €');

        // Reisen: Kilometer, Tagesgeld und Nächtigung.
        await page.getByRole('tab', { name: 'Reisen' }).click();
        await main.getByRole('button', { name: 'Reisekosten berechnen' }).click();
        // The assertion goes to the result group, not to loose text in `<main>`:
        // `getByText('50,00 €')` also matches `250,00 €` (the month overview in
        // the same landmark) because that string contains it, which made CI fail
        // in strict mode on three attempts — independent of whether the
        // calculation had rendered. `toHaveText` compares the whole cell, so no
        // surrounding figure can satisfy the expectation.
        const travelResult = main.getByTestId('ea-travel-result');
        await expect(travelResult).toBeVisible();
        await expect(travelResult.getByTestId('ea-travel-kilometre')).toHaveText('50,00 €');

        // Umsatzsteuer: acht Kennzahlen und Zahllast.
        await page.getByRole('tab', { name: 'USt' }).click();
        await main.getByLabel('Kleinunternehmer-Umsatz (€)').fill('1000');
        await main.getByRole('button', { name: 'Kennzahlen berechnen' }).click();
        await expect(main.getByRole('cell', { name: 'KZ 016' })).toBeVisible();
        await expect(main.getByRole('cell', { name: '1.000,00 €' }).first()).toBeVisible();

        // Anlagen (#90): der Vergleichsrechner ist durch den Abschreibungsverlauf
        // im Anlage-Dialog ersetzt — informative Projektion aus den Eingaben.
        await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
        const businessPanel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
        await businessPanel.getByRole('button', { name: 'Anlagegut anlegen' }).click();
        const assetDialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
        await expect(assetDialog).toBeVisible();

        await assetDialog.getByLabel('Bezeichnung').fill('DEG-012 E2E-Gut');
        await assetDialog.getByLabel('Rechnungsnummer des Lieferanten').fill(`DEG-012-${Date.now()}`);
        await assetDialog.getByLabel('Lieferant', {exact: true}).fill('Lieferant');
        await assetDialog.getByLabel('Anschaffungsdatum').fill('2026-01-15');
        await assetDialog.getByLabel('Anschaffungskosten (€)').fill('20000');
        await assetDialog.getByLabel('Nutzungsdauer (Jahre)').fill('10');

        const projection = assetDialog.getByTestId('ea-depreciation-projection');
        await expect(projection.getByText('Abschreibungsverlauf', { exact: true })).toBeVisible({ timeout: 20_000 });
        // 20000 € / 10 Jahre linear = 2.000,00 €; 30 % degressiv im ersten Jahr
        // = 6.000,00 €. Beide Spalten stehen nebeneinander, gebucht wird nichts.
        await expect(projection.getByRole('cell', { name: '2.000,00 €' }).first()).toBeVisible();
        await expect(projection.getByRole('cell', { name: '6.000,00 €' }).first()).toBeVisible();
        await expect(projection.getByTestId('ea-projection-completed')).toContainText('2035');
        await assetDialog.getByRole('button', { name: 'Schließen' }).click();
        // Getippte Werte machen den Dialog „dirty": der gemeinsame Schutz aus
        // #221/#239 fragt vor dem Verwerfen nach.
        await page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' })
            .getByRole('button', { name: 'Verwerfen' }).click();
        await expect(assetDialog).toHaveCount(0);

        await page.getByRole('banner').getByRole('link', { name: 'Zurück zum Portal' }).click();

        await expect(page).toHaveURL('/');
        await expect(page.getByRole('heading', { name: /Einnahmen Ausgaben Rechnung ·/, level: 1 })).toHaveCount(0);
        await expect(page.getByRole('complementary').getByRole('link', { name: 'EA Rechnung' })).toBeVisible();
    });
});
