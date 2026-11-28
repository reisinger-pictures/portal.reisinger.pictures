/**
 * Anzeigeformat für das Ergebnis je Projekt aus der EUE-121-Auswertung.
 *
 * Die API liefert ganze Cent pro Minute. Intern bleibt die Kette ganzzahlig:
 * Cent pro Minute × 60 ergibt ganze Cent pro Stunde, daraus werden mit
 * Integer-Arithmetik ganze Euro und der zweistellige Cent-Rest gebildet. Die
 * Umrechnung findet ausschließlich hier beim Rendern statt — es gibt keinen
 * Float-Wert im State und keinen Umweg über `toFixed` auf einem Float.
 */

// Wie in `formatEuro` gehört der unbrechende Raum zwischen Betrag und Symbol,
// damit "16,20 €/h" nicht mitten im Wert umbrochen wird.
const NBSP = '\u00A0';

const EURO_WHOLE_FORMATTER = new Intl.NumberFormat('de-DE', {
    maximumFractionDigits: 0,
});

/**
 * Formats whole cents per minute as German euros per hour (e.g. 27 → "16,20 €/h").
 * A zero or negative result keeps its sign in front of the euros, never inside
 * the cent remainder (`-27` → "-16,20 €/h", not "-16,-20 €/h").
 */
export function formatEaHourlyRate(centsPerMinute: number): string {
    const centsPerHour = centsPerMinute * 60;
    const sign = centsPerHour < 0 ? '-' : '';
    const absoluteCents = Math.abs(centsPerHour);
    const euros = Math.trunc(absoluteCents / 100);
    const cents = absoluteCents % 100;
    return `${sign}${EURO_WHOLE_FORMATTER.format(euros)},${String(cents).padStart(2, '0')}${NBSP}€/h`;
}
