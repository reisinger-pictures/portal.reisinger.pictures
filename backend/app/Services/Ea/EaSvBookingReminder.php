<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\JournalRules;
use App\Support\PersistedMoney;
use Illuminate\Support\Collection;

/**
 * EAR · Erinnerung an die reale SV-Buchung (Portal #58).
 *
 * Das Portal berechnet die Sozialversicherung und zieht bereits gebuchte
 * KZ-9225-Beträge in der Berechnung heran (EUE-109/115), prüft aber nicht, ob
 * die quartalsweise Zahlung tatsächlich gebucht wurde. Diese Klasse liefert
 * eine **nicht blockierende** Erinnerung: 3885 ct gegen die Summe der
 * gebuchten 9225-Einträge des Quartals.
 *
 * Der Zahlungsplan ist im Sheet nur für Q2 mit 38,85 € belegt; Q1, Q3 und Q4
 * haben keinen hinterlegten Betrag. Die Erinnerung ist deshalb auf Q2
 * begrenzt: für die übrigen Quartale wäre weder ein „erfasst“ noch ein
 * offener Hinweis belegbar. Die vier Quartalswerte werden weiterhin geliefert
 * (Jahresübersicht), `open_quarters` enthält aber nur Q2 bei Nichtzahlung.
 *
 * Bewusst KEINE Herleitung aus `svMonthly()` für die Erinnerungsschwelle:
 * gepinnte Werte (u. a. das FSVG-Minimum nach D-79) bleiben unangetastet, und
 * die Erinnerung ist keine Buchungsaufforderung für den bereits berechneten
 * Betrag (keine Doppelzählung).
 *
 * Portal #179: Ein offenes Q2 wird zusätzlich mit `status: "missing"` markiert
 * und liefert `prepared_booking` — die Vorlage für den normalen Buchungsdialog.
 * Der Betrag stammt aus der **jahresabhängigen** SV-Berechnung (Summe der
 * Quartalsmonate aus `svMonthly()`), nicht aus dem gepinnten 3885-ct-Wert des
 * Zahlungsplans. Der Entwurf bucht nichts: er füllt nur das Formular, und
 * gespeichert wird erst über den bestehenden, Monats-sperrgeprüften Pfad
 * (D-104, D-97 bleiben unverändert).
 *
 * Portal #186: Bereits gebuchte KZ-9225-Beträge desselben Quartals werden vom
 * Entwurf abgezogen (`max(0, Quartalssumme − gebucht)`), damit eine
 * Teilbuchung nicht denselben Betrag ein zweites Mal anbietet. Deckt die
 * Teilbuchung die Berechnung bereits, gibt es keinen Entwurf; die Erinnerung
 * selbst bleibt am gepinnten Zahlungsplan ausgerichtet und unverändert.
 */
final class EaSvBookingReminder
{
    /** Betriebsanteil des Entwurfs: die SV-Zahlung ist zur Gänze betrieblich. */
    public const PREPARED_BUSINESS_SHARE = 100;

    public const QUARTER_TARGET_CENTS = 3885;

    public const SV_CODE = '9225';

    public const QUARTER_END_MONTHS = [3, 6, 9, 12];

    /** Einziger im gepinnten Zahlungsplan belegter Quartalsmonat (Q2). */
    public const REMINDER_MONTH = 6;

    /** Quartal des gepinnten Zahlungsplans (Q2). */
    public const REMINDER_QUARTER = 2;

    /**
     * @param  Collection<int, mixed>  $entries  Buchungen des Jahres (brand-scoped)
     * @param  list<array{month: int, kv_cents: int, pv_cents: int, svs_cents: int, uv_cents: int}>  $svMonthly  SV-Berechnung; leer = kein Entwurf
     * @return array{
     *     target_per_quarter_cents: int,
     *     quarters: list<array{quarter: int, booked_cents: int, done: bool, status: string}>,
     *     open_quarters: list<int>,
     *     message: string|null,
     *     prepared_booking: array{
     *         quarter: int, year: int, month: int, direction: string,
     *         kz: string, amount_cents: int, business_share: int
     *     }|null
     * }
     */
    public function forYear(int $year, Collection $entries, array $svMonthly = []): array
    {
        $quarters = [];

        foreach ([1, 2, 3, 4] as $quarter) {
            $booked = $this->bookedForQuarter($entries, $quarter);
            $done = $booked >= self::QUARTER_TARGET_CENTS;
            $quarters[] = [
                'quarter' => $quarter,
                'booked_cents' => $booked,
                'done' => $done,
                // #179: die Markierung ist ausdrücklich und nicht nur „nicht done".
                'status' => $done ? 'done' : 'missing',
            ];
        }

        $bookedByQuarter = [];

        foreach ($quarters as $row) {
            $bookedByQuarter[$row['quarter']] = $row['booked_cents'];
        }

        $open = array_values(array_map(
            static fn (array $row): int => $row['quarter'],
            array_filter($quarters, static fn (array $row): bool => ! $row['done']),
        ));

        // Nur Q2 ist im Zahlungsplan belegt (38,85 €); die anderen Quartale
        // melden keinen offenen Betrag, weil für sie keiner hinterlegt ist.
        $open = array_values(array_filter(
            $open,
            static fn (int $quarter): bool => $quarter === self::REMINDER_QUARTER,
        ));

        return [
            'target_per_quarter_cents' => self::QUARTER_TARGET_CENTS,
            'quarters' => $quarters,
            'open_quarters' => $open,
            'message' => $open === [] ? null : sprintf(
                '⚠ Sozialversicherung: noch keine ausreichende 9225-Buchung für Q%s %d (38,85 € für Q2 laut Zahlungsplan). Bitte die tatsächliche Zahlung als Ausgabe mit KZ 9225 erfassen; die berechnete SV-Tabelle ersetzt keine Buchung.',
                implode(', Q', array_map('strval', $open)),
                $year,
            ),
            'prepared_booking' => $this->preparedBooking($year, $open, $svMonthly, $bookedByQuarter),
        ];
    }

