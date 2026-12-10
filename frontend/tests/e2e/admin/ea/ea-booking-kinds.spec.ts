import { test, expect, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * Portal #81/D-95: Buchungsarten sind je Brand verwaltbar, und die Richtung
 * ergibt sich aus der Art (Ausgabe-Dialog vs. Einnahme-Dialog) statt aus einem
 * Richtungs-Select im Formular.
 *
 * Der Test läuft gegen das geteilte E2E-Brand; jede Art trägt deshalb einen
 * eindeutigen Namen je Lauf und wird am Ende wieder entfernt, damit spätere
 * Läufe keine Dubletten sehen.
 */
test.describe('EAR Buchungsarten-Verwaltung (D-95, #81)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    // Die Arten-Liste ist brandweit und wird als **ganze Liste** per PUT
    // geschrieben. Zwei parallele Projekte (Desktop + Mobile) würden sich
    // gegenseitig die frisch angelegte Art überschreiben, weil der zweite
    // Schreiber seinen Stand ohne die Zeile des ersten sendet. Der Ablauf ist
    // geräteunabhängig und in `EaKindsSettingsPanel.test.tsx` zusätzlich
    // abgedeckt, deshalb läuft er genau einmal.
    test.skip(({ isMobile }) => isMobile, 'Brandweite Liste: parallele Projekte überschreiben sich beim vollen PUT');

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    // #200: der globale „serverseitig gepinnt"-Hinweis erklärt nicht, ab wann
    // eine Änderung gilt. Die echte Regel steht an den editierbaren Feldern.
    test('Hinweis auf neue Buchungen an den bearbeitbaren Feldern (#200)', { tag: ['@feature:ea-booking-kinds'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', { name: 'Einstellungen', exact: true }).click();

        const years = await page.request.get('/api/management/ea/years');
        expect(years.ok()).toBe(true);
        const { last_pinned_year: pinnedYear } = await years.json() as { last_pinned_year: number };
        const hint = `Änderungen gelten für neue Buchungen; bestehende Buchungen behalten ihre gespeicherten Werte. ${pinnedYear} ist die gepinnte Regelbasis für die Buchungsjahre.`;

        const main = page.getByRole('main');
        await expect(main.getByTestId('ea-settings-validity')).toContainText(hint);
        await expect(main.getByTestId('ea-kinds-validity')).toContainText(hint);
    });

    test('Art anlegen, speichern, wiederfinden und entfernen', { tag: ['@feature:ea-booking-kinds'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const kindName = `E2E-Art-${Date.now()}`;

        /** Die Ausgaben-Art-Eingaben in genau der Reihenfolge, die das Formular rendert. */
        const expenseArtInputs = (panel: Locator): Locator =>
            panel.getByLabel(/^Art \d+ \(Ausgaben\)$/);

        const indexOfKind = async (panel: Locator): Promise<number> => {
            const index = await expenseArtInputs(panel).evaluateAll(
                (inputs, name) => inputs.findIndex((input) => (input as HTMLInputElement).value === name),
                kindName,
            );
            expect(index, `Die Art ${kindName} steht im Formular`).toBeGreaterThanOrEqual(0);
            return index;
        };

        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');

        await page.getByRole('tab', { name: 'Einstellungen', exact: true }).click();

        const panel = page.getByTestId('ea-kinds-settings-panel');
        await expect(panel.getByRole('heading', { name: 'Arten der Buchhaltung' })).toBeVisible({ timeout: 20_000 });

        // Die Erfolgsmeldung liegt im Wrapper um das Formular, nicht im
        // Formular selbst (`data-testid` sitzt am <form>).
        const main = page.getByRole('main');
        const savedMessage = main.getByText('Die Arten wurden gespeichert.', { exact: true });

        await test.step('Ausgaben-Art mit AfA-Kennzahl und Vorgabe-Nutzungsdauer anlegen', async () => {
            await panel.getByRole('button', { name: 'Ausgaben-Art hinzufügen' }).click();
            await expenseArtInputs(panel).last().fill(kindName);
            // Option values sind die KZ-Codes; im E2E-Lauf tragen die Labels nur
            // den Code (kein " - Bezeichnung"), ein Label-Match liefe in einen Timeout.
            await panel.getByLabel(/^E1A\/E1B-Kennzahl \d+ \(Ausgaben\)$/).last().selectOption('9130');
            await panel.getByLabel(/^Nutzungsdauer \d+ \(Ausgaben\)$/).last().fill('7');
            await panel.getByRole('button', { name: 'Arten speichern' }).click();
            await expect(savedMessage).toBeVisible({ timeout: 20_000 });

            const saved = await page.request.get('/api/management/ea/kinds');
            expect(saved.ok()).toBe(true);
            const body = await saved.json() as { expense: { type: string; default_life_years: number | null }[] };
            expect(body.expense.find((kind) => kind.type === kindName)?.default_life_years).toBe(7);
        });

        await test.step('Die Art ist nach dem Neuladen noch da', async () => {
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
            await page.getByRole('tab', { name: 'Einstellungen', exact: true }).click();
            await expect(panel.getByRole('heading', { name: 'Arten der Buchhaltung' })).toBeVisible({ timeout: 20_000 });

            const kinds = await page.request.get('/api/management/ea/kinds');
            expect(kinds.ok()).toBe(true);
            const body = await kinds.json() as { expense: { type: string }[] };
            expect(body.expense.map((kind) => kind.type)).toContain(kindName);
        });

        await test.step('Die Richtung folgt der Art: nur der Ausgabe-Dialog kennt sie', async () => {
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();

            await main.getByRole('button', { name: '+ Ausgabe' }).click();
            const expenseDialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            // `getByLabel('Art')` wäre mehrdeutig (Feld „Zahlungsart"), und der
            // Pflicht-Stern steht im Accessible Name („Art *").
            await expect(expenseDialog.locator('select[name="kindType"]')).toContainText(kindName);
            // #236: die neuen Zusatzarten stehen in der Ausgaben-Auswahl.
            await expect(expenseDialog.locator('select[name="kindType"]')).toContainText('Kameras');
            await expect(expenseDialog.locator('select[name="kindType"]')).toContainText('Objektive');
            await expenseDialog.getByRole('button', { name: 'Schließen' }).click();
            await expect(expenseDialog).toHaveCount(0);

            await main.getByRole('button', { name: '+ Einnahme' }).click();
            const incomeDialog = main.getByRole('dialog', { name: 'Neue Einnahme' });
            await expect(incomeDialog.locator('select[name="kindType"]')).not.toContainText(kindName);
            await incomeDialog.getByRole('button', { name: 'Schließen' }).click();
        });

        await test.step('Die Vorgabe-Nutzungsdauer wird im Anlagegut-Dialog übernommen', async () => {
            await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
            await main.getByRole('button', { name: 'Anlagegut anlegen' }).click();
            const dialog = main.getByRole('dialog', { name: 'Anlagegut anlegen' });

            await dialog.getByLabel('Bezeichnung').fill(kindName);
            await dialog.getByLabel('Rechnungsnummer des Lieferanten').fill('R-E2E');
            await dialog.getByLabel('Lieferant', {exact: true}).fill('Händler');
            await dialog.getByLabel('Anschaffungskosten (€)').fill('1500');
            await dialog.getByLabel(/AfA-Kategorie/).selectOption(kindName);

            await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toHaveValue('7');

            // #236/#288: Kameras und Objektive kommen als Zusatz-Vorgaben mit
            // KZ 9130 und übernehmen beide ihre Nutzungsdauer von 5 Jahren.
            const category = dialog.getByLabel(/AfA-Kategorie/);
            await expect(category.locator('option').filter({ hasText: 'Kameras' })).toHaveCount(1);
            await expect(category.locator('option').filter({ hasText: 'Objektive' })).toHaveCount(1);
            await category.selectOption('Kameras');
            await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toHaveValue('5');
            await category.selectOption('Objektive');
            await expect(dialog.getByLabel('Nutzungsdauer (Jahre)')).toHaveValue('5');

            await dialog.getByRole('button', { name: 'Schließen' }).click();
            // Getippte Werte machen den Dialog „dirty": der gemeinsame Schutz
            // aus #221/#239 fragt vor dem Verwerfen nach.
            await page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' })
                .getByRole('button', { name: 'Verwerfen' }).click();
            await expect(dialog).toHaveCount(0);
        });

        await test.step('Art entfernen wirkt dauerhaft', async () => {
            await page.getByRole('tab', { name: 'Einstellungen', exact: true }).click();
            await expect(panel.getByRole('heading', { name: 'Arten der Buchhaltung' })).toBeVisible({ timeout: 20_000 });

            const rowNumber = 1 + await indexOfKind(panel);
            await panel.getByRole('button', { name: `Art ${rowNumber} (Ausgaben) entfernen` }).click();
            await panel.getByRole('button', { name: 'Arten speichern' }).click();
            await expect(savedMessage).toBeVisible({ timeout: 20_000 });

            const kinds = await page.request.get('/api/management/ea/kinds');
            expect(kinds.ok()).toBe(true);
            const body = await kinds.json() as { expense: { type: string }[] };
            expect(body.expense.map((kind) => kind.type)).not.toContain(kindName);
        });
    });
});
