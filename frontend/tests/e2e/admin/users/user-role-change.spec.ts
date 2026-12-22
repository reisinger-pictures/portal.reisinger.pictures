import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {ToastHelper} from '../../helpers/ToastHelper';

/**
 * Role change through the user management UI.
 *
 * The existing admin spec only opens the permissions dialog and cancels it, so
 * the write path (role selection -> PUT with the mount-time role snapshot ->
 * refreshed table) had no browser-level proof. This spec changes a real user
 * from Kunde to Power-User and re-reads the row after a reload.
 *
 * Named defect this test would catch: the dialog saves the selection only in
 * local state (the table shows the new role until the next fetch), or the
 * update is rejected with 409 because a stale `expected_role_ids` snapshot is
 * submitted after the list refreshed.
 */
test.describe('Rollenänderung im Benutzer-UI', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super-Admin ändert die Rolle eines Nutzers von Kunde zu Power-User', {
        tag: ['@regression', '@feature:admin:users'],
    }, async ({page}) => {
        const actor = await helper.createIsolatedUser('super_admin');
        const target = await helper.createIsolatedUser('client');

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const toast = new ToastHelper(page);

        await auth.login(actor.email);
        await sidebar.navigateTo('Benutzer & Rechte');

        const main = page.getByRole('main');
        const search = main.getByPlaceholder('Nutzer suchen (Name oder E-Mail)...');
        await search.fill(target.email);

        const row = main.getByRole('row').filter({hasText: target.email});
        await expect(row.getByText('Kunde', {exact: true})).toBeVisible();
        await row.getByRole('button', {name: 'Bearbeiten'}).click();

        const dialog = page.getByRole('dialog').filter({hasText: target.email});
        await expect(dialog).toBeVisible();
        await dialog.getByRole('checkbox', {name: 'Power-User', exact: true}).check();
        await dialog.getByRole('checkbox', {name: 'Kunde', exact: true}).uncheck();
        await dialog.getByRole('button', {name: 'Speichern'}).click();

        await toast.expectToast('Nutzerrechte gespeichert.');
        await expect(dialog).toBeHidden();
        await expect(row.getByText('Power-User', {exact: true})).toBeVisible({timeout: 15000});
        await expect(row.getByText('Kunde', {exact: true})).toHaveCount(0);

        // Reload re-reads the list from the management API.
        await page.reload();
        const reloadedMain = page.getByRole('main');
        await expect(reloadedMain.getByRole('heading', {name: 'Benutzer & Rechte'})).toBeVisible({timeout: 15000});
        await reloadedMain.getByPlaceholder('Nutzer suchen (Name oder E-Mail)...').fill(target.email);
        const reloadedRow = reloadedMain.getByRole('row').filter({hasText: target.email});
        await expect(reloadedRow.getByText('Power-User', {exact: true})).toBeVisible({timeout: 15000});
        await expect(reloadedRow.getByText('Kunde', {exact: true})).toHaveCount(0);
    });
});
