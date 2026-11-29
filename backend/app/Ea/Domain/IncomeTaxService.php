<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Parity\Money;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\IncomeTaxTariff;
use InvalidArgumentException;

/**
 * EAR · Einkommensteuer-Aufteilung und Monatsbelastung (EUE-095, EUE-103, EUE-126).
 *
 * Reine Domäne: ganze Cent, BCMath, keine Datenbank, keine Uhr, kein Float im
 * Rechenpfad. Die Tarifgrenzen und -sätze kommen ausschließlich aus dem
 * übergebenen, gepinnten {@see IncomeTaxTariff}; die SV-Parameter werden vom
 * Aufrufer aus der gepinnten SV-Engine (EaOverviewService) geliefert.
 *
 * Die Kennzahlen folgen dem gepinnten Regelkatalog (Regelartefakt,
 * technischer Beleg der Regeln EUE-094/095/103/125/126):
 *   U10 = betriebliche Einkünfte nach Grundfreibetrag, U11 = KZ 245,
 *   U12 = E1B-Ergebnis, U13 = Prognose Vermietung, U14 = Gesamteinkommen,
 *   U23 = SUM(U17:U21), U27 = Steuer auf U11, U25 = Steuer auf U11+U12 − U27,
 *   U24 = U23 − U25 − U27, U29 = ue_est − U26 − U28.
 *
 * `ue_est` ist im gepinnten Dump ein definierter Name ohne Formel. Die
 * dokumentierte Interpretation (owner-approved integration note, D-88) liest
 * ihn als U23, die mit dem gepinnten Tarif ermittelte Endsteuer auf das
 * Gesamteinkommen. Das gilt auch für U29.
 */
final class IncomeTaxService
{
    public const MODE_TOTAL = 'Gesamt';

    public const MODE_BUSINESS = 'Nur Betrieb';

    public const MODE_RENTAL = 'Nur Vermietung';

    public const MODE_FORECAST = 'Mit Prognose';

    public const MODE_GROSS_WAGE = 'Nur Bruttolohn';

    public const MODE_OTHER_PROFITS = 'Nur andere Gewinne';

    /** Die Portal-Modi werden auf die im Regelkatalog benannten Modi abgebildet. */
    private const MODE_ALIASES = [
        'total' => self::MODE_TOTAL,
        'business' => self::MODE_BUSINESS,
        'rental' => self::MODE_RENTAL,
        'forecast' => self::MODE_FORECAST,
        'gross_wage' => self::MODE_GROSS_WAGE,
        'other_profits' => self::MODE_OTHER_PROFITS,
    ];

    public function __construct(private readonly IncomeTaxTariff $tariff) {}

    public function normaliseMode(string $mode): string
    {
        $normalised = self::MODE_ALIASES[$mode] ?? $mode;

        if (! in_array($normalised, [
            self::MODE_TOTAL, self::MODE_BUSINESS, self::MODE_RENTAL,
            self::MODE_FORECAST, self::MODE_GROSS_WAGE, self::MODE_OTHER_PROFITS,
        ], true)) {
            throw new InvalidArgumentException(sprintf('Unbekannter Steuer-Modus "%s".', $mode));
        }

        return $normalised;
    }

    /**
     * EUE-095: U14 = IF(modus='Nur Betrieb',N(U10)+N(U11),
     *   IF(modus='Nur Vermietung',N(U11)+N(U12)+N(U13),
     *      N(U10)+N(U11)+N(U12)+N(U13))).
     *
     * "Mit Prognose" entspricht dem Gesamtmodus; die Prognose selbst steckt
     * als U13 im Übergabewert und wird hier nicht erneut hochgerechnet.
     */
    public function totalIncomeCents(
        string $mode,
        int $businessIncomeCents,
        int $employmentIncomeCents,
        int $rentalResultCents,
        int $rentalForecastCents,
    ): int {
        return match ($this->normaliseMode($mode)) {
            self::MODE_BUSINESS => $businessIncomeCents + $employmentIncomeCents,
            self::MODE_RENTAL => $employmentIncomeCents + $rentalResultCents + $rentalForecastCents,
            default => $businessIncomeCents + $employmentIncomeCents + $rentalResultCents + $rentalForecastCents,
        };
    }

