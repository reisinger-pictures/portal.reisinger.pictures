import { describe, expect, it } from 'vitest';
import { compareGerman, sortGerman } from '../sortGerman';

/**
 * #235: the EA select options are sorted with German collation. The point is
 * not "some order" but that umlauts stay with their base letter (Ä with A,
 * not after Z) and ß stays inside the S group.
 */
describe('sortGerman (#235)', () => {
    it('sorts umlauts with their base letter instead of after z', () => {
        expect(sortGerman(['Zebra', 'Äpfel', 'Orange', 'Über'], (value) => value))
            .toEqual(['Äpfel', 'Orange', 'Über', 'Zebra']);
        expect(compareGerman('ä', 'z')).toBeLessThan(0);
        expect(compareGerman('Öl', 'Orange')).toBeLessThan(0);
    });

    it('keeps ß inside the s group', () => {
        expect(sortGerman(['Zebra', 'Straße', 'Tomate'], (value) => value))
            .toEqual(['Straße', 'Tomate', 'Zebra']);
        expect(compareGerman('ß', 't')).toBeLessThan(0);
    });

    it('sorts by the label but returns the original items', () => {
        const items = [{ name: 'Zebra' }, { name: 'Äpfel' }];

        expect(sortGerman(items, (item) => item.name)).toEqual([{ name: 'Äpfel' }, { name: 'Zebra' }]);
    });

    it('returns a sorted copy and never mutates the source', () => {
        const source = ['z', 'a', 'm'];

        const sorted = sortGerman(source, (value) => value);

        expect(sorted).toEqual(['a', 'm', 'z']);
        expect(sorted).not.toBe(source);
        expect(source).toEqual(['z', 'a', 'm']);
    });
});
