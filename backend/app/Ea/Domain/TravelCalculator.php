<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Parity\Money;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\Holidays;
use App\Ea\Reference\TravelAllowances;
use App\Ea\Reference\YearTables;
use DateTimeImmutable;
use DateTimeZone;
use InvalidArgumentException;

/**
 * EAR · Reise- und Fahrtkosten (EUE-062 … EUE-081).
 *
 * Kilometergeld, Mitfahrerzuschlag, Kontingente und Zeitgrenzen kommen aus dem
 * gepinnten Regelkatalog; Tag-/Nächtigungssätze aus der Ländertabelle. Alle
 * Beträge sind ganze Cent, Zeiten ganze Minuten, Kilometer ganze Zahlen.
 */
final class TravelCalculator
{
    public function __construct(
        private readonly RuleValues $rules,
        private readonly TravelAllowances $allowances,
    ) {}

    /**
     * EUE-062/063/064: Kilometergeld je Transportmittel, Jahr und Halbjahr in Cent.
     *
     * Die H1/H2-Sätze 2025 (30.06./01.07.) liegen als strukturierter Wert im
     * Katalog und können von `RuleValues::parseValue()` nicht gelesen werden.
     * `YearTables` löst sie nach Jahr und Monat auf; das verhindert HTTP 500
     * für das API-erlaubte Jahr 2025.
     */
    public function kilometreRateCents(string $vehicle, int $year = 2026, ?int $month = null): int
    {
        // EUE-011: ohne Fahrzeugtyp-Zuordnung gibt es keinen Kilometersatz.
        // Der Default der Jahrestabelle darf nicht still auf PKW zurückfallen.
        if ($this->vehicleKind($vehicle) === null) {
            return 0;
        }

        return YearTables::travelPerKmCents($vehicle, $year, $month);
    }

    /**
     * EUE-011: nur ein zugeordneter Fahrzeugtyp hat einen Kilometersatz.
     */
    public function hasKilometreRate(string $vehicle): bool
    {
        return $this->vehicleKind($vehicle) !== null;
    }

    /** EUE-062/063: Mitfahrerzuschlag je Person und Kilometer in Cent. */
    public function passengerSurchargeCents(string $vehicle, int $year = 2026): int
    {
        return match ($this->vehicleKind($vehicle)) {
            'pkw' => $this->rules->parameterFor('EUE-062', 'Mitfahrerzuschlag PKW', $year, 'cents'),
            'motorrad' => $this->rules->parameterFor('EUE-063', 'Mitfahrerzuschlag Motorrad', $year, 'cents'),
            default => 0,
        };
    }

    /** EUE-066: höchstzulässige Mitfahrer je Transportmittel. */
    public function maximumPassengers(string $vehicle, int $year = 2026): int
    {
        return match ($this->vehicleKind($vehicle)) {
            'pkw' => $this->rules->parameterFor('EUE-066', 'Max Mitfahrer PKW', $year, 'count'),
            'motorrad' => $this->rules->parameterFor('EUE-066', 'Max Mitfahrer Motorrad', $year, 'count'),
            default => 0,
        };
    }

    /** EUE-065: Jahreskontingent in Kilometern. */
    public function kilometreQuota(string $vehicle, int $year = 2026): int
    {
        return $this->vehicleKind($vehicle) === 'fahrrad'
            ? $this->rules->parameterFor('EUE-065', 'Fahrrad-Kontingent', $year, 'count')
            : $this->rules->parameterFor('EUE-065', 'KFZ-Kontingent', $year, 'count');
    }

