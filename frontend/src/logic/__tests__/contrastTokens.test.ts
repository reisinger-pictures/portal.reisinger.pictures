/**
 * Measured contrast guards for the semantic colour tokens (#163-#166).
 *
 * The UX findings were about *measured* ratios — warning text 1.77:1, success
 * text 1.99:1, error text 2.82:1 on the light theme — so the fix is guarded the
 * same way: the token values in `index.css` are parsed, converted to sRGB and
 * run through the WCAG 2.x contrast formula. A colour change that drops a pair
 * below its threshold fails here, in both themes, without a browser.
 *
 * The second half scans the EA panels for the raw utilities: `text-warning`,
 * `text-success` and `text-error` are fills and may only appear as such (badge /
 * alert / button), never as a body-text colour.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// jsdom rewrites `import.meta.url` to an http URL, so the project root is the
// command's working directory (pnpm runs the vitest scripts from `frontend/`).
const projectPath = (relative: string): string => resolve(process.cwd(), relative);

const CSS_PATH = projectPath('src/index.css');
const EA_DIR = projectPath('src/ui/management/ea');
const EA_SHELL = projectPath('src/ui/management/ManagementEaView.tsx');

const css = readFileSync(CSS_PATH, 'utf8');

type Rgb = [number, number, number];

/** oklch → linear sRGB, per the CSS Color 4 conversion. */
function oklchToLinearSrgb(lightness: number, chroma: number, hue: number): Rgb {
    const radians = (hue * Math.PI) / 180;
    const a = chroma * Math.cos(radians);
    const b = chroma * Math.sin(radians);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [
        4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
        -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
        -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
}

function parseColor(value: string): Rgb {
    const token = value.trim();
    const oklch = token.match(/^oklch\(\s*([\d.]+)(%?)\s+([\d.]+)\s+([\d.]+)\s*\)$/i);
    if (oklch) {
        const lightness = Number(oklch[1]) / (oklch[2] === '%' ? 100 : 1);
        return oklchToLinearSrgb(lightness, Number(oklch[3]), Number(oklch[4]));
    }
    const hex = token.match(/^#([0-9a-f]{6})$/i);
    if (hex) {
        return [0, 2, 4].map((offset) => {
            const channel = parseInt(hex[1]!.slice(offset, offset + 2), 16) / 255;
            return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        }) as Rgb;
    }
    throw new Error(`contrastTokens: unsupported colour value "${value}"`);
}

function relativeLuminance(color: Rgb): number {
    return 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
}

function contrastRatio(foreground: string, background: string): number {
    const a = relativeLuminance(parseColor(foreground));
    const b = relativeLuminance(parseColor(background));
    const [high, low] = a > b ? [a, b] : [b, a];
    return (high + 0.05) / (low + 0.05);
}

/** The custom properties of one `@plugin "daisyui/theme"` block. */
function themeTokens(theme: 'rp-light' | 'rp-dark'): Record<string, string> {
    const block = css.match(
        new RegExp(`@plugin "daisyui/theme" \\{\\s*name: "${theme}";([\\s\\S]*?)\\n\\}`),
    );
    if (!block) throw new Error(`contrastTokens: theme block "${theme}" not found in index.css`);

    const tokens: Record<string, string> = {};
    for (const match of block[1]!.matchAll(/(--[\w-]+):\s*([^;]+);/g)) {
        tokens[match[1]!] = match[2]!.trim();
    }
    return tokens;
}

/** Every .tsx file of the EA panels plus the EA shell that hosts them. */
function eaSources(): { path: string, source: string }[] {
    const walk = (directory: string): string[] => readdirSync(directory).flatMap((entry) => {
        const path = join(directory, entry);
        if (statSync(path).isDirectory()) return walk(path);
        return path.endsWith('.tsx') ? [path] : [];
    });
    return [...walk(EA_DIR), EA_SHELL]
        .filter((path) => !path.includes('__tests__'))
        .map((path) => ({path: path.slice(path.indexOf('/src/') + 1), source: readFileSync(path, 'utf8')}));
}

/** A bare `text-warning`; `text-warning-strong` and friends do not match. */
const BARE_UTILITY = /(?<![\w-])text-(warning|success|error)(?![\w-])/;

function bareUtilityOffenders(utility: string): string[] {
    const pattern = new RegExp(BARE_UTILITY.source.replace('(warning|success|error)', utility));
    return eaSources().flatMap(({path, source}) => source
        .split('\n')
        .flatMap((line, index) => (pattern.test(line) ? [`${path}:${index + 1}: ${line.trim()}`] : [])));
}

describe('semantic colour tokens (#163-#166)', () => {
    // WCAG 2.1 AA: 4.5:1 for body text, 3:1 for large text and UI boundaries.
    // Every pair below is asserted at the body-text threshold.
    const themes = [
        {name: 'rp-light', body: '--color-base-100', raised: '--color-base-200'},
        {name: 'rp-dark', body: '--color-base-100', raised: '--color-base-200'},
    ] as const;

    for (const theme of themes) {
        describe(theme.name, () => {
            const tokens = themeTokens(theme.name);
            const value = (name: string): string => {
                const token = tokens[name];
                if (!token) throw new Error(`contrastTokens: ${theme.name} has no ${name}`);
                return token;
            };

            it('keeps warning text readable on base-100 and base-200 (#163)', () => {
                for (const surface of [theme.body, theme.raised]) {
                    const ratio = contrastRatio(value('--ea-warning-strong'), value(surface));
                    expect(ratio, `--ea-warning-strong on ${surface} (${theme.name})`).toBeGreaterThanOrEqual(4.5);
                }
            });

            it('keeps success text readable on base-100 and base-200 (#164)', () => {
                for (const surface of [theme.body, theme.raised]) {
                    const ratio = contrastRatio(value('--ea-success-strong'), value(surface));
                    expect(ratio, `--ea-success-strong on ${surface} (${theme.name})`).toBeGreaterThanOrEqual(4.5);
                }
            });

            it('keeps error text readable on base-100 and base-200 (#165)', () => {
                for (const surface of [theme.body, theme.raised]) {
                    const ratio = contrastRatio(value('--ea-error-strong'), value(surface));
                    expect(ratio, `--ea-error-strong on ${surface} (${theme.name})`).toBeGreaterThanOrEqual(4.5);
                }
            });

            // The filled pills the panels use instead of `badge-*-outline`:
            // the label is the *-content colour on the *-colour fill.
            it.each([
                ['success', '--color-success', '--color-success-content'],
                ['warning', '--color-warning', '--color-warning-content'],
                ['error', '--color-error', '--color-error-content'],
            ])('keeps the filled %s badge readable', (_name, fill, label) => {
                expect(contrastRatio(value(label), value(fill))).toBeGreaterThanOrEqual(4.5);
            });

            // #166: daisyUI's disabled style is one grey for every variant
            // (1.52:1 between label and fill); the primary keeps a muted variant
            // tint instead, and its label has to stay readable.
            it('keeps the disabled primary readable (#166)', () => {
                const ratio = contrastRatio(value('--ea-disabled-primary-text'), value('--ea-disabled-primary-bg'));
                expect(ratio, `--ea-disabled-primary-text on --ea-disabled-primary-bg (${theme.name})`)
                    .toBeGreaterThanOrEqual(4.5);
            });
        });
    }

    // The fill token may not be used as a text colour: on the light theme it is
    // 1.77:1 - 2.82:1 on white, unreadable at any font size the panels use.
    it('keeps warning out of body text in the EA panels (#163)', () => {
        expect(bareUtilityOffenders('warning')).toEqual([]);
    });

    it('keeps success out of body text in the EA panels (#164)', () => {
        expect(bareUtilityOffenders('success')).toEqual([]);
    });

    it('keeps error out of body text in the EA panels (#165)', () => {
        expect(bareUtilityOffenders('error')).toEqual([]);
    });

    it('reports the measured ratios', () => {
        const lines = ['measured contrast (WCAG 2.x)'];
        for (const theme of themes) {
            const tokens = themeTokens(theme.name);
            for (const name of ['warning', 'success', 'error'] as const) {
                lines.push(`${theme.name} text ${name}: ${contrastRatio(tokens[`--ea-${name}-strong`]!, tokens['--color-base-100']!).toFixed(2)}:1 on base-100`);
                lines.push(`${theme.name} filled ${name} pill: ${contrastRatio(tokens[`--color-${name}-content`]!, tokens[`--color-${name}`]!).toFixed(2)}:1`);
            }
            lines.push(`${theme.name} disabled primary: ${contrastRatio(tokens['--ea-disabled-primary-text']!, tokens['--ea-disabled-primary-bg']!).toFixed(2)}:1`);
        }
        console.info(lines.join('\n'));
    });
});
