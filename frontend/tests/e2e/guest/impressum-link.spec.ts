import { test, expect } from '@playwright/test';
import { SidebarHelper } from '../helpers/SidebarHelper';

// RT-01/RT-03: the portal renders no placeholder Impressum. The sidebar
// links the Impressum entry straight to the brand's configured external URL
// and Datenschutz to the internal /privacy page; /impressum itself redirects
// to that external URL (pinned in the Impressum Vitest).
test.describe('Impressum & Datenschutz Links (G8)', () => {
    test('sidebar shows the external Impressum link and the internal Datenschutz link', { tag: ['@feature:guest'] }, async ({ page }) => {
        await page.goto('/');

        const sidebar = page.locator('aside');
        const impressumLink = sidebar.getByRole('link', { name: 'Impressum', exact: true });
        await expect(impressumLink).toBeVisible({ timeout: 10000 });
        await expect(impressumLink).toHaveAttribute('href', 'https://reisinger.pictures/impressum/');

        const datenschutzLink = sidebar.getByRole('link', { name: 'Datenschutz', exact: true });
        await expect(datenschutzLink).toBeVisible();
        await expect(datenschutzLink).toHaveAttribute('href', '/privacy');
    });

    test('Datenschutz sidebar link opens the privacy page without placeholder legal data', { tag: ['@feature:guest'] }, async ({ page }) => {
        await page.goto('/');

        // On mobile the sidebar is a closed drawer (-translate-x-full); the
        // helper opens it viewport-aware before clicking.
        await new SidebarHelper(page).navigateTo('Datenschutz');

        await expect(page).toHaveURL(/\/privacy$/);
        await expect(page.getByRole('main').getByRole('heading', { name: 'Datenschutzerklärung' })).toBeVisible({ timeout: 10000 });
        await expect(page.locator('main')).toBeVisible();
        await expect(page.locator('main')).not.toContainText('[Name des Fotografen');
        await expect(page.locator('main')).not.toContainText('[E-Mail-Adresse]');
    });
});