    /**
     * EUE-062 … EUE-064: Kilometergeld inklusive Mitfahrerzuschlag.
     */
    public function kilometreAllowanceCents(
        string $vehicle,
        int $kilometres,
        int $passengers = 0,
        int $year = 2026,
        ?int $month = null,
    ): int {
        if ($kilometres < 0) {
            throw new InvalidArgumentException('Kilometer dürfen nicht negativ sein.');
        }

        $maximum = $this->maximumPassengers($vehicle, $year);

        if ($passengers < 0 || $passengers > $maximum) {
            throw new InvalidArgumentException(sprintf(
                'Mitfahrer für %s außerhalb 0–%d: %d.',
                $vehicle,
                $maximum,
                $passengers,
            ));
        }

        // EUE-065: das Kilometergeld ist auf das Jahreskontingent des
        // Fahrzeugs begrenzt (PKW/Motorrad 30.000 km, Fahrrad 3.000 km). Ohne
        // diese Kappe würde eine einzelne 40.000-km-Abrechnung 2.000.000 ct
        // statt der zulässigen 1.500.000 ct ergeben. Die Kappe gilt je
        // Berechnung; eine über das Jahr kummulierte Kontingentverwaltung ist
        // nicht Teil der zustandslosen Engine.
        $paidKilometres = min($kilometres, $this->kilometreQuota($vehicle, $year));

        $rate = $this->kilometreRateCents($vehicle, $year, $month)
            + $passengers * $this->passengerSurchargeCents($vehicle, $year);

        return $paidKilometres * $rate;
    }

    /**
     * EUE-067: Entfernung aus Kilometerstand oder Distanz, nie beides.
     */
    public function distance(?int $startKilometres, ?int $endKilometres, ?int $distanceKilometres): int
    {
        $hasReadings = $startKilometres !== null && $endKilometres !== null;
        $hasDistance = $distanceKilometres !== null;

        if ($hasReadings === $hasDistance) {
            throw new InvalidArgumentException('Entweder Kilometerstand oder Distanz angeben, nicht beides.');
        }

        if ($hasDistance) {
            if ($distanceKilometres < 0) {
                throw new InvalidArgumentException('Distanz darf nicht negativ sein.');
            }

            return $distanceKilometres;
        }

        if ($startKilometres === null || $endKilometres === null || $endKilometres < $startKilometres) {
            throw new InvalidArgumentException('Der Endkilometerstand liegt vor dem Anfangsstand.');
        }

        return $endKilometres - $startKilometres;
    }

    /**
     * EUE-068: Tagesgeld nach Mahlzeitenabzug.
     *
     * Inland: eine Mahlzeit halbiert, zwei Mahlzeiten streichen das Tagesgeld.
     * Ausland: eine Mahlzeit lässt die volle Pauschale, zwei ein Drittel.
     */
    public function perDiemCents(int $dayRateCents, int $meals, bool $domestic): int
    {
        if ($meals < 0 || $meals > 2) {
            throw new InvalidArgumentException('Mahlzeiten müssen 0, 1 oder 2 sein.');
        }

        $factor = match (true) {
            $meals === 0 => '1',
            $domestic && $meals === 1 => '0.5',
            $domestic && $meals === 2 => '0',
            ! $domestic && $meals === 1 => '1',
            default => '0.333333333333',
        };

        return Money::applyShare($dayRateCents, $factor);
    }

