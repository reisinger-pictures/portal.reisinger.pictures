/**
 * EAR · geteilte Eingabeprüfungen für Buchungs- und Anlagegut-Dialoge.
 *
 * Die beiden Buchungsdialoge und die beiden Anlagegut-Dialoge prüften Betrag
 * und Datum vorher mit eigenen Kopien. Das führte zu unterschiedlichen
 * Grenzen: der Anlegen-Dialog akzeptierte unsichere Cent-Werte, die
 * Anlagegut-Dialoge akzeptierten `2026-02-31` (Issue #240).
 */
import { parseGermanEuroCents } from './eaPaymentBalancesApi';

/**
 * BE-01: Kompatibilitäts-Wrapper um den kanonischen deutschen Parser
 * (`parseGermanEuroCents`). Er ersetzt nur das erste Komma nicht mehr —
 * `1.234,56` (Tausenderpunkt aus der Intake-Vorbelegung) wird korrekt zu
 * 123456 statt zu `NaN`. Negative Cent (Korrekturen) bleiben gültig; nur
 * sichere ganze Zahlen werden zurückgegeben. Neue Aufrufer nutzen
 * `parseGermanEuroCents` direkt.
 */
export const euroTextToCents = (value: string): number | null =>
    parseGermanEuroCents(value);

/**
 * `YYYY-MM-DD`, das ein echter Kalendertag ist. Reine Formprüfungen lassen
 * `2026-02-31` durch; der UTC-Vergleich lehnt solche Daten ab.
 */
/**
 * #404: lokales Heute als `YYYY-MM-DD` (gleiche Schreibweise wie die
 * Datumsfelder) — die Obergrenze (`max`) aller Buchungsdaten.
 */
export const localTodayIsoDate = (): string => {
    const now = new Date();
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const day = String(now.getDate()).padStart(2, '0');
    return `${now.getFullYear()}-${month}-${day}`;
};

/**
 * #459/#211: `ANG-` ist der reservierte Kreis der Anlagegut-Belegnummern.
 * Spiegel von `EaReceiptNumberGuard`: getrimmt und großgeschrieben geprüft.
 * Ob ein unveränderter Bestandswert ausgenommen ist, entscheidet der
 * jeweilige Aufrufer (nur Bearbeiten, nur unverändert).
 */
export const hasReservedAngPrefix = (value: string): boolean =>
    value.trim().toUpperCase().startsWith('ANG-');

/** #404: liegt ein gültiges ISO-Datum nach dem lokalen Heute? */
export const isFutureIsoDate = (value: string): boolean =>
    isCalendarIsoDate(value) && value > localTodayIsoDate();

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * #404: die erste deutsche Feldmeldung aus einer Laravel-422-Antwort
 * (`info.errors.<feld>[0]`) unverändert lesen. Die `message` der Antwort ist
 * die generische Validierungszeile und würde die Feldmeldung verdecken.
 */
export const firstServerValidationError = (cause: unknown): string | null => {
    const info = isRecord(cause) && 'info' in cause ? cause.info : cause;
    if (!isRecord(info) || !isRecord(info.errors)) return null;
    for (const messages of Object.values(info.errors)) {
        if (typeof messages === 'string' && messages.length > 0) return messages;
        if (Array.isArray(messages)) {
            const message = messages.find((entry) => typeof entry === 'string' && entry.length > 0);
            if (typeof message === 'string') return message;
        }
    }
    return null;
};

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
