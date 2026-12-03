import { test, expect } from '@playwright/test';
import { AuthHelper } from '../../helpers/AuthHelper';
import { E2ESessionHelper } from '../../helpers/E2ESessionHelper';
import { SidebarHelper } from '../../helpers/SidebarHelper';

test.describe('Grid polish (#307 / D-134)', () => {
    let helper: E2ESessionHelper;
    let user: { email: string; password: string };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        user = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        await helper.teardown();
    });

    test('Wysiwyg link popover grid matches its viewport branch', { tag: ['@feature:grid-polish'] }, async ({ page }) => {
        // Viewport geometry belongs to the Playwright projects: Desktop Chrome
        // covers the >= 40rem branch, Mobile Chrome the phone branch. Do not
        // resize the page here (eslint no-restricted-syntax).
        await new AuthHelper(page).login(user.email, user.password);
        await new SidebarHelper(page).navigateTo('Manuelles Angebot');

        const main = page.locator('main');
        const editor = main.locator('.ProseMirror').first();
        await editor.click();
        await editor.fill('Verlinkter Text');
        // A triple click selects the paragraph deterministically — the same
        // selector the WYSIWYG editor spec uses before opening the popover.
        await editor.locator('p').first().click({ clickCount: 3 });
        await main.getByRole('button', { name: 'Link einfügen' }).click();
        await main.getByRole('textbox', { name: 'Link-Adresse' }).fill('https://example.com');
        await main.getByRole('button', { name: 'Anwenden' }).click();
        await expect(editor.locator('a[href="https://example.com"]')).toContainText('Verlinkter Text');

        // Clicking into the link makes it active and reveals the third action
        // ("Entfernen"). That is the three-button case that used to leave one
        // button alone in a two-column row.
        await editor.locator('a[href="https://example.com"]').click();
        await expect(main.getByRole('button', { name: 'Link einfügen' })).toBeEnabled();
        await main.getByRole('button', { name: 'Link einfügen' }).click();

        const row = main.getByRole('button', { name: 'Anwenden' }).locator('..');
        await expect(main.getByRole('button', { name: 'Entfernen', exact: true })).toBeVisible();
        await expect(row.locator('button')).toHaveCount(3);

        // Assert computed geometry, not the class: three equal tracks in one
        // row from 40rem on, one full-width track per button on a phone. Plain
        // `form-actions` produced two tracks here and pushed "Anwenden" onto a
        // second row.
        const geometry = await row.evaluate((element) => {
            const tracks = getComputedStyle(element).gridTemplateColumns
                .split(' ')
                .filter(Boolean)
                .map((track) => Math.round(parseFloat(track)));
            const boxes = Array.from(element.querySelectorAll('button')).map((button) => button.getBoundingClientRect());
            return {
                tracks,
                tops: boxes.map((box) => Math.round(box.top)),
                widths: boxes.map((box) => Math.round(box.width)),
            };
        });

        expect(geometry.tracks[0]).toBeGreaterThan(0);
        expect(new Set(geometry.tracks).size).toBe(1);
        expect(new Set(geometry.widths).size).toBe(1);
        expect(geometry.widths[0]).toBe(geometry.tracks[0]);
        if ((page.viewportSize()?.width ?? 0) >= 640) {
            expect(geometry.tracks).toHaveLength(3);
            expect(new Set(geometry.tops).size).toBe(1);
        } else {
            expect(geometry.tracks).toHaveLength(1);
            expect(new Set(geometry.tops).size).toBe(3);
        }
    });
});
