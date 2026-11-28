import { test, expect, type Page, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * EAR "Signatur" tab — batch signature for every open month.
 *
 * Backend contract (implemented in parallel):
 *   POST /api/management/ea/signatures/sign-all
 *     body    {year?, provider, status?, note?}
 *     response {created: [...], skipped: [{month, reason}], count}
 * The backend derives the eligible months, so this spec never asserts a fixed
 * month list; it asserts that the UI renders the response it received.
 *
 * Navigation is SPA-only (sidebar + tab), and every locator is scoped to the
 * <main> landmark (owner decision D-10). Desktop only: the flow is identical
 * on mobile and the batch writes brand-wide signature rows, so running both
 * projects would duplicate the same evidence.
 */
test.describe('EAR Signatur — Sammelsignatur offener Monate', () => {
    let helper: E2ESessionHelper;
    let superAdmin = {email: '', password: ''};

    test.skip(({isMobile}) => isMobile, 'Desktop-Spezifikation: der Batch-Flow wird nur einmal geprüft');

    test.beforeEach(async ({request}) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    async function openSignatureTab(page: Page): Promise<Locator> {
        const auth = new AuthHelper(page);
        const sidebar = new SidebarHelper(page);
        await auth.login(superAdmin.email, superAdmin.password);
        await sidebar.navigateTo('EA Rechnung');
        await page.getByRole('tab', {name: 'Signatur', exact: true}).click();
        const main = page.getByRole('main');
        await expect(main.getByRole('heading', {name: 'Signatur', exact: true})).toBeVisible({timeout: 20_000});
        return main;
    }

    test('erfasst offene Monate und meldet Anzahl sowie übersprungene Monate', {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
        const main = await openSignatureTab(page);

        const open = main.getByTestId('ea-signature-batch-open');
        await expect(open).toBeVisible();
        await expect(open).toContainText('Alle offenen Monate signieren');
        await expect(main.getByTestId('ea-signature-open')).toBeVisible();

        await open.click();
        const dialog = main.getByTestId('ea-signature-batch-dialog');
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText('nur vollständige Monate bis einschließlich des aktuellen Monats');
        await expect(dialog).toContainText('Bereits signierte Monate bleiben unverändert.');

        const requested = page.waitForResponse((response) =>
            response.request().method() === 'POST'
            && response.url().includes('/api/management/ea/signatures/sign-all'));

        await dialog.getByLabel('Anbieter').selectOption({label: 'Test-Signaturdienst'});
        await dialog.getByLabel('Notiz').fill('E2E Sammelsignatur');
        await dialog.getByTestId('ea-signature-batch-confirm').click();

        const response = await requested;
        expect(response.ok()).toBeTruthy();
        const body = await response.json() as {
            created: unknown[];
            skipped: {month: number; reason: string}[];
            count: number;
        };

        await expect(dialog).toHaveCount(0);
        const result = main.getByTestId('ea-signature-batch-result');
        await expect(result).toBeVisible();
        // "<count> Signatur erfasst." / "<count> Signaturen erfasst."
        await expect(result).toContainText(`${body.count} Signatur`);
        await expect(result).toContainText('Bereits signierte Monate blieben unverändert.');
        // The spec chose the test provider, so the batch result carries the
        // non-binding note independent of how many months were eligible.
        await expect(result).toContainText('Testanbieter: Diese Signaturen ersetzen keine rechtsverbindliche Signatur.');

        if (body.skipped.length > 0) {
            await expect(result).toContainText('Übersprungene Monate:');
            for (const entry of body.skipped) {
                await expect(result).toContainText(entry.reason);
            }
        }
    });

    test('Abbrechen schließt den Sammel-Dialog ohne Anfrage', {tag: ['@feature:ea-signature-batch']}, async ({page}) => {
        const main = await openSignatureTab(page);

        await main.getByTestId('ea-signature-batch-open').click();
        const dialog = main.getByTestId('ea-signature-batch-dialog');
        await expect(dialog).toBeVisible();

        await dialog.getByRole('button', {name: 'Abbrechen'}).click();
        await expect(dialog).toHaveCount(0);
        await expect(main.getByTestId('ea-signature-batch-result')).toHaveCount(0);
    });
});