    /**
     * EUE-068/069/070: Tagesgeld und Nächtigung für eine Reise.
     *
     * `$bookedNights` sind die im selben Zeitraum bereits verbuchten Nächte
     * (FR!AP4): das Nächtigungsgeld endet bei 15 Nächten abzüglich dieses
     * Vorbelegs. Ohne Angabe gilt der unbeeinflusste Höchstwert von 15.
     *
     * EUE-071: eine Hin-/Rückfahrt (FR!AT3) erhält kein Tagesgeld; das
     * Nächtigungsgeld bleibt unberührt. Der Status weist den Stopp aus.
     *
     * @return array{day_cents: int, night_cents: int, status: string|null}
     */
    public function dailyAllowancesCents(
        string $country,
        int $days,
        int $meals,
        bool $withReceipts,
        int $year = 2026,
        int $bookedNights = 0,
        bool $outboundReturn = false,
    ): array {
        if ($days < 1) {
            throw new InvalidArgumentException('Eine Reise dauert mindestens einen Tag.');
        }

        if ($bookedNights < 0) {
            throw new InvalidArgumentException('Bereits verbuchte Nächte dürfen nicht negativ sein.');
        }

        $rates = $this->allowances->for($country, $year);
        $domestic = $this->isDomestic($country);

        // EUE-070 / FR!AL3: die ODS begrenzt die Zwölftel auf 5×12 (Tagesgeld)
        // bzw. 15×12 abzüglich bereits verbuchter Zwölftel (Nächtigung). Die
        // gepinnten Grenzen sind 5 und 15 — nicht Grenze−1. Zehn Vorbelegungen
        // lassen genau fünf Nächte zu (FR!AP3); die rohen Reisezeiten aus
        // FR!AI/AJ bleiben bewusst unverdrahtet (D-86).
        $dayLimit = $this->rules->parameterFor('EUE-070', 'Tagesgeld-Grenze', $year, 'count');
        $nightLimit = $this->rules->parameterFor('EUE-070', 'Nächtigungsgeld-Grenze', $year, 'count');
        $paidDays = min($days, $dayLimit);
        $paidNights = min($days, max(0, $nightLimit - $bookedNights));

        $day = ! $outboundReturn && $paidDays > 0
            ? $this->perDiemCents($rates['day_cents'], $meals, $domestic) * $paidDays
            : 0;

        $nightRate = $withReceipts
            ? $rates['night_cents']
            : $this->nightWithoutReceiptCents($domestic, $year);

        $status = [];

        // FR!AH3: der Reisestatus weist die Kappung aus.
        if ($days > $dayLimit || $paidNights < $days) {
            $status[] = sprintf('%d/%d-TAGE-REGEL erreicht', $dayLimit, $nightLimit);
        }

        // EUE-071 / FR!AT3: Hin-/Rückfahrt ohne Tagesgeld.
        if ($outboundReturn) {
            $status[] = 'Hin-/Rückfahrt: kein Tagesgeld';
        }

        return [
            'day_cents' => $day,
            'night_cents' => $nightRate * $paidNights,
            'status' => $status === [] ? null : implode('; ', $status),
        ];
    }