    /**
     * EUE-094: die five Tarifstufen U17…U21 ergeben U23. Der gepinnte Tarif
     * rechnet die Anteile zwischen den Grenzen mit ihren Sätzen und rundet
     * genau einmal kaufmännisch auf ganze Cent.
     */
    public function progressiveTaxCents(int $incomeCents): int
    {
        return $this->tariff->taxCents($incomeCents);
    }

    /**
     * EUE-103: Aufteilung der Endsteuer auf Bruttolohn, Vermietung und Betrieb
     * sowie Abzug von Vorauszahlung (U26) und Lohnsteuer (U28).
     *
     * @return array{total_income_cents: int, tax_cents: int, employment_tax_cents: int, rental_tax_cents: int, business_tax_cents: int|null, due_cents: int, prepayment_cents: int, wage_tax_cents: int}
     */
    public function allocate(
        string $mode,
        int $totalIncomeCents,
        int $employmentIncomeCents,
        int $rentalResultCents,
        int $prepaymentCents,
        int $wageTaxCents,
    ): array {
        $mode = $this->normaliseMode($mode);

        $ueEst = $this->progressiveTaxCents($totalIncomeCents); // U23 = ue_est (siehe Klassenkommentar)
        $u27 = $this->progressiveTaxCents($employmentIncomeCents);
        $u25 = $this->progressiveTaxCents($employmentIncomeCents + $rentalResultCents) - $u27;

        // U24 ist im Modus "Nur Bruttolohn" leer (EUE-103/EUE-105).
        $u24 = $mode === self::MODE_GROSS_WAGE ? null : $ueEst - $u25 - $u27;

        $u29 = ($prepaymentCents + $wageTaxCents) === 0
            ? $ueEst
            : $ueEst - $prepaymentCents - $wageTaxCents;

        return [
            'total_income_cents' => $totalIncomeCents,
            'tax_cents' => $ueEst,
            'employment_tax_cents' => $u27,
            'rental_tax_cents' => $u25,
            'business_tax_cents' => $u24,
            'due_cents' => $u29,
            'prepayment_cents' => $prepaymentCents,
            'wage_tax_cents' => $wageTaxCents,
        ];
    }

