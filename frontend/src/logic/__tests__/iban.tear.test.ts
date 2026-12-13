import { assume, gen, property } from '@anomaly/tear/pbt';
import { propTest } from '@anomaly/tear/pbt/vitest';
import { describe, expect } from 'vitest';
import { compactIban, IBAN_MAX_LENGTH, isValidIban } from '../iban';

const digitGen = gen.int({ min: 0, max: 9 });

// Valid IBANs are built, not filtered: draw the BBAN digits, append the
// country code as digits plus the "00" placeholder, and derive the check
// digits with BigInt mod-97 (ISO 13616). AT: 5-digit bank + 11-digit
// account = 16 BBAN digits, country A=10, T=29. DE: 8-digit bank +
// 10-digit account = 18 BBAN digits, country D=13, E=14.
const atIbanGen = gen.array(digitGen, { minLength: 16, maxLength: 16 }).map((digits) => {
    const bban = digits.join('');
    const numeric = BigInt(`${bban}102900`);
    const checkDigits = String(98n - (numeric % 97n)).padStart(2, '0');
    return `AT${checkDigits}${bban}`;
});

const deIbanGen = gen.array(digitGen, { minLength: 18, maxLength: 18 }).map((digits) => {
    const bban = digits.join('');
    const numeric = BigInt(`${bban}131400`);
    const checkDigits = String(98n - (numeric % 97n)).padStart(2, '0');
    return `DE${checkDigits}${bban}`;
});

const validIbanGen = gen.oneOf(atIbanGen, deIbanGen);

// Tear's named charsets have no A-Z-only preset, so build the two country
// letters by mapping 0..25 through gen.stringOf (length 2, uppercase only).
const countryCodeGen = gen.stringOf(
    gen.int({ min: 0, max: 25 }).map(offset => String.fromCharCode(65 + offset)),
    { minLength: 2, maxLength: 2 },
);

// Total IBAN lengths other than the AT (20) and DE (22) lengths.
const wrongLengthGen = gen.oneOf(
    gen.int({ min: 4, max: 19 }),
    gen.constantFrom(21),
    gen.int({ min: 23, max: IBAN_MAX_LENGTH }),
);

function groupEveryFour(iban: string): string {
    const groups: string[] = [];
    for (let index = 0; index < iban.length; index += 4) {
        groups.push(iban.slice(index, index + 4));
    }
    return groups.join(' ');
}

// Index 0..1 are the country letters; every position from 2 on is a digit
// (check digits + BBAN), so mapping the raw index into that tail region
// always mutates a digit and never the structure.
function mutateOneDigit(iban: string, rawIndex: number, delta: number): string {
    const position = 2 + (rawIndex % (iban.length - 2));
    const mutatedDigit = String((Number(iban[position]) + delta) % 10);
    return `${iban.slice(0, position)}${mutatedDigit}${iban.slice(position + 1)}`;
}

const whitespaceSeparatedGen = gen.tuple(
    gen.string({ minLength: 1, maxLength: 24, charset: 'alphanumeric' }),
    gen.array(gen.constantFrom(' ', '\t', '\n', '\r'), { minLength: 1, maxLength: 24 }),
).map(([original, separators]) => ({
    original,
    spaced: `${separators[0]}${original.split('').map((character, index) => `${character}${separators[(index + 1) % separators.length]}`).join('')}`,
}));

describe('IBAN Tear properties', () => {
    propTest(
        'generated valid AT and DE IBANs are accepted by isValidIban',
        property(validIbanGen, (iban) => {
            expect(iban.length).toBeLessThanOrEqual(IBAN_MAX_LENGTH);
            expect(isValidIban(iban)).toBe(true);
        }),
    );

    propTest(
        'grouped and lowercase generated IBANs stay valid and compactIban is idempotent',
        property(validIbanGen, (iban) => {
            const grouped = groupEveryFour(iban);
            expect(isValidIban(grouped)).toBe(true);
            expect(isValidIban(iban.toLowerCase())).toBe(true);
            expect(compactIban(grouped)).toBe(iban);
            expect(compactIban(compactIban(grouped))).toBe(compactIban(grouped));
        }),
    );

    propTest(
        'a single-digit mutation of a generated valid IBAN is rejected by isValidIban',
        property(
            gen.tuple(validIbanGen, gen.int({ min: 0, max: 19 }), gen.int({ min: 1, max: 9 })),
            ([iban, rawIndex, delta]) => {
                // 97 is prime and 10 is invertible mod 97, so changing one
                // digit by delta (1..9, never 0 mod 97, and never wrapping
                // back to the original digit) always moves the remainder
                // off 1.
                expect(isValidIban(mutateOneDigit(iban, rawIndex, delta))).toBe(false);
            },
        ),
    );

    propTest(
        'wrong-country and wrong-length IBAN shapes are rejected by isValidIban',
        property(
            countryCodeGen,
            wrongLengthGen,
            gen.array(digitGen, { minLength: 0, maxLength: 30 }),
            (country, totalLength, digits) => {
                assume(country !== 'AT' && country !== 'DE');
                const tailLength = totalLength - 4;
                const tail = digits.join('').padEnd(tailLength, '0').slice(0, tailLength);
                const iban = `${country}00${tail}`;
                expect(iban).toHaveLength(totalLength);
                expect(isValidIban(iban)).toBe(false);
            },
        ),
    );

    propTest(
        'compactIban removes spaces, tabs and newlines interspersed in an alphanumeric string',
        property(whitespaceSeparatedGen, ({ original, spaced }) => {
            expect(compactIban(spaced)).toBe(original.toUpperCase());
        }),
    );
});