    /**
     * Issue #285: centgenaue Tages-/Nachtaufteilung einer mehrtägigen Reise.
     *
     * Tagesgeld zählt nur Geschäftstage (5-Tage-Grenze), Nächtigung nur
     * Geschäftsnächte (15-Nächte-Grenze je Kalendermonat, bereits verbuchte
     * Geschäftsnächte werden abgezogen). Ist-Kosten ersetzen die Pauschale
     * genau in der Nacht, in der sie eingegeben wurden; eine Aufteilung nach
     * Prozent gibt es nicht. Der Rundungsrest des Tagesgelds wird einmal am
     * Ende der bezahlten Geschäftstage allokiert, damit die Zeilen summiert
     * den Gesamtbetrag ergeben.
     *
     * @param  list<int|null>  $actualNightCents  Ist-Cent je Nacht (Index 0 = Nacht 1)
     * @return array{
     *     day_plan: list<array{day: int, business: bool, cents: int, reason: string|null}>,
     *     night_plan: list<array{night: int, business: bool, actual_cents: int|null, cents: int, reason: string|null}>,
     *     day_cents: int, night_cents: int, business_day_cents: int,
     *     business_night_cents: int, day_capped_days: int, night_capped_nights: int,
     *     remaining_nights: int
     * }
     */
    public function travelSplitCents(
        string $country,
        int $days,
        int $nights,
        int $businessDays,
        int $businessNights,
        int $meals,
        bool $withReceipts,
        int $year = 2026,
        int $bookedNights = 0,
        bool $outboundReturn = false,
        array $actualNightCents = [],
        ?int $bulkActualNightCents = null,
    ): array {
        if ($days < 1 || $nights < 0 || $nights > $days) {
            throw new InvalidArgumentException('Nächte müssen zwischen 0 und den Reisetagen liegen.');
        }

        if ($businessDays < 0 || $businessDays > $days || $businessNights < 0 || $businessNights > $nights) {
            throw new InvalidArgumentException('Geschäftliche Tage und Nächte liegen außerhalb der Reisezeiten.');
        }

        if ($bookedNights < 0) {
            throw new InvalidArgumentException('Bereits verbuchte Nächte dürfen nicht negativ sein.');
        }

        $rates = $this->allowances->for($country, $year);
        $domestic = $this->isDomestic($country);
        $dayLimit = $this->rules->parameterFor('EUE-070', 'Tagesgeld-Grenze', $year, 'count');
        $nightLimit = $this->rules->parameterFor('EUE-070', 'Nächtigungsgeld-Grenze', $year, 'count');
        $paidDays = $outboundReturn ? 0 : min($businessDays, $dayLimit);
        $remainingNights = max(0, $nightLimit - $bookedNights);
        $paidNights = min($businessNights, $remainingNights);

        // Ein Satz für alle Geschäftstage (EUE-068); der Rundungsrest wird
        // genau einmal dem letzten bezahlten Tag zugeschlagen.
        $dayRate = $this->perDiemCents($rates['day_cents'], $meals, $domestic);
        $dayTotal = $dayRate * $paidDays;
        $dayBase = $paidDays > 0 ? intdiv($dayTotal, $paidDays) : 0;
        $dayRemainder = $paidDays > 0 ? $dayTotal % $paidDays : 0;

        $dayPlan = [];
        $businessDayCents = 0;

        for ($day = 1; $day <= $days; $day++) {
            $business = $day <= $businessDays;
            $cents = 0;
            $reason = null;

            if (! $business) {
                $reason = 'Privat – kein Abzug';
            } elseif ($outboundReturn) {
                $reason = 'Hin-/Rückfahrt';
            } elseif ($day > $dayLimit) {
                $reason = 'Nicht vergütet (5-Tage-Regel)';
            } else {
                $paidIndex = $day - 1;
                $cents = $dayBase + ($paidIndex === $paidDays - 1 ? $dayRemainder : 0);
            }

            $businessDayCents += $business ? $cents : 0;
            $dayPlan[] = ['day' => $day, 'business' => $business, 'cents' => $cents, 'reason' => $reason];
        }

        $nightRate = $withReceipts
            ? $rates['night_cents']
            : $this->nightWithoutReceiptCents($domestic, $year);

        $nightPlan = [];
        $businessNightCents = 0;

        for ($night = 1; $night <= $nights; $night++) {
            $business = $night <= $businessNights;
            $actual = null;

            if ($business && $night <= $paidNights) {
                $actual = array_key_exists($night - 1, $actualNightCents)
                    ? $actualNightCents[$night - 1]
                    : $bulkActualNightCents;
            }
            $cents = 0;
            $reason = null;

            if (! $business) {
                $reason = 'Privat – kein Abzug';
            } elseif ($night > $paidNights) {
                $reason = 'Nicht vergütet (15-Nächte-Regel)';
            } else {
                $cents = $actual ?? $nightRate;
            }

            $businessNightCents += $business ? $cents : 0;
            $nightPlan[] = [
                'night' => $night,
                'business' => $business,
                'actual_cents' => $actual,
                'cents' => $cents,
                'reason' => $reason,
            ];
        }

        return [
            'day_plan' => $dayPlan,
            'night_plan' => $nightPlan,
            'day_cents' => $dayTotal,
            'night_cents' => array_sum(array_column($nightPlan, 'cents')),
            'business_day_cents' => $businessDayCents,
            'business_night_cents' => $businessNightCents,
            'day_capped_days' => $outboundReturn ? 0 : max(0, $businessDays - $dayLimit),
            'night_capped_nights' => max(0, $businessNights - $paidNights),
            'remaining_nights' => $remainingNights,
        ];
    }

    /**
     * Issue #285: der gespeicherte Betriebsanteil ist nur noch ein
     * Kompatibilitätsfeld und wird aus den betrieblichen Cent abgeleitet.
     */
    public function businessShareFromCents(int $businessCents, int $totalCents): int
    {
        if ($totalCents <= 0) {
            return 0;
        }

        $share = Money::roundCents(bcdiv((string) ($businessCents * 100), (string) $totalCents, 8));

        return max(0, min(100, $share));
    }

    /** EUE-069: Nächtigungspauschale ohne Beleg. */
    public function nightWithoutReceiptCents(bool $domestic, int $year = 2026): int
    {
        return $domestic
            ? $this->rules->parameterFor('EUE-069', 'Inland Nächtigung ohne Beleg', $year, 'cents')
            : $this->rules->parameterFor('EUE-069', 'Ausland Nächtigung Pauschale', $year, 'cents');
    }

