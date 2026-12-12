import { test, expect, type Locator } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

/**
 * #293/#468: the close action of every EA dialog stays next to the heading
 * instead of wrapping underneath the intro at narrow widths. #468 supersedes
 * the #293 visible-label decision: the button is icon-only (✕) like
 * ModalShell, with `aria-label="Schließen"` retained — no visible text.
 * jsdom applies no CSS, so the Vitest spec can only pin the class list; this
 * spec measures the rendered boxes. Both the fixed reference (asset create)
 * and the expense dialog are measured at 1280, 768 and 390 px. D-132/#290
 * removed the launcher of the prepared-invoice dialog, so it can no longer
 * serve as the second measured dialog here.
 *
 * All checked elements live inside <main>. The tab strip is a sibling of
 * <main> and is the only page-wide locator, as in ea-invoice-wording.spec.ts.
 * The viewports are pinned per describe block; the Mobile project would only
 * repeat the same measurement with a different user agent.
 */
test.describe('EA-Dialoge: Schließen-Aktion oben rechts (#468, ersetzt #293)', () => {
    test.skip(({ isMobile }) => isMobile, 'Alle drei Breiten werden im Desktop-Projekt gemessen.');

    let helper: E2ESessionHelper;
    let superAdmin = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        superAdmin = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    /** Close button top-aligned with the heading and entirely to its right. */
    async function expectCloseBesideHeading(dialog: Locator, width: number): Promise<void> {
        const heading = dialog.getByRole('heading').first();
        const close = dialog.getByRole('button', { name: 'Schließen' });
        await expect(heading).toBeVisible();
        // #468: Icon-only — accessible name via aria-label, no visible text.
        await expect(close).toHaveAttribute('aria-label', 'Schließen');
        await expect(close).not.toContainText('Schließen');
        await expect(close.locator('svg[aria-hidden="true"]')).toBeVisible();

        const headingBox = await heading.boundingBox();
        const closeBox = await close.boundingBox();
        if (headingBox === null || closeBox === null) {
            throw new Error(`#468: keine Geometrie bei ${width} px gemessen`);
        }

        expect(
            Math.abs(closeBox.y - headingBox.y),
            `#468: Schließen-Aktion bei ${width} px nicht auf Höhe der Überschrift`,
        ).toBeLessThanOrEqual(2);
        expect(
            closeBox.x,
            `#468: Schließen-Aktion bei ${width} px unter der Überschrift umgebrochen`,
        ).toBeGreaterThanOrEqual(headingBox.x + headingBox.width);
    }

    for (const width of [1280, 768, 390]) {
        test.describe(`${width} px`, () => {
            test.use({ viewport: { width, height: 900 } });

            test('Ausgabe- und Anlagegut-Dialog halten die Schließen-Aktion oben rechts',
                { tag: ['@feature:ea-dialog-close-button', '@regression', '@mobile'] }, async ({ page }) => {
                    await new AuthHelper(page).login(superAdmin.email, superAdmin.password);
                    await new SidebarHelper(page).navigateTo('EA Rechnung');
                    const main = page.getByRole('main');

                    await page.getByRole('tab', { name: 'Buchungen', exact: true }).click();
                    // Der vorbereitete Rechnungsdialog hat seit D-132/#290
                    // keinen Einstieg mehr; die Geometrie wird daher an zwei
                    // weiterhin launchbaren EA-Dialogen gemessen.
                    await main.getByRole('button', { name: '+ Ausgabe' }).click();
                    const expense = main.getByRole('dialog', { name: 'Neue Ausgabe' });
                    await expect(expense).toBeVisible();
                    await expectCloseBesideHeading(expense, width);
                    await expense.getByRole('button', { name: 'Schließen' }).click();
                    await expect(expense).toHaveCount(0);

                    await page.getByRole('tab', { name: 'Anlagenverzeichnis', exact: true }).click();
                    const panel = main.locator('[data-testid="ea-assets-panel"][data-scope="business"]');
                    await panel.getByRole('button', { name: 'Anlagegut anlegen' }).click();
                    const asset = main.getByRole('dialog', { name: 'Anlagegut anlegen' });
                    await expect(asset).toBeVisible();
                    await expectCloseBesideHeading(asset, width);
                    await asset.getByRole('button', { name: 'Schließen' }).click();
                    await expect(asset).toHaveCount(0);
                });
        });
    }
});
