<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\JournalRules;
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
 * Bewusst KEINE Herleitung aus `svMonthly()`: gepinnte Werte (u. a. das
 * FSVG-Minimum nach D-79) bleiben unangetastet, und die Erinnerung ist keine
 * Buchungsaufforderung für den bereits berechneten Betrag (keine Doppelzählung).
 */
final class EaSvBookingReminder
{
    public const QUARTER_TARGET_CENTS = 3885;

    public const SV_CODE = '9225';

    public const QUARTER_END_MONTHS = [3, 6, 9, 12];

    /** Einziger im gepinnten Zahlungsplan belegter Quartalsmonat (Q2). */
    public const REMINDER_MONTH = 6;

    /** Quartal des gepinnten Zahlungsplans (Q2). */
    public const REMINDER_QUARTER = 2;

    /**
     * @param  Collection<int, mixed>  $entries  Buchungen des Jahres (brand-scoped)
     * @return array{
     *     target_per_quarter_cents: int,
     *     quarters: list<array{quarter: int, booked_cents: int, done: bool}>,
     *     open_quarters: list<int>,
     *     message: string|null
     * }
     */
    public function forYear(int $year, Collection $entries): array
    {
        $quarters = [];

        foreach ([1, 2, 3, 4] as $quarter) {
            $booked = $this->bookedForQuarter($entries, $quarter);
            $quarters[] = [
                'quarter' => $quarter,
                'booked_cents' => $booked,
                'done' => $booked >= self::QUARTER_TARGET_CENTS,
            ];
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
        ];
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
                ? sprintf('SV-Buchung Q2 %d erfasst (%d ct).', $year, $quarterBookedCents)
                : sprintf('SV-Buchung Q2 %d fehlt (%d ct gebucht, 3885 ct erwartet).', $year, $quarterBookedCents),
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