    /**
     * EUE-081: betriebliche Reiseausgabe = Fahrtkosten + Tagesgeld + Nächtigung.
     *
     * Ist-Kosten ersetzen genau die zugehörige Pauschale (EUE-069: keine
     * Nächtigungspauschale bei tatsächlichen Nächtigungskosten), ändern aber
     * keine Pauschalregel und keine der beiden Tabellen.
     */
    public function businessTravelCostsCents(
        string $vehicle,
        int $kilometres,
        int $passengers,
        string $country,
        int $days,
        int $meals,
        bool $withReceipts,
        int $businessSharePercent,
        int $year = 2026,
        ?int $month = null,
        bool $outboundReturn = false,
        ?int $actualDriveCents = null,
        ?int $actualNightCents = null,
    ): int {
        $this->assertShare($businessSharePercent);

        if (($actualDriveCents !== null && $actualDriveCents < 0)
            || ($actualNightCents !== null && $actualNightCents < 0)) {
            throw new InvalidArgumentException('Ist-Kosten dürfen nicht negativ sein.');
        }

        $total = $actualDriveCents ?? $this->kilometreAllowanceCents(
            $vehicle,
            $kilometres,
            $passengers,
            $year,
            $month,
        );
        $daily = $this->dailyAllowancesCents(
            $country,
            $days,
            $meals,
            $withReceipts,
            $year,
            0,
            $outboundReturn,
        );

        $night = $actualNightCents ?? $daily['night_cents'];

        // EUE-072: der Anteil gilt für Fahrt, Tages- und Nächtigungsgeld.
        return Money::applyShare(
            $total + $daily['day_cents'] + $night,
            bcdiv((string) $businessSharePercent, '100', 8),
        );
    }

    /**
     * EUE-072: Betriebsanteil aus betrieblicher und gesamter Reisezeit.
     *
     * Die Grenzen <10 % → 0 % und ≥90 % → 100 % gelten für das exakte
     * Verhältnis BT/(BT+PT) (FR!AX3), nicht für ein vorher gerundetes Prozent:
     * 96/1000 = 9,6 % → 0, 896/1000 = 89,6 % → 90. Erst innerhalb der Grenzen
     * wird kaufmännisch gerundet und in den 5-%-Raster (#30) überführt:
     * 1/3 → 33 % → 35 %.
     */
    public function businessSharePercent(int $businessMinutes, int $totalMinutes): int
    {
        if ($totalMinutes <= 0 || $businessMinutes < 0 || $businessMinutes > $totalMinutes) {
            throw new InvalidArgumentException('Reisezeiten sind unplausibel.');
        }

        $exact = bcdiv((string) ($businessMinutes * 100), (string) $totalMinutes, 8);

        if (bccomp($exact, '10', 8) < 0) {
            return 0;
        }

        if (bccomp($exact, '90', 8) >= 0) {
            return 100;
        }

        return intdiv(Money::roundCents($exact) + 2, 5) * 5;
    }

    /**
     * EUE-071: Hin-/Rückfahrt — kein Tagesgeld, Mindestentfernung je Zeilenart.
     *
     * Die ODS stuft eine Zeile als Hin-/Rückfahrt ein, wenn die Reisezeit
     * mindestens drei Stunden beträgt (AJ3) — alternativ die Stunden des
     * Belegs (AE3) — und die Mindestentfernung erreicht ist. Die frühere
     * Bedingung war invertiert und wertete 60-Minuten-Fahrten als Reise.
     */
    public function isTravelLeg(
        int $minutes,
        int $kilometres,
        bool $chained,
        int $ledgerMinutes = 0,
    ): bool {
        $minimum = $this->rules->parameterFor(
            'EUE-071',
            $chained ? 'Hinfahrt-Minimum verkettet' : 'Hinfahrt-Minimum Einzelzeile',
            2026,
            'count',
        );

        $timeLimit = $this->rules->parameterFor('EUE-071', 'Zeitgrenze Hin-/Rückfahrt', 2026, 'count') * 60;

        return ($minutes >= $timeLimit || $ledgerMinutes >= $timeLimit)
            && $kilometres >= $minimum;
    }

