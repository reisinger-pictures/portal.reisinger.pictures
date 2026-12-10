/**
 * IBAN validation for the two countries the portal banks with.
 *
 * The form used to accept any string that merely *looked* like an AT/DE IBAN
 * (two digits, 4–7 groups of four) and stored it on every invoice PDF, so a
 * mistyped check digit produced a bank connection that no payment could reach.
 * This checks the three things that actually decide whether an IBAN exists:
 * the country-specific length, the alphanumeric structure and the ISO 13616
 * mod-97 check digits.
 */

/** Official IBAN lengths of the supported countries. */
const IBAN_LENGTHS: Readonly<Record<string, number>> = {AT: 20, DE: 22};

/** Upper bound of any IBAN, for the max-length rule of the form. */
export const IBAN_MAX_LENGTH = 34;

/** Strips the grouping spaces a bank statement prints. */
export function compactIban(raw: string): string {
    return raw.replace(/\s+/g, '').toUpperCase();
}

/**
 * True when the value is a structurally valid AT/DE IBAN with a correct mod-97
 * checksum. Empty input is not valid — the field is required.
 */
export function isValidIban(raw: string): boolean {
    const iban = compactIban(raw);
    const country = iban.slice(0, 2);
    const expectedLength = IBAN_LENGTHS[country];
    if (expectedLength === undefined || iban.length !== expectedLength) return false;
    if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(iban)) return false;

    // ISO 13616: move the first four characters to the end, replace every
    // letter with its two-digit value (A=10 … Z=35) and take the remainder
    // modulo 97 digit by digit — the number is far beyond Number.MAX_SAFE_INTEGER.
    const rearranged = iban.slice(4) + iban.slice(0, 4);
    let remainder = 0;
    for (const character of rearranged) {
        const digits = character >= 'A' && character <= 'Z'
            ? String(character.charCodeAt(0) - 55)
            : character;
        for (const digit of digits) {
            remainder = (remainder * 10 + Number(digit)) % 97;
        }
    }
    return remainder === 1;
}
