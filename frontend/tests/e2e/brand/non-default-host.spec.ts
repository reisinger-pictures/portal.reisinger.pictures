import {expect, test} from '@playwright/test';

/**
 * Host smoke test for a configured non-default host (`rp.localhost`).
 *
 * `config/brands.php` lists `rp.localhost` as a hostname of the rp brand, and
 * the dev cookie rewrite is `.localhost` precisely so subdomains work. This
 * spec proves at browser level that such a host is accepted end to end: the
 * page renders with rp brand context/assets and the host-bound brand config
 * answers with rp.
 *
 * It cannot detect a broken host-to-brand mapping: BrandRegistry falls back to
 * rp for unknown hosts, so the rendered rp brand would look identical. That
 * mapping (configured host resolves, unknown host falls back) is pinned by
 * `backend/tests/Unit/BrandRegistryTest.php`; this file stays a smoke check of
 * what the browser actually receives.
 */
const NON_DEFAULT_HOST = 'http://rp.localhost:4321';

test.describe('Nicht-Default-Host', () => {
    test('konfigurierter Marken-Host liefert Marken-Kontext und Marken-Assets', {
        tag: ['@regression', '@feature:brand'],
    }, async ({page}) => {
        const response = await page.goto(`${NON_DEFAULT_HOST}/`);
        expect(response?.status()).toBe(200);

        const html = page.locator('html');
        await expect(html).toHaveAttribute('data-brand', 'rp');
        await expect(html).toHaveAttribute('data-theme', /^(rp-light|rp-dark|reisinger-light)$/);

        await expect(page.locator('link[rel="icon"][sizes="32x32"]')).toHaveAttribute('href', /\/brands\/rp\//);
        await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', /\/brands\/rp\//);

        // The public brand config is host-bound; under the non-default host it
        // must still answer with the configured brand, not an empty fallback.
        // Fetched inside the browser: Chromium resolves *.localhost, Node does not.
        const config = await page.evaluate(async () => {
            const configResponse = await fetch('/api/settings/brand-config', {
                headers: {Accept: 'application/json'},
            });
            return {
                ok: configResponse.ok,
                status: configResponse.status,
                body: await configResponse.json() as {id?: string},
            };
        });
        expect(config.ok, `brand-config answered ${config.status}`).toBeTruthy();
        expect(config.body.id).toBe('rp');
    });
});
