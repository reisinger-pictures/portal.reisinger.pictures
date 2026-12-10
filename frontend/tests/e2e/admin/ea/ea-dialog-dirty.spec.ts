import { test, expect, type Locator, type Page } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #239 Befund 4 (#221): Escape darf getippte Eingaben nicht still verwerfen.
 *
 * Die EA-Dialoge tragen ihren eigenen Fokus-Trap statt `ModalShell`; der
 * Dirty-Check kommt deshalb aus `useGuardedClose` (derselbe Schutz wie
 * `ModalShell`) und fragt den globalen Bestätigungsdialog
 * „Ungespeicherte Änderungen“. Geprüft werden die Anlage-Dialoge (Ausgabe,
 * Anlagegut) und der Leistungstausch-Dialog (#393-LOW5): Eingabe tippen, Escape, „Abbrechen" erhält den Wert, „Verwerfen"
 * schließt. Der Reise-Tab ist kein Dialog (inline-Formular ohne
 * Verwerfen-Pfad); sein Löschdialog ist in `ea-travel.spec.ts` abgedeckt.
 *
 * Der Bestätigungsdialog gehört `UIProvider` und liegt außerhalb von <main>;
 * er wird wie in `ea-asset-groups.spec.ts` über seinen Namen adressiert.
 * Alle Panel-Locators bleiben auf <main> gescoped (D-10).
 */
test.describe('EAR Dialoge — Dirty-Check beim Verwerfen (#221)', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openEa(page: Page): Promise<Locator> {
        await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
        await new SidebarHelper(page).navigateTo('EA Rechnung');
        return page.getByRole('main');
    }

    /** Confirms the discard once and checks that the dialog is gone. */
    async function discard(confirm: Locator): Promise<void> {
        await confirm.getByRole('button', {name: 'Verwerfen'}).click();
        await expect(confirm).toHaveCount(0);
    }

    test('Ausgabe-Dialog behält Eingaben nach Abbrechen und verwirft erst nach Bestätigung',
        {tag: ['@regression', '@feature:ea-dialogs']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await main.getByRole('button', {name: '+ Ausgabe'}).click();
            const dialog = main.getByRole('dialog', {name: 'Neue Ausgabe'});
            await expect(dialog).toBeVisible();

            await dialog.getByLabel('Beschreibung').fill('Angefangene Ausgabe');
            await page.keyboard.press('Escape');

            const confirm = page.getByRole('dialog', {name: 'Ungespeicherte Änderungen'});
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(confirm).toHaveCount(0);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByLabel('Beschreibung')).toHaveValue('Angefangene Ausgabe');

            await page.keyboard.press('Escape');
            await expect(confirm).toBeVisible();
            await discard(confirm);
            await expect(dialog).toHaveCount(0);

            // Nothing was written: no row carries the typed description.
            await expect(main.getByText('Angefangene Ausgabe')).toHaveCount(0);
        });

    test('Anlagegut-Dialog behält Eingaben nach Abbrechen und verwirft erst nach Bestätigung',
        {tag: ['@regression', '@feature:ea-dialogs']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Anlagenverzeichnis', exact: true}).click();
            await main.locator('[data-testid="ea-assets-panel"][data-scope="business"]')
                .getByRole('button', {name: 'Anlagegut anlegen'}).click();
            const dialog = main.getByRole('dialog', {name: 'Anlagegut anlegen'});
            await expect(dialog).toBeVisible();

            const name = `Angefangenes Gut ${Date.now()}`;
            await dialog.getByLabel('Bezeichnung').fill(name);
            // The ✕-button is the second path into the same guard.
            await dialog.getByRole('button', {name: 'Schließen'}).click();

            const confirm = page.getByRole('dialog', {name: 'Ungespeicherte Änderungen'});
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(confirm).toHaveCount(0);
            await expect(dialog.getByLabel('Bezeichnung')).toHaveValue(name);

            await page.keyboard.press('Escape');
            await expect(confirm).toBeVisible();
            await discard(confirm);
            await expect(dialog).toHaveCount(0);
            await expect(main.getByText(name)).toHaveCount(0);
        });

    // #393-LOW5/#402: der Leistungstausch-Dialog fragt vor Escape — Getipptes
    // bleibt nach „Abbrechen" stehen und geht erst nach „Verwerfen" verloren.
    test('Leistungstausch-Dialog behält Eingaben nach Abbrechen und verwirft erst nach Bestätigung',
        {tag: ['@regression', '@feature:ea-dialogs']}, async ({page}) => {
            const main = await openEa(page);
            await page.getByRole('tab', {name: 'Buchungen', exact: true}).click();
            await main.getByRole('button', {name: '+ Leistungstausch'}).click();
            const dialog = main.getByRole('dialog', {name: 'Neuer Leistungstausch'});
            await expect(dialog).toBeVisible();

            await dialog.getByLabel('Beschreibung').fill('Angefangener Tausch');
            await page.keyboard.press('Escape');

            const confirm = page.getByRole('dialog', {name: 'Ungespeicherte Änderungen'});
            await expect(confirm).toBeVisible();
            await confirm.getByRole('button', {name: 'Abbrechen'}).click();
            await expect(confirm).toHaveCount(0);
            await expect(dialog).toBeVisible();
            await expect(dialog.getByLabel('Beschreibung')).toHaveValue('Angefangener Tausch');

            await page.keyboard.press('Escape');
            await expect(confirm).toBeVisible();
            await discard(confirm);
            await expect(dialog).toHaveCount(0);

            await expect(main.getByText('Angefangener Tausch')).toHaveCount(0);
        });
});
