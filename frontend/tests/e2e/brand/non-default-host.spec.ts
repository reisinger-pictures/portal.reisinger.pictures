import {expect, test} from '@playwright/test';

/**
 * Access through a configured non-default host (`rp.localhost`).
 *
 * `config/brands.php` lists `rp.localhost` as a hostname of the rp brand, and
 * the dev cookie rewrite is `.localhost` precisely so subdomains work. The
 * existing brand specs only open `localhost:4321`, so the host-to-brand
 * resolution had no browser-level proof on any other host.
 *
 * Named defect this test would catch: `getBrandFromHostname` (or the Vite host
 * handling) only accepts the default host, so `rp.localhost` renders without
 * brand context (`data-brand` missing/wrong) and with broken brand assets.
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
