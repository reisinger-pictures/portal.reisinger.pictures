import type { EaEntry } from '../../../logic/useEa';

/** Only the fields the suggestion needs, so callers can pass full entries. */
export type ReceiptEntry = Pick<EaEntry, 'year' | 'month' | 'receipt_no'>;

export type ReceiptDirection = 'income' | 'expense';

/**
 * D-122: the two accounting circles are **E** (Einnahmen) and **A** (Ausgaben).
 * There is no additional circle segment; a suggestion is `E-<YYYY>-<Nummer>`
 * or `A-<YYYY>-<Nummer>`.
 */
const CIRCLE_PREFIX: Record<ReceiptDirection, string> = {
    income: 'E',
    expense: 'A',
};

/**
 * D-122, owner exception for 2026: the circles the owner already started keep
 * their numbers. The E/A suggestion is the default only from 2027; until then
 * the dialog keeps suggesting the legacy `B-YYYYMM-NNN`, which is explicitly
 * overwritable and rewrites no existing receipt number. Exported so the dialog
 * can show its explanatory hint under exactly the same condition.
 */
export const CIRCLE_SCHEME_FROM_YEAR = 2027;

const legacyPrefixFor = (year: number, month: number): string =>
    `B-${year}${String(month).padStart(2, '0')}`;

/** Highest numeric suffix of `marker<digits>` among matching entries, or 0. */
const highestSuffix = (
    entries: readonly ReceiptEntry[],
    matches: (entry: ReceiptEntry) => boolean,
    marker: string,
): number => entries.reduce((max, entry) => {
    if (!matches(entry)) return max;
    const receiptNo = entry.receipt_no?.trim() ?? '';
    if (!receiptNo.startsWith(marker)) return max;

    const suffix = Number(receiptNo.slice(marker.length));
    return Number.isInteger(suffix) && suffix > max ? suffix : max;
}, 0);

/**
 * #79, D-122: next free receipt number for the selected year and direction.
 *
 * From 2027 the counter runs per circle and year across all months, formatted
 * `E-<YYYY>-<NNN>` / `A-<YYYY>-<NNN>`: a receipt number belongs to exactly one
 * direction, so one document can no longer be matched to two bookings of the
 * month completeness check.
 *
 * For 2026 the legacy per-month `B-YYYYMM-NNN` stays (owner exception in
 * D-122). Existing imported numbers are never rewritten or backfilled; a
 * manual numbering scheme stays possible and never inflates the suggestion.
 */
export function suggestReceiptNo(
    entries: readonly ReceiptEntry[],
    year: number,
    month: number,
    direction: ReceiptDirection,
): string {
    if (year < CIRCLE_SCHEME_FROM_YEAR) {
        const marker = `${legacyPrefixFor(year, month)}-`;
        const maxSuffix = highestSuffix(
            entries,
            (entry) => entry.year === year && entry.month === month,
            marker,
        );

        return `${marker}${String(maxSuffix + 1).padStart(3, '0')}`;
    }

    const marker = `${CIRCLE_PREFIX[direction]}-${year}-`;
    const maxSuffix = highestSuffix(entries, (entry) => entry.year === year, marker);

    return `${marker}${String(maxSuffix + 1).padStart(3, '0')}`;
}