    /** EUE-073: private Veranlassung schließt den Abzug aus. */
    public function isPrivateTrip(string $purpose): bool
    {
        return mb_strtolower(trim($purpose), 'UTF-8') === 'privat';
    }

    /**
     * EUE-074: Werktage inklusive der gepinnten Feiertagsliste, mit der
     * Halbtages-Logik aus FR!AV3 der ODS.
     *
     * Beginnt die Reise nach 12:00 Uhr, zählt der Folgetag; endet sie bis
     * 12:00 Uhr, zählt der Vortag. Ohne Enddatum wird das Startdatum verwendet.
     * Die Feiertage kommen aus `Holidays` (Osterformel, gegen das gepinnte
     * Referenzartefakt geprüft) und werden für alle vom Zeitraum berührten
     * Jahre gebildet — keine zweite, im Code festgeschriebene Feiertagsliste.
     */
    public function workingDays(
        string $startDate,
        string $startTime,
        ?string $endDate = null,
        string $endTime = '23:59',
    ): int {
        $start = self::parseDate($startDate);
        $first = self::minutes($startTime) <= 720
            ? $start
            : $start->modify('+1 day');
        $lastDate = self::parseDate($endDate ?? $startDate);
        $last = self::minutes($endTime) > 720
            ? $lastDate
            : $lastDate->modify('-1 day');

        if ($last < $first) {
            return 0;
        }

        $holidays = [];

        for ($year = (int) $first->format('Y'); $year <= (int) $last->format('Y'); $year++) {
            $holidays = array_merge($holidays, Holidays::datesForYear($year));
        }

        $holidays = array_flip($holidays);
        $days = 0;

        for ($day = $first; $day <= $last; $day = $day->modify('+1 day')) {
            $key = $day->format('Y-m-d');

            if ((int) $day->format('N') < 6 && ! isset($holidays[$key])) {
                $days++;
            }
        }

        return $days;
    }

    private static function parseDate(string $value): DateTimeImmutable
    {
        if (preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) !== 1) {
            throw new InvalidArgumentException('Reisedaten müssen im Format Y-m-d vorliegen.');
        }

        $date = new DateTimeImmutable($value.' 00:00:00', new DateTimeZone('UTC'));

        if ($date->format('Y-m-d') !== $value) {
            throw new InvalidArgumentException('Ungültiges Reisedatum: '.$value);
        }

        return $date;
    }

    private static function minutes(string $value): int
    {
        if (preg_match('/^([01]\d|2[0-3]):[0-5]\d$/', $value, $match) !== 1) {
            throw new InvalidArgumentException('Reisezeiten müssen im Format H:i vorliegen.');
        }

        return ((int) $match[1]) * 60 + (int) substr($value, 3, 2);
    }

    private function isDomestic(string $country): bool
    {
        return mb_strtolower(trim($country), 'UTF-8') === 'österreich';
    }

    /**
     * EUE-011: nur bekannte Fahrzeugtypen erhalten einen Kilometersatz.
     * Ein unbekanntes Transportmittel (und die Kategorie "Andere") bleibt
     * ohne Zuordnung — kein stiller Rückfall auf PKW.
     */
    private function vehicleKind(string $vehicle): ?string
    {
        $normalized = mb_strtolower(trim($vehicle), 'UTF-8');

        return match (true) {
            str_contains($normalized, 'motorrad') => 'motorrad',
            str_contains($normalized, 'fahrrad'), str_contains($normalized, 'e-bike') => 'fahrrad',
            str_contains($normalized, 'pkw'), str_contains($normalized, 'kombi'), str_contains($normalized, 'auto') => 'pkw',
            default => null,
        };
    }

    private function assertShare(int $percent): void
    {
        if ($percent < 0 || $percent > 100) {
            throw new InvalidArgumentException(sprintf('Betriebsanteil außerhalb 0–100 %%: %d.', $percent));
        }
    }
}
