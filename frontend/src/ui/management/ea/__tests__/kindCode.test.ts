import { describe, expect, it } from 'vitest';
import { kzFromE1a } from '../kindCode';

/** D-107/EUE-034: die Kennzahl kommt aus der Katalogzeile, nicht aus dem UI-Text. */
describe('kzFromE1a', () => {
    it('reads leading KZ digits from a catalog label', () => {
        expect(kzFromE1a('9190 - Provisionen und Lizenzen')).toBe('9190');
        expect(kzFromE1a('  9100 - Waren  ')).toBe('9100');
        expect(kzFromE1a('E1A 9460 - Mieteinnahmen')).toBe('9460');
    });

    it('keeps E1B rental income distinct from the E1A 9040 fallback', () => {
        // 9460 mit E1B-Präfix bleibt Mieteinnahmen; ohne Präfix wäre es 9460/E1A.
        expect(kzFromE1a('E1B 9460 - Mieteinnahmen')).toBe('E1B 9460');
        expect(kzFromE1a(' e1b   9460 – Mieteinnahmen ')).toBe('E1B 9460');
        expect(kzFromE1a('9460 - Mieteinnahmen')).toBe('9460');
        expect(kzFromE1a('9040 - Mieteinnahmen')).toBe('9040');
    });

    it('has no code without leading digits', () => {
        expect(kzFromE1a('Mieteinnahmen')).toBeNull();
        expect(kzFromE1a('')).toBeNull();
        expect(kzFromE1a(null)).toBeNull();
        expect(kzFromE1a(undefined)).toBeNull();
    });
});
