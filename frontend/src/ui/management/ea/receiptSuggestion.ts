import type { EaEntry } from '../../../logic/useEa';

/** Only the fields the suggestion needs, so callers can pass full entries. */
export type ReceiptEntry = Pick<EaEntry, 'year' | 'month' | 'receipt_no'>;

const prefixFor = (year: number, month: number): string =>
    `B-${year}${String(month).padStart(2, '0')}`;

/**
 * #79: next free receipt number for a year/month, formatted `B-YYYYMM-NNN`.
 *
 * The suggestion is derived from the entries already loaded for the year: the
 * highest numeric suffix of the same `B-YYYYMM-*` prefix plus one. Receipt
 * numbers of other months, of other formats or `null` are ignored, so a manual
 * scheme never inflates the suggestion.
 */
export function suggestReceiptNo(
    entries: readonly ReceiptEntry[],
    year: number,
    month: number,
): string {
    const prefix = prefixFor(year, month);
    const marker = `${prefix}-`;

    const maxSuffix = entries.reduce((max, entry) => {
        if (entry.year !== year || entry.month !== month) return max;
        const receiptNo = entry.receipt_no?.trim() ?? '';
        if (!receiptNo.startsWith(marker)) return max;

        const suffix = Number(receiptNo.slice(marker.length));
        return Number.isInteger(suffix) && suffix > max ? suffix : max;
    }, 0);

    return `${marker}${String(maxSuffix + 1).padStart(3, '0')}`;
}
