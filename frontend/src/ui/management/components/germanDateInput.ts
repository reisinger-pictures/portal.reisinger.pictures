/**
 * ISO `YYYY-MM-DD` is the stored and submitted form value; the visible
 * birthdate input is German text. Keeping the conversion in a pure module lets
 * the modal validate the payload without relying on the browser's locale.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const GERMAN_DATE = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/;

/** UTC avoids a local timezone shifting the calendar day at midnight. */
function isCalendarDate(year: number, month: number, day: number): boolean {
    if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    date.setUTCHours(0, 0, 0, 0);
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
}

/** Guards the ISO value handed to the API and to the Zod schema. */
export function isValidIsoDate(value: string): boolean {
    const match = ISO_DATE.exec(value);
    return match !== null && isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]));
}

/** ISO `YYYY-MM-DD` → `TT.MM.JJJJ`; empty stays empty, invalid ISO is not rewritten. */
export function formatGermanDate(iso: string): string {
    if (iso === '') return '';
    const match = ISO_DATE.exec(iso);
    if (match === null || !isCalendarDate(Number(match[1]), Number(match[2]), Number(match[3]))) return iso;
    return `${match[3]}.${match[2]}.${match[1]}`;
}

export interface GermanDateParseResult {
    /** ISO when valid or empty; the raw text when invalid, so Zod can reject it. */
    value: string;
    valid: boolean;
}

/** `TT.MM.JJJJ` (or `T.M.JJJJ`) → ISO; empty stays empty. */
export function parseGermanDate(raw: string): GermanDateParseResult {
    const trimmed = raw.trim();
    if (trimmed === '') return { value: '', valid: true };

    const match = GERMAN_DATE.exec(trimmed);
    if (match === null) return { value: raw, valid: false };

    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    if (!isCalendarDate(year, month, day)) return { value: raw, valid: false };

    const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return { value: iso, valid: true };
}
