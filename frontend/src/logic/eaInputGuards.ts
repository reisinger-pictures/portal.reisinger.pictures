/**
 * EAR · geteilte Eingabeprüfungen für Buchungs- und Anlagegut-Dialoge.
 *
 * Die beiden Buchungsdialoge und die beiden Anlagegut-Dialoge prüften Betrag
 * und Datum vorher mit eigenen Kopien. Das führte zu unterschiedlichen
 * Grenzen: der Anlegen-Dialog akzeptierte unsichere Cent-Werte, die
 * Anlagegut-Dialoge akzeptierten `2026-02-31` (Issue #240).
 */

/**
 * Euro-Text (deutsches Komma erlaubt) → ganze Cent; `null` ist ein
 * Feldfehler. Negative Cent sind Korrekturen und bleiben gültig. Nur
 * sichere ganze Zahlen werden zurückgegeben, damit kein gerundeter Wert
 * unbemerkt an die API geht.
 */
export const euroTextToCents = (value: string): number | null => {
    if (value.trim() === '') return null;
    const amount = Number(value.replace(',', '.'));
    if (!Number.isFinite(amount)) return null;
    const cents = Math.round(amount * 100);
    return Number.isSafeInteger(cents) ? cents : null;
};

/**
 * `YYYY-MM-DD`, das ein echter Kalendertag ist. Reine Formprüfungen lassen
 * `2026-02-31` durch; der UTC-Vergleich lehnt solche Daten ab.
 */
export const isCalendarIsoDate = (value: string): boolean => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
    if (!match) return false;
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return false;
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day;
};
