const unsupportedColor = (color: string): never => {
    throw new Error(`Unsupported computed color: ${color}`);
};

const srgbToLinear = (channel: number): number =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;

const parseRgb = (color: string): [number, number, number] | null => {
    const match = color.match(/^rgba?\(([^)]+)\)$/i);
    if (!match?.[1]) return null;

    const values = match[1].split(/[,\s/]+/).filter(Boolean).slice(0, 3);
    if (values.length !== 3) return null;

    const channels = values.map((value) => {
        const percent = value.endsWith('%');
        const numeric = Number(percent ? value.slice(0, -1) : value);
        return percent ? numeric * 2.55 : numeric;
    });
    if (channels.some((channel) => !Number.isFinite(channel))) return null;

    return channels.map((channel) => srgbToLinear(Math.min(255, Math.max(0, channel)) / 255)) as
        [number, number, number];
};

const parseOklch = (color: string): [number, number, number] | null => {
    const match = color.match(
        /^oklch\(\s*([+-]?(?:\d+(?:\.\d*)?|\.\d+)%?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+)%?)\s+([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:deg)?(?:\s*\/\s*[^)]+)?\s*\)$/i,
    );
    if (!match?.[1] || !match[2] || !match[3]) return null;

    const lightnessText = match[1];
    const chromaText = match[2];
    const lightnessValue = Number(lightnessText.endsWith('%') ? lightnessText.slice(0, -1) : lightnessText);
    const chromaValue = Number(chromaText.endsWith('%') ? chromaText.slice(0, -1) : chromaText);
    const hueDegrees = Number(match[3]);
    if (![lightnessValue, chromaValue, hueDegrees].every(Number.isFinite)) return null;

    const lightness = Math.min(1, Math.max(0, lightnessText.endsWith('%') ? lightnessValue / 100 : lightnessValue));
    const chroma = chromaText.endsWith('%') ? chromaValue * 0.004 : chromaValue;
    const hue = hueDegrees * Math.PI / 180;
    const a = chroma * Math.cos(hue);
    const b = chroma * Math.sin(hue);

    const lRoot = lightness + 0.3963377774 * a + 0.2158037573 * b;
    const mRoot = lightness - 0.1055613458 * a - 0.0638541728 * b;
    const sRoot = lightness - 0.0894841775 * a - 1.291485548 * b;
    const l = lRoot ** 3;
    const m = mRoot ** 3;
    const s = sRoot ** 3;

    const red = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const green = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const blue = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    return [red, green, blue].map((channel) => Math.min(1, Math.max(0, channel))) as
        [number, number, number];
};

const relativeLuminance = (color: string): number => {
    const channels = parseRgb(color) ?? parseOklch(color) ?? unsupportedColor(color);
    const [red, green, blue] = channels;
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

export function contrastRatio(foreground: string, background: string): number {
    const foregroundLuminance = relativeLuminance(foreground);
    const backgroundLuminance = relativeLuminance(background);
    const [high, low] = foregroundLuminance > backgroundLuminance
        ? [foregroundLuminance, backgroundLuminance]
        : [backgroundLuminance, foregroundLuminance];
    return Number(((high + 0.05) / (low + 0.05)).toFixed(2));
}