    /**
     * EUE-125/126: monatliche EST+SV (J12), Reingewinn (K12), Reingewinn je
     * Stunde (N5) und die Verlustbasis I16. Alle Werte ganze Cent; ein Monat
     * ohne Daten und ohne Prognose liefert null, eine Stunde mit 0 Minuten
     * ebenfalls.
     *
     *   I12 = monatlicher Mindest-SV-Sockel (aus der gepinnten SV-Engine)
     *   I14 = |min(ue_gewinn_pro_monat)| über Monate mit Buchung
     *   I15 = ue_prgn_gw / Anzahl buchungsfreier Monate (ganze Cent; der
     *         Rest bleibt im ersten leeren Monat, damit die Summe stimmt)
     *   I16 = Σ(Gewinn + I14); leere Monate steuern I15 + I14 bei
     *   I13 = U24 + U25 + ue_sv − I12 × (12 mit Prognose, sonst Anzahl Monate mit Daten)
     *   J12 = (Gewinn + I14) / I16 × I13 + I12
     *   K12 = Gewinn − J12
     *   N5  = K12 × 60 / M12   (M12 = ganze Minuten)
     *
     * Der Vermietungszweig der gepinnten Formel verteilt U23−U27 über
     * Σ(ue_gewinn_pro_monat) + I14×12 und ohne den I12-Zuschlag.
     *
     * Die Summe der Monatsbelastungen ist immer die Jahresbelastung: bleibt
     * beim kaufmännischen Runden der Anteile ein Rest, wird er einmalig dem
     * letzten Monat mit einer Belastung zugeschlagen.
     *
     * @param  array<string, int>  $annual  tax_cents, employment_tax_cents, business_tax_cents, rental_tax_cents, sv_cents, minimum_sv_cents
     * @param  array<int, array{gross_profit_cents?: int, hours_minutes?: int}>  $months  Monat => Bruttoergebnis/Minuten
     * @param  int  $forecastGrossProfitCents  ue_prgn_gw (U8); 0 schaltet den Prognosezweig aus
     * @return array{annual: array<string, int>, months: list<array<string, int|null>>}
     */
    public function monthlyResults(
        int $year,
        string $mode,
        array $annual,
        array $months,
        int $forecastGrossProfitCents = 0,
    ): array {
        EaYear::assert($year);
        $mode = $this->normaliseMode($mode);

        $tax = (int) ($annual['tax_cents'] ?? 0);
        $employmentTax = (int) ($annual['employment_tax_cents'] ?? 0);
        $businessTax = (int) ($annual['business_tax_cents'] ?? 0);
        $rentalTax = (int) ($annual['rental_tax_cents'] ?? 0);
        $sv = (int) ($annual['sv_cents'] ?? 0);
        $minimumSv = (int) ($annual['minimum_sv_cents'] ?? 0);

        $filled = [];

        foreach ($months as $month => $values) {
            if (! is_int($month) || $month < 1 || $month > 12 || ! is_array($values)) {
                continue;
            }

            if (! isset($values['gross_profit_cents']) || ! is_int($values['gross_profit_cents'])) {
                continue;
            }

            $minutes = $values['hours_minutes'] ?? 0;
            $filled[$month] = [
                'gross_profit_cents' => $values['gross_profit_cents'],
                'hours_minutes' => is_int($minutes) ? max(0, $minutes) : 0,
            ];
        }

        $profits = array_map(static fn (array $values): int => $values['gross_profit_cents'], $filled);
        $count = count($filled);
        $lossBasis = $profits === [] ? 0 : abs(min($profits)); // I14

        // EUE-126 (Ü!I15/K12): ue_prgn_gw wird auf die buchungsfreien Monate
        // verteilt. Ganzzahlige Cent, der Rest bleibt deterministisch im
        // ersten leeren Monat — die Summe der Prognose bleibt ue_prgn_gw.
        $forecastProfits = []; // Monat => I15

        if ($forecastGrossProfitCents > 0 && $count < 12) {
            $emptyMonths = [];

            for ($month = 1; $month <= 12; $month++) {
                if (! isset($filled[$month])) {
                    $emptyMonths[] = $month;
                }
            }

            $perEmptyMonth = intdiv($forecastGrossProfitCents, count($emptyMonths));
            $remainder = $forecastGrossProfitCents % count($emptyMonths);

            foreach ($emptyMonths as $index => $month) {
                $forecastProfits[$month] = $perEmptyMonth + ($index === 0 ? $remainder : 0);
            }
        }

        $weights = $profits; // Gewichte für I16/I13: echte und prognostizierte Monate

        foreach ($forecastProfits as $month => $profit) {
            $weights[$month] = $profit;
        }

        $basis = 0; // I16

        foreach ($weights as $weight) {
            $basis += $weight + $lossBasis;
        }

        $sockelMonths = $forecastProfits === [] ? $count : 12;

        if ($mode === self::MODE_RENTAL) {
            $divisor = array_sum($weights) + $lossBasis * 12;
            $distributable = $tax - $employmentTax; // U23 − U27
            $target = $distributable;
        } else {
            $divisor = $basis;
            $distributable = $businessTax + $rentalTax + $sv - $minimumSv * $sockelMonths; // I13
            $target = $distributable + $minimumSv * $sockelMonths; // = Jahresbelastung
        }

        $rows = [];
        $allocated = 0;
        $lastAllocatedIndex = null;

        for ($month = 1; $month <= 12; $month++) {
            $values = $filled[$month] ?? null;
            $forecastProfit = $forecastProfits[$month] ?? null;

            if ($values === null && $forecastProfit === null) {
                $rows[] = [
                    'month' => $month,
                    'gross_profit_cents' => null,
                    'forecast_gross_profit_cents' => null,
                    'hours_minutes' => null,
                    'est_sv_cents' => null,
                    'net_profit_cents' => null,
                    'net_per_hour_cents' => null,
                    'basis_cents' => null,
                    'loss_basis_cents' => null,
                    'minimum_sv_cents' => null,
                ];

                continue;
            }

            // Gebuchte Monate behalten ihren Gewinn; Prognosemonate rechnen
            // mit I15, bleiben aber bei `gross_profit_cents` leer (Ü!G12).
            $weight = $values['gross_profit_cents'] ?? $forecastProfit;
            $minutes = $values['hours_minutes'] ?? 0;
            $share = $divisor === 0
                ? null
                : Money::roundCents(bcdiv(
                    bcmul((string) ($weight + $lossBasis), (string) $distributable, 8),
                    (string) $divisor,
                    8,
                ));
            $estSv = $share === null ? null : $share + ($mode === self::MODE_RENTAL ? 0 : $minimumSv);
            $net = $estSv === null ? null : $weight - $estSv;
            $perHour = ($net !== null && $minutes > 0)
                ? Money::roundCents(bcdiv(bcmul((string) $net, '60'), (string) $minutes, 8))
                : null;

            $rows[] = [
                'month' => $month,
                'gross_profit_cents' => $values['gross_profit_cents'] ?? null,
                'forecast_gross_profit_cents' => $forecastProfit,
                'hours_minutes' => $values === null ? null : $values['hours_minutes'],
                'est_sv_cents' => $estSv,
                'net_profit_cents' => $net,
                'net_per_hour_cents' => $perHour,
                'basis_cents' => $basis > 0 ? $basis : null,
                'loss_basis_cents' => $lossBasis,
                'minimum_sv_cents' => $minimumSv,
            ];

            if ($estSv !== null) {
                $allocated += $estSv;
                $lastAllocatedIndex = array_key_last($rows);
            }
        }

        // Das kaufmännische Runden der Monatsanteile kann einen Rest lassen;
        // er geht einmalig an den letzten Monat mit einer Belastung. Die
        // Jahresbelastung bleibt damit exakt die Summe der Monatswerte.
        if ($lastAllocatedIndex !== null && $allocated !== $target) {
            $row = &$rows[$lastAllocatedIndex];
            $row['est_sv_cents'] += $target - $allocated;
            $row['net_profit_cents'] = ($row['gross_profit_cents'] ?? $row['forecast_gross_profit_cents'])
                - $row['est_sv_cents'];
            $row['net_per_hour_cents'] = ($row['hours_minutes'] ?? 0) > 0
                ? Money::roundCents(bcdiv(
                    bcmul((string) $row['net_profit_cents'], '60'),
                    (string) $row['hours_minutes'],
                    8,
                ))
                : null;
            unset($row);

            $allocated = $target;
        }

        return [
            'annual' => [
                'year' => $year,
                'mode' => $mode,
                'tax_cents' => $tax,
                'employment_tax_cents' => $employmentTax,
                'business_tax_cents' => $businessTax,
                'rental_tax_cents' => $rentalTax,
                'sv_cents' => $sv,
                'minimum_sv_cents' => $minimumSv,
                'burden_cents' => $businessTax + $rentalTax + $sv,
                'distributable_cents' => $distributable,
                'loss_basis_cents' => $lossBasis,
                'allocation_basis_cents' => $basis,
                'allocated_cents' => $allocated,
                'months_with_data' => $count,
                'forecast_gross_profit_cents' => $forecastGrossProfitCents,
                'months_with_forecast' => count($forecastProfits),
            ],
            'months' => $rows,
        ];
    }
}
