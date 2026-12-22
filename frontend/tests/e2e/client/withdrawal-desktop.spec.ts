import {expect, test} from '@playwright/test';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';
import {createElectronicWithdrawal} from '../helpers/WithdrawalFixture';

/**
 * Desktop withdrawal form against the real backend.
 *
 * The existing electronic-withdrawal test stubs both withdrawal endpoints, so
 * it can never observe whether the SPA forwards the signed query string
 * unchanged (the signature covers the whole query, not just its parts) or
 * whether a desktop submission is persisted. This spec opens the mailed link
 * for real, submits it, and reopens the same link to read the server state.
 *
 * Named defect this test would catch: the desktop route drops or re-encodes
 * the signed query when forwarding it, so a valid mailed link renders "Link
 * nicht mehr gültig" or the declaration is not recorded.
 *
 * The mobile form is already covered by contracts-withdrawal.spec.ts; this is
 * the desktop counterpart and is therefore skipped in the Mobile project.
 */
test.describe('Widerrufsformular am Desktop', () => {
    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: das mobile Formular deckt contracts-withdrawal.spec.ts ab');

    let helper: E2ESessionHelper;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('reicht die signierte Query unverändert durch und erklärt den Widerruf', {
        tag: ['@regression', '@feature:contracts'],
    }, async ({page, request}) => {
        const admin = await helper.createIsolatedUser('super_admin');
        const cookie = await helper.loginAs(admin.email);
        const withdrawal = await createElectronicWithdrawal(request, helper, cookie);

        // The mailed signed link is a magic link; opening it directly is the
        // documented E2E exception for external links.
        await page.goto(withdrawal.withdrawalLink);

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Widerruf bestätigen'})).toBeVisible({timeout: 15000});
        await expect(main.getByTestId('withdrawal-contract-reference')).toHaveText(withdrawal.contractNumber);
        await expect(main.getByLabel('Name')).toHaveValue(withdrawal.signerName);
        await expect(main.getByLabel('E-Mail-Adresse')).toHaveValue(withdrawal.signerEmail);

        await main.getByRole('checkbox', {name: 'Ich widerrufe diesen Vertrag hiermit verbindlich.'}).check();
        await main.getByRole('button', {name: 'Widerruf bestätigen'}).click();

        await expect(main.getByTestId('withdrawal-confirmation')).toContainText(
            'Ihr Widerruf ist eingegangen. Sie erhalten unverzüglich eine Bestätigung per E-Mail.',
        );

        // Reopening the same signed link reads the persistence, not the
        // in-memory success state of the first submission.
        await page.goto(withdrawal.withdrawalLink);
        await expect(page.getByRole('main').getByTestId('withdrawal-contract-already-withdrawn')).toContainText(
            'Der Widerruf wirkt für den gesamten Vertrag.',
        );
    });
});
