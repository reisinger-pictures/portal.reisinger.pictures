/**
 * EAR · Standardmonat des Cockpits (#430).
 *
 * Ohne Deep-Link gilt der früheste offene Monat ≤ heute (chronologisch, auch
 * über die Jahresgrenze), unten begrenzt durch das früheste buchbare Jahr —
 * Regelbasis-Jahre darunter (2024/2025) zählen nie als offen. Sind alle
 * Monate ≤ heute abgeschlossen, gilt der Folgemonat (Dezember rollt in den
 * Januar des Folgejahres). Das gewählte Jahr folgt dem Zielmonat nur, wenn
 * es in `visibleYears` wählbar ist; sonst bleibt die bisherige
 * Fallback-Jahr-Logik (`fallbackYear`) mitsamt dem bisherigen Standardmonat
 * (`legacyMonth`) maßgeblich.
 *
 * „Abgeschlossen“ ist der Monatsabschluss selbst: `report.status === 'closed'`
 * mit gesetztem `closed_at` (der Close setzt beides, eine Verunreinigung
 * danach setzt beides zurück — `EaMonthPanel.tsx` prüft `status === 'closed'
 * && !dirty`, `useEa.ts` dokumentiert dieselbe Semantik an `EaMonthData`).
 * Die geschlossenen Monate liefert `closed_months` aus `GET /ea/years`;
 * `undefined` heißt: Antwort (noch) nicht geladen oder Alt-Payload ohne das
 * Feld — dann gilt unverändert die bisherige Fallback-Logik.
 *
 * Explizite Parameter gewinnen immer: ein gültiges `requestedMonth` wird
 * nie überschrieben. Ein sichtbares `requestedYear` ohne Monat sucht den
 * frühesten offenen Monat innerhalb dieses Jahres — in vergangenen Jahren
 * bis Dezember, im laufenden und in künftigen Jahren bis zur laufenden
 * Monatsnummer; findet sich keiner, gilt `legacyMonth` (die bisherige
 * Regel für dieses Jahr).
 */

export interface EaClosedMonth {
    year: number;
    month: number;
}

export interface EaYearMonthSelection {
    year: number;
    month: number;
}

export interface EaDefaultMonthInput {
    /** Injected clock so tests freeze time by passing a fixed date. */
    now: Date;
    /** Closed months of the current brand; `undefined` = not (yet) available. */
    closedMonths: readonly EaClosedMonth[] | undefined;
    /** Earliest bookable year; months below it are rule basis, never open. */
    earliestBookableYear: number;
    visibleYears: readonly number[];
    /** Parsed `?jahr=` (`null` when absent); only honoured when visible. */
    requestedYear: number | null;
    /** Parsed `?monat=` (`null` when absent); a valid value always wins. */
    requestedMonth: number | null;
    /** Today's fallback year (API default, else running, else highest visible). */
    fallbackYear: number;
    /**
     * Today's default month for the provisional year (deep-linked year, else
     * `fallbackYear`): running month in the running year, else last booked
     * month, else December (past) / January (future). Only consulted when no
     * earliest-open target applies.
     */
    legacyMonth: number;
}

const isValidMonth = (value: number | null): value is number => (
    value !== null && Number.isInteger(value) && value >= 1 && value <= 12
);

export function eaDefaultMonthSelection(input: EaDefaultMonthInput): EaYearMonthSelection {
    const currentYear = input.now.getFullYear();
    const currentMonth = input.now.getMonth() + 1;
    const explicitYear = input.requestedYear !== null && input.visibleYears.includes(input.requestedYear)
        ? input.requestedYear
        : null;
    const provisionalYear = explicitYear ?? input.fallbackYear;

    // Ein gültiger Deep-Link-Monat gewinnt immer — auch über einen früheren
    // offenen Monat und auch, wenn der Monat bereits abgeschlossen ist.
    if (isValidMonth(input.requestedMonth)) {
        return {year: provisionalYear, month: input.requestedMonth};
    }

    // Keine Abschlusszustände verfügbar (Ladephase oder Alt-Payload): die
    // bisherige Logik bleibt unverändert wirksam.
    if (input.closedMonths === undefined) {
        return {year: provisionalYear, month: input.legacyMonth};
    }

    const closed = new Set(
        input.closedMonths
            .filter((entry) => Number.isInteger(entry.year) && isValidMonth(entry.month))
            .map((entry) => entry.year * 100 + entry.month),
    );
    const isClosed = (year: number, month: number): boolean => closed.has(year * 100 + month);

    // Explizites Jahr ohne Monat: frühester offener Monat innerhalb des
    // Jahres (das Jahr selbst wird nie verlassen).
    if (explicitYear !== null) {
        const upperMonth = explicitYear < currentYear ? 12 : currentMonth;
        if (explicitYear >= input.earliestBookableYear) {
            for (let month = 1; month <= upperMonth; month += 1) {
                if (!isClosed(explicitYear, month)) {
                    return {year: explicitYear, month};
                }
            }
        }
        return {year: explicitYear, month: input.legacyMonth};
    }

    // Ohne Deep-Link: frühester offener Monat von der Buchungsgrenze bis
    // zum laufenden Monat, chronologisch über die Jahresgrenze.
    let target: EaYearMonthSelection | null = null;
    for (let year = input.earliestBookableYear; year <= currentYear && target === null; year += 1) {
        const lastMonth = year === currentYear ? currentMonth : 12;
        for (let month = 1; month <= lastMonth; month += 1) {
            if (!isClosed(year, month)) {
                target = {year, month};
                break;
            }
        }
    }

    if (target === null) {
        // Alle Monate ≤ heute sind abgeschlossen: der Folgemonat ist offen.
        target = currentMonth === 12
            ? {year: currentYear + 1, month: 1}
            : {year: currentYear, month: currentMonth + 1};
    }

    // Das Jahr folgt dem Zielmonat nur, wenn es wählbar ist; sonst gilt die
    // bisherige Fallback-Logik für Jahr und Monat.
    return input.visibleYears.includes(target.year)
        ? target
        : {year: input.fallbackYear, month: input.legacyMonth};
}
