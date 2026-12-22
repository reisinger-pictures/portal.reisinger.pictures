import {expect, test} from '@playwright/test';
import {AuthHelper} from '../helpers/AuthHelper';
import {E2ESessionHelper} from '../helpers/E2ESessionHelper';
import {SidebarHelper} from '../helpers/SidebarHelper';

/**
 * The customer order history (/orders) for a user without purchases.
 *
 * The populated branches (invoice pending, ZIP download, admin order view)
 * are already asserted by `ecommerce.spec.ts` and `cart-mobile.spec.ts`; what
 * was missing is the empty branch, which is the default state of every new
 * customer account and the one most users see first.
 *
 * Named defect this test would catch: an empty `GET /api/orders` answer is
 * rendered as the load error ("Fehler beim Laden der Einkäufe.") or as a blank
 * page, instead of the information that no licences have been bought yet.
 */
test.describe('Kundenbestellansicht (/orders)', () => {
    let helper: E2ESessionHelper;

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('zeigt für einen Kunden ohne Käufe den Leerhinweis statt eines Ladefehlers', {
        tag: ['@regression', '@feature:client:orders'],
    }, async ({page}) => {
        const client = await helper.createIsolatedUser('power_user');

        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);

        await auth.login(client.email);
        await sidebar.navigateTo('Einkäufe & Anfragen');
        await expect(page).toHaveURL(/\/orders$/, {timeout: 15000});

        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Meine Einkäufe & Lizenzen'})).toBeVisible();
        await expect(main.getByText('Du hast bisher keine kostenpflichtigen Lizenzen erworben.')).toBeVisible();
        await expect(main.getByText('Fehler beim Laden der Einkäufe.')).toHaveCount(0);
    });
});
