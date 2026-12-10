import {expect, test} from '@playwright/test';
import {AuthHelper} from '../../helpers/AuthHelper';
import {E2ESessionHelper} from '../../helpers/E2ESessionHelper';
import {SidebarHelper} from '../../helpers/SidebarHelper';

test.describe('Text snippet modal', () => {
    let helper: E2ESessionHelper;
    let testUser = { email: '', password: '' };

    test.beforeEach(async ({ request }) => {
        helper = new E2ESessionHelper(request);
        // The "Textbausteine" navigation entry is super-admin gated (Sidebar).
        testUser = await helper.createIsolatedUser('super_admin');
    });

    test.afterEach(async () => {
        if (helper) await helper.teardown();
    });

    test('opens the new-snippet dialog from the Textbausteine view', { tag: ['@feature:admin:documents'] }, async ({ page }) => {
        await new AuthHelper(page).login(testUser.email, testUser.password);
        await new SidebarHelper(page).navigateTo('Textbausteine');

        const createButton = page.getByRole('main').getByRole('button', { name: 'Neuer Baustein' });
        await expect(createButton).toBeVisible({ timeout: 15000 });
        await createButton.click();

        const dialog = page.getByRole('dialog', { name: 'Neuen Textbaustein anlegen' });
        await expect(dialog).toBeVisible({ timeout: 5000 });
        // PR-09: the inputs are associated with their labels now, so the
        // dialog is asserted through `getByLabel` instead of plain text.
        await expect(dialog.getByLabel('Titel (Intern)')).toBeVisible();
        await expect(dialog.getByLabel('Kürzel (Shortcut)')).toBeVisible();
        await expect(dialog.getByText('Inhalt (HTML)')).toBeVisible();
        // The first toolbar control of the embedded editor proves the WYSIWYG
        // body actually mounted inside the dialog.
        await expect(dialog.getByRole('button', { name: 'Fett' })).toBeVisible();
        await expect(dialog.getByRole('button', { name: 'Speichern' })).toBeVisible();
    });

    // PR-12 regression: the previous spec only opened the dialog, so a broken
    // create, save or delete path stayed green. This is the write round trip.
    test('creates, lists and deletes a text snippet', { tag: ['@feature:admin:documents'] }, async ({ page }) => {
        await new AuthHelper(page).login(testUser.email, testUser.password);
        await new SidebarHelper(page).navigateTo('Textbausteine');

        const main = page.getByRole('main');
        const suffix = Math.random().toString(36).substring(2, 8);
        const title = `E2E Baustein ${suffix}`;
        const shortcut = `e2e-${suffix}`;

        await main.getByRole('button', { name: 'Neuer Baustein' }).click();
        const dialog = page.getByRole('dialog', { name: 'Neuen Textbaustein anlegen' });
        await expect(dialog).toBeVisible({ timeout: 5000 });

        await dialog.getByLabel('Titel (Intern)').fill(title);
        await dialog.getByLabel('Kürzel (Shortcut)').fill(shortcut);
        await dialog.locator('.ProseMirror').fill(`Inhalt zu ${title}`);

        const createResponsePromise = page.waitForResponse(response => {
            const url = new URL(response.url());
            return url.pathname === '/api/management/text-snippets'
                && response.request().method() === 'POST'
                && response.ok();
        }, { timeout: 15000 });
        await dialog.getByRole('button', { name: 'Speichern' }).click();
        const createBody = await (await createResponsePromise).text();
        const created = JSON.parse(createBody) as { id?: string | number; snippet?: { id?: string | number } };
        const createdId = created.snippet?.id ?? created.id;
        if (createdId !== undefined && createdId !== null) helper.trackSnippet(String(createdId));

        await expect(page.locator('.toast')).toContainText('Baustein angelegt');
        await expect(dialog).toBeHidden();
        // The saved snippet is in the list, i.e. the view revalidated.
        await expect(main.getByRole('heading', { name: title })).toBeVisible({ timeout: 10000 });
        await expect(main.getByText(`/${shortcut}`)).toBeVisible();

        await main.getByRole('button', { name: `Löschen: ${title}` }).click();
        const confirmModal = page.locator('.modal-global');
        await expect(confirmModal).toBeVisible();
        await confirmModal.getByRole('button', { name: 'Bestätigen' }).click();

        await expect(page.locator('.toast')).toContainText('Baustein gelöscht');
        await expect(main.getByRole('heading', { name: title })).toBeHidden({ timeout: 10000 });
    });

    // PR-12: the shortcut regex used to be untested in E2E; the field shows a
    // German error instead of sending an invalid value.
    test('rejects an invalid shortcut before saving', { tag: ['@feature:admin:documents'] }, async ({ page }) => {
        await new AuthHelper(page).login(testUser.email, testUser.password);
        await new SidebarHelper(page).navigateTo('Textbausteine');

        await page.getByRole('main').getByRole('button', { name: 'Neuer Baustein' }).click();
        const dialog = page.getByRole('dialog', { name: 'Neuen Textbaustein anlegen' });
        await expect(dialog).toBeVisible({ timeout: 5000 });

        await dialog.getByLabel('Titel (Intern)').fill('Ungültiges Kürzel');
        await dialog.getByLabel('Kürzel (Shortcut)').fill('Kein Kürzel!');
        await dialog.locator('.ProseMirror').fill('Inhalt');

        let posted = false;
        page.on('request', request => {
            if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/management/text-snippets') {
                posted = true;
            }
        });
        await dialog.getByRole('button', { name: 'Speichern' }).click();

        await expect(dialog.getByText('Nur Kleinbuchstaben, Zahlen, - und _')).toBeVisible();
        await expect(dialog).toBeVisible();
        expect(posted).toBe(false);
    });
});
