import { expect, type Page } from '@playwright/test';
import { AuthHelper } from './AuthHelper';
import { SidebarHelper } from './SidebarHelper';

export interface ModelInviteOptions {
    /**
     * Extra oracle between reading the link and logging out (e.g. the invite
     * dialog's own list entry). Runs while the admin session is still open.
     */
    inspectInvite?: (link: string) => Promise<void>;
}

/**
 * Create a model invite with only a label (the copyable magic link), then open
 * that link as the guest.
 *
 * Three model-registration specs share this prologue: the admin creates the
 * invite in the Models view, the link is read from the dialog and the guest
 * lands on the registration form. The registration itself (person data,
 * photos, submit, cleanup) stays in each spec.
 */
export async function openModelRegistrationInvite(
    page: Page,
    admin: { email: string },
    label: string,
    options: ModelInviteOptions = {},
): Promise<string> {
    const auth = new AuthHelper(page);
    const sidebar = new SidebarHelper(page);

    await auth.login(admin.email);
    await sidebar.navigateTo('Models');
    await expect(page.locator('main').getByRole('heading', { name: 'Models', exact: true })).toBeVisible({ timeout: 15000 });
    await page.getByTestId('model-invite-open').click();
    await page.getByLabel('Name / Notiz').fill(label);
    await page.getByTestId('model-invite-dialog').getByRole('button', { name: 'Einladung erstellen' }).click();
    await expect(page.locator('.toast')).toContainText('Einladung wurde angelegt');

    const link = await page.getByTestId('model-invite-link').inputValue();
    expect(link).toContain('/model-registrierung/');

    await options.inspectInvite?.(link);

    await auth.logout();

    await page.goto(link);
    await expect(page.locator('main').getByRole('heading', { name: 'Model-Registrierung' })).toBeVisible({ timeout: 15000 });
    return link;
}
