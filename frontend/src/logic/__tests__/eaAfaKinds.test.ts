import { describe, expect, it } from 'vitest';
import { afaCategoryOptions, isAfaKz } from '../eaAfaKinds';
import type { EaKind } from '../useEa';

const kind = (type: string, e1a: string | null): EaKind => ({ type, e1a, share_percent: 100 });

/**
 * #210: only expense kinds with one of the AfA codes 9130/9134/9135/9500 get a
 * default useful life, and the asset dialog's category list is built from
 * exactly those kinds plus legacy values that must stay selectable.
 */
describe('isAfaKz', () => {
    it.each([
        ['9130 - Andere Anlagegüter', true],
        ['9134 - Gebäude', true],
        ['9135 - Firmenwert', true],
        ['9500 - Sonstiges', true],
        // E1B is the other direction but carries the same code.
        ['E1B 9135 - Mieteinnahmen', true],
        ['e1b 9500', true],
        [' 9130 ', true],
        ['9100 - Waren', false],
        ['E1B 9100', false],
        ['9040 - Honorare', false],
        // The code is matched exactly, not as a prefix.
        ['91300', false],
        ['', false],
        ['keine Kennzahl', false],
    ])('maps %s to %s', (value, expected) => {
        expect(isAfaKz(value)).toBe(expected);
    });
});

describe('afaCategoryOptions', () => {
    const kinds = [
        kind('Zinsen', '9500 - Sonstiges'),
        kind('Büro', '9130 - Andere Anlagegüter'),
        kind('Waren', '9100 - Waren'),
        kind('Ämter', '9135 - Firmenwert'),
        // Same category twice: the catalogue entry exists once.
        kind('Büro', '9130 - Andere Anlagegüter'),
        // No label: never an option.
        kind('', '9134 - Gebäude'),
    ];

    it('keeps only AfA kinds, sorted German and deduplicated', () => {
        expect(afaCategoryOptions(kinds, [])).toEqual(['Ämter', 'Büro', 'Zinsen']);
    });

    it('appends legacy current values last, trimmed and without duplicates', () => {
        expect(afaCategoryOptions(kinds, ['Alt-Wert', null, '  Zinsen ', '', 'Anderer Alt']))
            .toEqual(['Ämter', 'Büro', 'Zinsen', 'Alt-Wert', 'Anderer Alt']);
    });

    it('offers the current values when no catalogue is loaded', () => {
        expect(afaCategoryOptions(undefined, ['Alt-Wert'])).toEqual(['Alt-Wert']);
        expect(afaCategoryOptions([], [])).toEqual([]);
    });
});
