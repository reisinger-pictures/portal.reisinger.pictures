import type { EaKind } from './useEa';

/**
 * Nur Ausgaben-Arten mit einer dieser AfA-Kennzahlen tragen eine
 * Vorgabe-Nutzungsdauer. Das `E1B `-Präfix gehört nicht zum Code, 9135 ist
 * als geteilte Kennzahl in beiden Richtungen wählbar.
 */
const AFA_KZ_CODES = new Set(['9130', '9134', '9135', '9500']);

/** `E1B 9135` und `9130 - Andere Anlagegüter` führen beide auf ihren reinen Code. */
const afaCodeOf = (value: string): string =>
    (value.trim().replace(/^E1B\s*/iu, '').match(/^\d+/)?.[0] ?? '');

export const isAfaKz = (value: string): boolean => AFA_KZ_CODES.has(afaCodeOf(value));

/**
 * #210: the pinned brand catalogue is the authority for the AfA category.
 * Legacy values are kept selectable so an existing asset can still be shown
 * and saved unchanged — they are not catalogue entries and are appended last.
 */
export function afaCategoryOptions(
    kinds: readonly EaKind[] | undefined,
    currentValues: readonly (string | null | undefined)[],
): string[] {
    const catalogue: string[] = [];
    const seen = new Set<string>();
    for (const kind of kinds ?? []) {
        if (!isAfaKz(kind.e1a ?? '')) continue;
        const value = kind.type.trim();
        if (value === '' || seen.has(value)) continue;
        seen.add(value);
        catalogue.push(value);
    }
    catalogue.sort((a, b) => a.localeCompare(b, 'de'));

    for (const current of currentValues) {
        const value = current?.trim() ?? '';
        if (value === '' || seen.has(value)) continue;
        seen.add(value);
        catalogue.push(value);
    }
    return catalogue;
}
