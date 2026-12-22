import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';
import {ToastHelper} from '../../helpers/ToastHelper';
import {createElectronicWithdrawal} from '../../helpers/WithdrawalFixture';

/**
 * /admin-withdrawals had no E2E coverage at all: the list, the detail panel,
 * the status transition and the refund form were only exercised by Vitest
 * mocks. This spec drives the real management API with a withdrawal created
 * through the public FAGG flow.
 *
 * Named defects this test would catch:
 * - the German euro input is stored or rendered in the wrong unit
 *   ("149,00" must become 14900 cents and read back as "149,00 €"),
 * - a status change or refund is shown locally but not persisted,
 * - the super-admin-only route/sidebar entry is missing or the row detail
 *   does not open.
 */
test.describe('Widerrufsverwaltung (/admin-withdrawals)', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('Super-Admin prüft einen Widerruf und erfasst die Rückerstattung in Euro', {
        tag: ['@regression', '@feature:admin:withdrawals'],
    }, async ({page, request}) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        // The admin list reads ContractWithdrawalRequest rows, which only the
        // submit endpoint creates: the fixture must record the declaration
        // before the admin opens the list.
        const withdrawal = await createElectronicWithdrawal(request, helper, cookie, {submit: true});

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        const toast = new ToastHelper(page);

        await auth.login(admin.email);
        await sidebar.navigateTo('Widerrufe');
        await expect(page).toHaveURL(/\/admin-withdrawals$/, {timeout: 15000});

        const main = page.getByRole('main');
        await expect(main.getByTestId('withdrawal-effectiveness-note')).toContainText(
            'Der Widerruf ist mit dem Eingang wirksam.',
        );

        const row = main.getByTestId('management-withdrawal-row')
            .filter({hasText: withdrawal.contractNumber});
        await expect(row).toBeVisible({timeout: 15000});
        await expect(row.getByTestId('withdrawal-status-badge')).toHaveText('Eingegangen');
        await expect(row).toContainText(withdrawal.signerEmail);

        await row.getByRole('button', {name: `Widerruf ${withdrawal.contractNumber} öffnen`}).click();

        const detail = main.getByTestId('management-withdrawal-detail');
        await expect(detail.getByRole('heading', {name: `Widerruf ${withdrawal.contractNumber}`})).toBeVisible();
        await expect(detail.getByTestId('withdrawal-statement')).toContainText(withdrawal.contractNumber);
        await expect(detail.getByTestId('withdrawal-statement')).toContainText('Hiermit widerrufe ich');

        await detail.getByRole('button', {name: 'In Prüfung setzen'}).click();
        await toast.expectToast('Widerruf in Prüfung gesetzt.');
        await expect(detail.getByTestId('withdrawal-status-badge')).toHaveText('In Prüfung');

        await detail.getByLabel('Rückerstattungsbetrag (Euro)').fill('149,00');
        await detail.getByLabel('Datum der Rückerstattung').fill('2026-12-22');
        await detail.getByLabel('Interne Notiz').fill('E2E Rückerstattung');
        await detail.getByRole('button', {name: 'Rückerstattung erfassen'}).click();
        await toast.expectToast('Rückerstattung wurde erfasst.');
        await expect(detail.getByTestId('withdrawal-refund-amount')).toHaveText(/149,00\s*€/);

        // A reload proves the server state, not the local SWR cache.
        await page.reload();
        const reloadedRow = page.getByRole('main').getByTestId('management-withdrawal-row')
            .filter({hasText: withdrawal.contractNumber});
        await expect(reloadedRow).toBeVisible({timeout: 15000});
        await expect(reloadedRow.getByTestId('withdrawal-status-badge')).toHaveText('In Prüfung');
        await expect(reloadedRow).toContainText(/149,00\s*€/);
    });
});
