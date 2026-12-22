import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { browserAuthHeadersFromPage } from '../../helpers/BrowserAuthHeaders';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * D-95 (#79/#80/#81/#86): one dedicated button and dialog per booking type.
 * There is no generic booking form and the direction is fixed by the dialog.
 */
test.describe('EA booking dialogs', () => {
    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('expense and income each open their own dialog with date and receipt', { tag: ['@feature:ea-booking-dialogs'] }, async ({ page }) => {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email);
        await sidebar.navigateTo('EA Rechnung');

        const main = page.getByRole('main');
        // Die EA-Tab-Leiste steht als Geschwister von <main> (D-10 gilt für
        // Dialoge), deshalb bleibt der Tab-Locator seitenweit.
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();

        await expect(main.getByRole('button', { name: '+ Ausgabe' })).toBeVisible({ timeout: 20_000 });
        await expect(main.getByRole('button', { name: '+ Einnahme' })).toBeVisible();
        // D-132/#290: der Rechnungseintritt ist der Upload mit Dateipicker
        // plus Drop-Zone, nicht mehr der Button „Rechnung vorbereiten".
        await expect(main.getByRole('button', { name: 'Datei hochladen' })).toBeVisible();
        await expect(main.getByTestId('ea-upload-dropzone')).toBeVisible();
        await expect(main.getByRole('button', { name: '+ Buchung' })).toHaveCount(0);

        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const expense = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(expense).toBeVisible();
        await expect(expense.getByLabel('Betriebsanteil (%)')).toHaveAttribute('step', '5');
        await expect(expense.getByText('Privatanteil: 0 %', { exact: true })).toBeVisible();
        await expect(expense.getByLabel('Datum')).toBeVisible();
        await expect(expense.getByLabel('Belegnummer')).not.toBeEmpty();

        await expense.getByLabel('Betrag (€)').fill('120');
        await expense.getByLabel('Betriebsanteil (%)').fill('70');
        // #170: die Katalogvorgabe überschreibt keinen selbst eingetragenen
        // Anteil — erst dieser Wechsel stellt den Fehler nach.
        await expense.locator('select[name="kindType"]').selectOption({ label: 'Software' });
        await expect(expense.getByLabel('Betriebsanteil (%)')).toHaveValue('70');
        await expense.getByLabel('Beschreibung').fill('E2E Softwarelizenz');
        await expect(expense.getByText(/Privatanteil: 30 %/)).toBeVisible();
        // BE-16: eindeutige Nummer, damit der Create per GET belegt werden kann.
        const expenseReceipt = `E2E-DLG-AUS-${Date.now()}`;
        await expense.getByLabel('Belegnummer').fill(expenseReceipt);
        await expense.getByRole('button', { name: 'Buchung speichern' }).click();
        await expect(expense).toHaveCount(0);

        const booked = main.locator('#ea-buchungen').locator('article:visible, tr:visible').filter({ hasText: 'Software' }).first();
        await expect(booked).toContainText('70 %');
        await expect(booked).toContainText('120,00 €');

        const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
        const expenseStored = async () => {
            const response = await page.request.get('/api/management/ea/entries?year=2026', { headers });
            expect(response.ok()).toBe(true);
            return ((await response.json()) as {
                entries: Array<{ receipt_no: string | null; direction: string; amount_cents: number; business_share: number }>;
            }).entries.find((entry) => entry.receipt_no === expenseReceipt);
        };
        const storedExpense = await expenseStored();
        expect(storedExpense?.amount_cents).toBe(12000);
        expect(storedExpense?.business_share).toBe(70);

        await main.getByRole('button', { name: '+ Einnahme' }).click();
        const income = main.getByRole('dialog', { name: 'Neue Einnahme' });
        await expect(income).toBeVisible();
        await expect(income.getByLabel('Betriebsanteil')).toBeVisible();
        // #176/#293/#468: genau eine Schließen-Aktion — die gemeinsame
        // Header-Aktion als Icon-only-✕ mit aria-label „Schließen".
        const dismissals = income.getByRole('button', { name: 'Schließen' });
        await expect(dismissals).toHaveCount(1);
        await expect(dismissals).toHaveAttribute('aria-label', 'Schließen');
        await expect(dismissals).not.toContainText('Schließen');
        await expect(dismissals).toHaveClass(/shrink-0/);

        // BE-16/#402: die Einnahmen-Seite wird auch gespeichert — der
        // POST selbst (201), der GET-Zustand (Betrag, Anteil, Nummer) und
        // der Reload danach belegen die Persistenz (vorher wurde der
        // Dialog nur geschlossen).
        const incomeReceipt = `E2E-DLG-EIN-${Date.now()}`;
        await income.locator('select[name="kindType"]').selectOption({ label: 'Vermietung Einnahmen' });
        await income.getByLabel('Betriebsanteil').fill('80');
        await income.getByLabel('Betrag (€)').fill('500');
        await income.getByLabel('Belegnummer').fill(incomeReceipt);
        await income.getByLabel('Beschreibung').fill('E2E Mieteinnahme');
        const incomeCreated = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && new URL(response.url()).pathname === '/api/management/ea/entries');
        await income.getByRole('button', { name: 'Buchung speichern' }).click();
        expect((await incomeCreated).status()).toBe(201);
        await expect(income).toHaveCount(0);

        const incomeResponse = await page.request.get('/api/management/ea/entries?year=2026', { headers });
        expect(incomeResponse.ok()).toBe(true);
        const storedIncome = ((await incomeResponse.json()) as {
            entries: Array<{
                receipt_no: string | null;
                direction: string;
                amount_cents: number;
                business_share: number;
            }>;
        }).entries.find((entry) => entry.receipt_no === incomeReceipt);
        expect(storedIncome?.direction).toBe('income');
        expect(storedIncome?.amount_cents).toBe(50000);
        expect(storedIncome?.business_share).toBe(80);

        // Persistenz nach hartem Reload (der Mobile-Lauf desselben Falls
        // ist der mobil ausgeführte Geld-Persistenz-Beweis, #402-Aufräumen).
        await page.reload();
        await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
        const reloadedRow = main.locator('#ea-buchungen')
            .locator('article:visible, tr:visible')
            .filter({ hasText: incomeReceipt })
            .first();
        await expect(reloadedRow).toBeVisible({ timeout: 20_000 });
        await expect(reloadedRow).toContainText('500,00 €');
    });

    test('#174: 2026 behält den bisherigen Belegnummern-Vorschlag (D-122-Ausnahme)', { tag: ['@feature:ea-booking-dialogs'] }, async ({ page }) => {
        await new AuthHelper(page).login(superAdmin.email);
        // Das Ausnahmejahr hängt am Buchungsjahr, nicht an der Systemuhr: der
        // Deep-Link pinnt 2026, damit die Erwartung 2027 nicht umkippt.
        await page.goto('/steuern?bereich=buchungen&jahr=2026');

        const main = page.getByRole('main');
        await expect(main.getByRole('button', { name: '+ Ausgabe' })).toBeVisible({ timeout: 20_000 });

        // 2026 ist das Ausnahmejahr: der Vorschlag bleibt das nicht
        // verbindliche B-<Jahr><Monat>-<Nummer> und ist überschreibbar. Erst ab
        // 2027 gilt der richtungsabhängige E/A-Vorschlag (Vitest pinnt ihn).
        await main.getByRole('button', { name: '+ Ausgabe' }).click();
        const expense = main.getByRole('dialog', { name: 'Neue Ausgabe' });
        await expect(expense.getByLabel('Belegnummer')).toHaveValue(/^B-2026\d{2}-\d{3,}$/);
        await expense.getByLabel('Belegnummer').fill('EIGENE-2026-01');
        await expect(expense.getByLabel('Belegnummer')).toHaveValue('EIGENE-2026-01');
        await expense.getByRole('button', { name: 'Schließen' }).click();
        // Getippte Werte machen den Dialog „dirty": der gemeinsame Schutz aus
        // #221/#239 fragt vor dem Verwerfen nach.
        await page.getByRole('dialog', { name: 'Ungespeicherte Änderungen' })
            .getByRole('button', { name: 'Verwerfen' }).click();
        await expect(expense).toHaveCount(0);

        await main.getByRole('button', { name: '+ Einnahme' }).click();
        const income = main.getByRole('dialog', { name: 'Neue Einnahme' });
        await expect(income.getByLabel('Belegnummer')).toHaveValue(/^B-2026\d{2}-\d{3,}$/);
        await income.getByRole('button', { name: 'Schließen' }).click();
        await expect(income).toHaveCount(0);
    });

    // #168: `default_business_share` aus `GET /ea/settings` hatte keinen
    // Verbraucher — der Dialog startete immer mit 100 %. Der Seed setzt 100,
    // deshalb belegt dieser Lauf die Übereinstimmung zwischen API und Dialog;
    // der trennende Fall (60 ≠ 100) steht als Vitest-Fall in
    // ManagementEaView.eaCompletion.test.tsx (dort ohne Marken-Änderung).
    // Bewusst keine Mutation der markenweiten Einstellung hier: sie würde
    // parallel laufende EA-Specs derselben Marke beeinflussen.
    test('startet neue Buchungen mit dem gespeicherten Standard-Betriebsanteil (#168)',
        { tag: ['@feature:ea-booking-dialogs'] }, async ({ page }) => {
            const auth = new AuthHelper(page);
            const sidebar = new SidebarHelper(page);
            await auth.login(superAdmin.email);
            await sidebar.navigateTo('EA Rechnung');

            const main = page.getByRole('main');
            await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();

            const headers = { ...await browserAuthHeadersFromPage(page), 'Accept': 'application/json' };
            const response = await page.request.get('/api/management/ea/settings', { headers });
            expect(response.ok()).toBe(true);
            const settings = await response.json() as { default_business_share: number };

            await main.getByRole('button', { name: '+ Ausgabe' }).click();
            const dialog = main.getByRole('dialog', { name: 'Neue Ausgabe' });
            await expect(dialog.getByLabel('Betriebsanteil (%)'))
                .toHaveValue(String(settings.default_business_share));
            await expect(dialog.getByText(`Privatanteil: ${100 - settings.default_business_share} %`, { exact: true }))
                .toBeVisible();
        });

    // #303: alle Buchungsdialoge mit Beleg-Abschnitt haben dieselbe Breite.
    // Der Intake-Dialog, die Bearbeiten-Dialoge und der Leistungstausch lagen
    // bereits bei max-w-3xl; „Neue Ausgabe"/„Neue Einnahme" waren maximal
    // 672 px statt 768 px breit. Die unveränderten max-w-3xl-Dialoge teilen
    // exakt dieselbe Klasse und brauchen daher keinen eigenen Messlauf.
    // Die Viewports kommen aus test.use() statt page.setViewportSize(): CI lintet
    // E2E-Specs mit `eslint --no-ignore tests/e2e` und verbietet den Laufzeit-Aufruf.
    for (const viewport of [
        { label: '1280 px', width: 1280, height: 900 },
        { label: '768 px', width: 768, height: 900 },
        { label: '390 px', width: 390, height: 844 },
    ]) {
        test.describe(`#303 Buchungsdialogbreite bei ${viewport.label}`, () => {
            test.use({ viewport: { width: viewport.width, height: viewport.height } });

            test('#303: Buchungsdialoge mit Beleg-Abschnitt sind gleich breit', { tag: ['@regression', '@feature:ea-booking-dialogs'] }, async ({ page }) => {
                test.skip(test.info().project.name !== 'Desktop Chrome',
                    'Der Viewport steht in test.use(); der Mobile-Projektlauf würde dieselbe Messung wiederholen.');
                await new AuthHelper(page).login(superAdmin.email);
                await new SidebarHelper(page).navigateTo('EA Rechnung');

                const main = page.getByRole('main');
                await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
                await expect(main.getByRole('button', { name: '+ Ausgabe' })).toBeVisible({ timeout: 20_000 });

                const dialogs = [
                    { button: '+ Ausgabe', name: 'Neue Ausgabe' },
                    { button: '+ Einnahme', name: 'Neue Einnahme' },
                    { button: '+ Leistungstausch', name: 'Neuer Leistungstausch' },
                ] as const;

                const widths: number[] = [];
                for (const { button, name } of dialogs) {
                    await main.getByRole('button', { name: button }).click();
                    const dialog = main.getByRole('dialog', { name });
                    await expect(dialog).toBeVisible();
                    const box = await dialog.boundingBox();
                    expect(box).not.toBeNull();
                    widths.push(Math.round(box!.width));
                    await dialog.getByRole('button', { name: 'Schließen' }).click();
                    await expect(dialog).toHaveCount(0);
                }
                expect(new Set(widths).size).toBe(1);
                expect(widths[0]).toBe(Math.min(768, viewport.width - 32));
            });
        });
    }
});
