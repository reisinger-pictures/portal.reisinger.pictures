import { describe, expect, it } from 'vitest';
import { formatGermanDate, isValidIsoDate, parseGermanDate } from '../germanDateInput';

describe('German birthdate input conversion', () => {
    it('formats ISO dates as German text and leaves the empty string empty', () => {
        expect(formatGermanDate('1995-05-15')).toBe('15.05.1995');
        expect(formatGermanDate('2099-01-01')).toBe('01.01.2099');
        expect(formatGermanDate('')).toBe('');
    });

    it.each([
        ['15.05.1995', '1995-05-15'],
        ['5.5.1995', '1995-05-05'],
        ['01.01.2099', '2099-01-01'],
        ['29.02.1996', '1996-02-29'],
        [' 1.1.2000 ', '2000-01-01'],
    ])('parses %s into the ISO payload %s', (german, iso) => {
        expect(parseGermanDate(german)).toEqual({ value: iso, valid: true });
        expect(isValidIsoDate(iso)).toBe(true);
    });

    it('keeps an empty field empty and valid', () => {
        expect(parseGermanDate('')).toEqual({ value: '', valid: true });
        expect(parseGermanDate('   ')).toEqual({ value: '', valid: true });
    });

    it.each([
        '31.02.1995',
        '29.02.1995',
        '32.01.1995',
        '00.05.1995',
        '01.13.1995',
        '01.01.0000',
        '1995-05-15',
        '15/05/1995',
        '15.05.95',
        'abc',
    ])('rejects the impossible or unparseable date %s', (raw) => {
        expect(parseGermanDate(raw)).toEqual({ value: raw, valid: false });
    });

    it('rejects impossible ISO values before they can be submitted', () => {
        for (const iso of ['1995-02-30', '1995-13-01', '0000-01-01', '1995-5-15', '', '15.05.1995']) {
            expect(isValidIsoDate(iso)).toBe(false);
        }
    });
});
