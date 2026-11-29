import { test, expect } from '@playwright/test';

/**
 * #163-#166: the token contrast test measures the values in `index.css`; this
 * spec measures what a real browser makes of the utilities built from them.
 * jsdom cannot resolve Tailwind at all, so the utility → computed colour chain
 * (including the `:is()` selector that overrides daisyUI's disabled button) is
 * only visible here.
 *
 * The probe elements are rendered into the running app, so the check needs the
 * stylesheet but no backend data and no account; `colorScheme: 'light'` pins
 * the rp-light theme that the findings were measured against. Each ratio is
 * asserted twice: at the AA threshold (4.5:1) and against the value measured
 * when the token was defined — a class the stylesheet does not know would
 * inherit `base-content` and pass the first check while failing the second.
 */
test.use({ colorScheme: 'light' });

test.describe('EA semantic colour tokens', () => {
    test('Text-Utilities und deaktivierter Primary halten ihren gemessenen Kontrast', { tag: ['@feature:ea-contrast'] }, async ({ page }) => {
        await page.goto('/');
        // The app sets `data-theme` from the media query; wait for the first paint
        // to have applied it so the probe reads the real theme, not the default.
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'rp-light');

        const ratios = await page.evaluate(() => {
            const srgb = (color: string): [number, number, number] => {
                const canvas = document.createElement('canvas');
                canvas.width = 1;
                canvas.height = 1;
                const context = canvas.getContext('2d');
                if (!context) throw new Error('no 2d context');
                context.fillStyle = color;
                context.fillRect(0, 0, 1, 1);
                const [r, g, b] = context.getImageData(0, 0, 1, 1).data;
                return [r ?? 0, g ?? 0, b ?? 0];
            };
            const luminance = (color: string): number => {
                const [r, g, b] = srgb(color).map((channel) => {
                    const value = channel / 255;
                    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
                }) as [number, number, number];
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const ratio = (foreground: string, background: string): number => {
                const a = luminance(foreground);
                const b = luminance(background);
                const [high, low] = a > b ? [a, b] : [b, a];
                return Number(((high + 0.05) / (low + 0.05)).toFixed(2));
            };

            // The findings were measured against base-100; the body itself has no
            // background, so the surface comes from the theme utility.
            const surfaceProbe = document.createElement('div');
            surfaceProbe.className = 'bg-base-100';
            document.body.appendChild(surfaceProbe);
            const surface = getComputedStyle(surfaceProbe).backgroundColor;
            surfaceProbe.remove();

            const measureText = (className: string): number => {
                const probe = document.createElement('span');
                probe.className = className;
                probe.textContent = 'Kontrastprobe';
                document.body.appendChild(probe);
                const color = getComputedStyle(probe).color;
                probe.remove();
                return ratio(color, surface);
            };

            const disabled = document.createElement('button');
            disabled.type = 'button';
            disabled.className = 'btn btn-primary';
            disabled.disabled = true;
            disabled.textContent = 'Kontrastprobe';
            document.body.appendChild(disabled);
            const disabledStyle = getComputedStyle(disabled);
            const disabledRatio = ratio(disabledStyle.color, disabledStyle.backgroundColor);
            const labelOnSurface = ratio(getComputedStyle(disabled).color, surface);
            disabled.remove();

            return {
                surface,
                warning: measureText('text-warning-strong'),
                success: measureText('text-success-strong'),
                error: measureText('text-error-strong'),
                disabled: disabledRatio,
                disabledLabelOnSurface: labelOnSurface,
            };
        });

        // Values measured when the tokens were defined (see contrastTokens.test.ts);
        // `toBeCloseTo(…, 0)` allows the ±0.5 that an 8-bit canvas rounding costs.
        const expected = [
            {name: 'text-warning-strong', ratio: ratios.warning, measured: 5.7},
            {name: 'text-success-strong', ratio: ratios.success, measured: 5.2},
            {name: 'text-error-strong', ratio: ratios.error, measured: 6.14},
            {name: 'disabled .btn-primary label', ratio: ratios.disabled, measured: 5.57},
        ];
        for (const {name, ratio, measured} of expected) {
            expect(ratio, `${name} on ${ratios.surface} must reach AA`).toBeGreaterThanOrEqual(4.5);
            expect(ratio, `${name} on ${ratios.surface} must match the measured value`).toBeCloseTo(measured, 0);
        }

        // #166: the disabled label is readable, but it must not become a plain
        // base-content label on the page surface — the muted fill is the signal.
        expect(ratios.disabledLabelOnSurface).not.toBeCloseTo(ratios.disabled, 0);
    });
});