    /**
     * #179: Vorlage für den normalen Ausgaben-Dialog. Der Betrag ist die Summe
     * der SV-Beiträge der Quartalsmonate aus der jahresabhängigen Berechnung;
     * ohne belastbare Berechnung (leere Zeilen) gibt es keinen Entwurf, statt
     * einen Betrag zu erfinden. Es wird nichts gebucht.
     *
     * #186: Bereits gebuchte KZ-9225-Beträge desselben Quartals werden
     * abgezogen. Der Entwurf bietet damit nur den offenen Rest an; deckt die
     * Teilbuchung die Berechnung bereits, entsteht kein Entwurf (kein
     * Doppelbuchungs-Angebot).
     *
     * @param  list<int>  $open  offene (heute ausschließlich Q2) Quartale
     * @param  list<array{month: int, kv_cents: int, pv_cents: int, svs_cents: int, uv_cents: int}>  $svMonthly
     * @param  array<int, int>  $bookedByQuarter  gebuchte KZ-9225-Beträge je Quartal in Cent
     * @return array{
     *     quarter: int, year: int, month: int, direction: string,
     *     kz: string, amount_cents: int, business_share: int
     * }|null
     */
    private function preparedBooking(int $year, array $open, array $svMonthly, array $bookedByQuarter): ?array
    {
        if ($open === []) {
            return null;
        }

        $quarter = $open[0];
        $calculated = $this->quarterAmountCents($svMonthly, $quarter);

        if ($calculated <= 0) {
            return null;
        }

        // #186: ganze Cent, keine Negativ-Vorlage; der Rest ist max(0, …).
        $amount = max(0, $calculated - (int) ($bookedByQuarter[$quarter] ?? 0));

        if ($amount === 0) {
            return null;
        }

        return [
            'quarter' => $quarter,
            'year' => $year,
            'month' => self::REMINDER_MONTH,
            'direction' => 'expense',
            'kz' => self::SV_CODE,
            'amount_cents' => $amount,
            'business_share' => self::PREPARED_BUSINESS_SHARE,
        ];
    }

    /**
     * Summe der vier SV-Spalten über die drei Monate des Quartals — ganze Cent,
     * keine Float-Arithmetik. Die Berechnung liefert je Monat denselben Betrag,
     * die Summe bleibt trotzdem monatsweise gelesen, damit eine spätere
     * monatsabhängige Tabelle nicht still falsch summiert.
     *
     * @param  list<array{month: int, kv_cents: int, pv_cents: int, svs_cents: int, uv_cents: int}>  $svMonthly
     */
    private function quarterAmountCents(array $svMonthly, int $quarter): int
    {
        $start = ($quarter - 1) * 3 + 1;
        $end = $start + 2;
        $total = 0;

        foreach ($svMonthly as $row) {
            $month = (int) ($row['month'] ?? 0);

            if ($month < $start || $month > $end) {
                continue;
            }

            $total += (int) ($row['kv_cents'] ?? 0)
                + (int) ($row['pv_cents'] ?? 0)
                + (int) ($row['svs_cents'] ?? 0)
                + (int) ($row['uv_cents'] ?? 0);
        }

        return $total;
    }

    /**
     * Prüfung für die Monatsansicht — nur in Quartalsmonaten und nur für Q2.
     *
     * Q1, Q3 und Q4 bleiben bewusst ohne Hinweis: der gepinnte Zahlungsplan
     * des Sheets belegt dort keine Zahlung. Damit entsteht weder ein
     * erfundenes „erfasst“ noch eine offene Forderung.
     *
     * @return array{code: string, ok: bool, message: string, hint: string}|null
     */
    public function quarterEndCheck(int $year, int $month, int $quarterBookedCents): ?array
    {
        if (! in_array($month, self::QUARTER_END_MONTHS, true)) {
            return null;
        }

        if ($month !== self::REMINDER_MONTH) {
            return null;
        }

        $done = $quarterBookedCents >= self::QUARTER_TARGET_CENTS;

        return JournalRules::check(
            'SV-9225',
            $done,
            $done
                ? sprintf('SV-Buchung Q2 %d erfasst (%s).', $year, PersistedMoney::formatEuroCents($quarterBookedCents))
                : sprintf(
                    'SV-Buchung Q2 %d fehlt (%s gebucht, %s erwartet).',
                    $year,
                    PersistedMoney::formatEuroCents($quarterBookedCents),
                    PersistedMoney::formatEuroCents(self::QUARTER_TARGET_CENTS),
                ),
            'Bitte die tatsächliche Quartalszahlung als Ausgabe mit KZ 9225 erfassen. Die berechnete SV-Spalte ist keine Buchung.',
        );
    }

    /**
     * @param  Collection<int, mixed>  $entries
     */
    private function bookedForQuarter(Collection $entries, int $quarter): int
    {
        $start = ($quarter - 1) * 3 + 1;
        $end = $start + 2;

        return (int) $entries
            ->filter(function (mixed $entry) use ($start, $end): bool {
                if (! is_object($entry)) {
                    return false;
                }

                $month = (int) ($entry->month ?? 0);
                $code = (string) ($entry->e1a_code ?? '');

                return $month >= $start && $month <= $end && str_starts_with($code, self::SV_CODE);
            })
            ->sum(static fn (mixed $entry): int => (int) (is_object($entry) ? ($entry->business_amount_cents ?? 0) : 0));
    }
}
