import {describe, expect, it} from 'vitest';
import {compactIban, isValidIban} from '../iban';

/**
 * PJ-05 regression: the previous rule was a structural regex only, so a
 * formally built IBAN with a wrong check digit (AT00 …, DE00 …) passed and
 * was stored on invoices. These are the real published test IBANs.
 */
describe('isValidIban', () => {
    it.each([
        'AT611904300234573201',
        'AT61 1904 3002 3457 3201',
        'DE89370400440532013000',
        'DE44 5001 0517 5407 3249 31',
    ])('accepts the valid IBAN %s (with and without grouping spaces)', (iban) => {
        expect(isValidIban(iban)).toBe(true);
    });

    it('accepts a lowercase IBAN', () => {
        expect(isValidIban('de89370400440532013000')).toBe(true);
    });

    it.each([
        // Wrong check digits on an otherwise well-formed AT/DE IBAN.
        'AT001904300234573201',
        'DE00370400440532013000',
        // One digit changed in the account part.
        'AT611904300234573202',
        // AT is 20 characters, DE is 22.
        'AT61190430023457320',
        'DE8937040044053201300',
        'DE893704004405320130000',
        // Unsupported country, empty field, free text.
        'CH9300762011623852957',
        '',
        'not-an-iban',
        'ATXX1904300234573201',
    ])('rejects %s', (iban) => {
        expect(isValidIban(iban)).toBe(false);
    });
});

describe('compactIban', () => {
    it('strips every kind of whitespace and upper-cases', () => {
        expect(compactIban(' at61 1904\t3002 3457 3201 ')).toBe('AT611904300234573201');
    });
});
