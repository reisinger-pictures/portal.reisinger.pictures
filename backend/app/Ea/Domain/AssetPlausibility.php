<?php

declare(strict_types=1);

namespace App\Ea\Domain;

use App\Ea\Reference\EaYear;
use App\Support\PersistedMoney;
use InvalidArgumentException;

/**
 * EAR · Plausibilitätsprüfung der Vorjahreswerte (EUE-056, EUE-057).
 *
 * Die erwarteten Werte kommen ausschließlich aus dem gepinnten
 * Abschreibungsplan der `DepreciationCalculator` — bei degressiver AfA aus
 * dem gewählten Plan (DEG-015), bei einer Nutzungseinlage aus dem D-130-Plan
 * bis zum Beleg der Nutzungseinlage-Verbrauch, sonst aus dem linearen Plan (EUE-049). Es gibt
 * keine zweite Formel und keine Nachrechnung mit Float-Geldwerten.
 *
 * EUE-056 vergleicht die Vorjahres-AfA mit der Toleranz aus dem gepinnten
 * Regelkatalog (`EUE-056 / Toleranz AfA`, 0,01 € = 1 Cent). EUE-057 prüft auf
 * überzählige Vorjahreswerte, fehlende Restbuchwerte und eine Abweichung des
 * Restbuchwerts. Die ODS rundet bei EUE-057 auf ganze Euro; das Portal tut
 * dasselbe über ganzzahlige Cent-Arithmetik (`intdiv(wert + 50, 100)`).
 *
 * Nach einem vollzogenen Methodenwechsel ist der gespeicherte Plan die einzige
 * gültige Basis (DEG-009/014): gebuchte Jahre werden nie umgeschrieben und
 * `switched_to_linear_at` ist der Zeitpunkt der Entscheidung, nicht das
 * Wechseljahr des Plans. Wie `EaAssetCarryOver` werden für solche Anlagen
 * keine Plausibilitätsvergleiche gegen einen rekonstruierten Plan gezogen —
 * ein solcher Vergleich würde degressive Historie gegen einen linearen Plan
 * melden und Fehlalarme erzeugen.
 *
 * Die Hinweise sind Antwortfelder, keine 422-Fehler: die ODS zeigt ein ⚠ an,
 * blockiert die Eingabe aber nicht.
 */
final class AssetPlausibility
{
    public function __construct(
        private readonly DepreciationCalculator $calculator,
        private readonly int $toleranceCents,
    ) {
        if ($toleranceCents < 0) {
            throw new InvalidArgumentException('Die AfA-Toleranz darf nicht negativ sein.');
        }
    }

    /**
     * @param  array{
     *     current_year: int,
     *     acquisition_year: int,
     *     acquisition_month: int,
     *     cost_cents: int,
     *     useful_life_years: int,
     *     method: string,
     *     switched: bool,
     *     nutzungseinlage?: bool,
     *     business_share_percent?: int,
     *     degressive_rate_per_10000: int,
     *     switch_year: int|null,
     *     years: list<array{year: int, depreciation_cents: int, book_value_cents: int|null, booked?: bool}>
     * }  $asset
     * @return list<array{code: string, text: string}>
     */
    public function warnings(array $asset): array
    {
        $currentYear = $asset['current_year'] ?? null;
        $acquisitionYear = $asset['acquisition_year'] ?? null;

        if (! is_int($currentYear) || ! is_int($acquisitionYear)) {
            throw new InvalidArgumentException('Plausibilität braucht ganzzahlige Jahre.');
        }

        // DEG-009/014: nach einem Wechsel ist der gespeicherte Plan maßgeblich.
        if (($asset['switched'] ?? false) === true) {
            return [];
        }

        $expected = $this->expectedPlan($asset);
        $warnings = [];
        $priorRows = [];

        foreach ($asset['years'] ?? [] as $row) {
            $year = $row['year'] ?? null;

            if (! is_int($year) || $year >= $currentYear) {
                continue;
            }

            // Vor dem ersten Buchungsjahr gibt es keine EA-Historie: Legacy-Zeilen
            // aus dem Anschaffungsdatum erzeugen keine Plausibilitätshinweise.
            if ($year < EaYear::BOOKING_FROM) {
                continue;
            }

            $priorRows[$year] = $row;

            // #464 redo MEDIUM A: booked years are immutable evidence (#348) —
            // a legacy booked balloon from before the plan change must not
            // warn against the new expected plan. Only open rows re-evaluate.
            if (($row['booked'] ?? false) === true) {
                continue;
            }

            $index = $year - $acquisitionYear;
            $expectedRow = $expected[$index] ?? null;

            if ($expectedRow === null) {
                continue;
            }

            $delta = (int) $row['depreciation_cents'] - (int) $expectedRow['depreciation_cents'];

            if (abs($delta) <= $this->toleranceCents) {
                continue;
            }

            $warnings[] = [
                'code' => 'EUE-056',
                'text' => sprintf(
                    '⚠ Abschreibung %d passt nicht zum erwarteten Plan (erwartet: %s, tatsächlich: %s).',
                    $year,
                    PersistedMoney::formatEuroCents((int) $expectedRow['depreciation_cents']),
                    PersistedMoney::formatEuroCents((int) $row['depreciation_cents']),
                ),
            ];
        }

        $priorYear = $currentYear - 1;

        // EUE-057: im ersten Buchungsjahr gibt es keinen Vorjahres-Restbuchwert.
        if ($priorYear < EaYear::BOOKING_FROM) {
            return $warnings;
        }

        $stored = $priorRows[$priorYear] ?? null;
        $expectedRow = $expected[$priorYear - $acquisitionYear] ?? null;

        // EUE-057: im Anschaffungsjahr darf keine Vorjahres-AfA stehen.
        if ($acquisitionYear === $currentYear) {
            foreach ($priorRows as $row) {
                if (($row['booked'] ?? false) === true) {
                    continue;
                }
                if ((int) $row['depreciation_cents'] > 0) {
                    $warnings[] = [
                        'code' => 'EUE-057',
                        'text' => sprintf('⚠ Abschreibung %d entfernen.', $priorYear),
                    ];
                    break;
                }
            }

            return $warnings;
        }

        if ($acquisitionYear > $currentYear) {
            return $warnings;
        }

        // #464 redo MEDIUM A: a booked prior-year row is immutable evidence —
        // neither its missing book value nor a mismatch warns.
        if ($stored !== null && (($stored['booked'] ?? false) === true)) {
            return $warnings;
        }

        // EUE-050 erlaubt keinen Restbuchwert unter 1 Cent; 0 ist im Portal
        // das Äquivalent zur leeren ODS-Zelle Q3. D-130 beendet eine
        // Nutzungseinlage dagegen ausdrücklich bei 0 ct — dort ist 0 ein
        // gültiger, vollständig abgeschriebener Planwert.
        $nutzungseinlage = ($asset['nutzungseinlage'] ?? false) === true;
        $bookValue = $stored['book_value_cents'] ?? null;
        if ($stored === null || $bookValue === null || (int) $bookValue < 0
            || (! $nutzungseinlage && (int) $bookValue <= 0)) {
            $warnings[] = [
                'code' => 'EUE-057',
                'text' => sprintf('⚠ Restbuchwert %d fehlt.', $priorYear),
            ];

            return $warnings;
        }

        if ($expectedRow === null) {
            return $warnings;
        }

        $expectedWholeEuro = self::wholeEuro((int) $expectedRow['book_value_cents']);
        $storedWholeEuro = self::wholeEuro((int) $stored['book_value_cents']);

        if ($expectedWholeEuro !== $storedWholeEuro) {
            $warnings[] = [
                'code' => 'EUE-057',
                'text' => sprintf(
                    '⚠ Restbuchwert %d stimmt nicht (Differenz: %s).',
                    $priorYear,
                    PersistedMoney::formatEuroCents(abs((int) $stored['book_value_cents'] - (int) $expectedRow['book_value_cents'])),
                ),
            ];
        }

        return $warnings;
    }

    /**
     * @param  array{cost_cents: int, useful_life_years: int, acquisition_month: int, method: string, nutzungseinlage?: bool, business_share_percent?: int, degressive_rate_per_10000: int, switch_year: int|null}  $asset
     * @return list<array{year: int, method: string, depreciation_cents: int, book_value_cents: int}>
     */
    private function expectedPlan(array $asset): array
    {
        $cost = (int) $asset['cost_cents'];
        $life = (int) $asset['useful_life_years'];
        $month = (int) $asset['acquisition_month'];
        $rate = (int) $asset['degressive_rate_per_10000'];
        $switchYear = $asset['switch_year'] ?? null;

        if (($asset['nutzungseinlage'] ?? false) === true) {
            // D-130: eine Nutzungseinlage wird bis zum Verbrauch der Belege der Nutzungseinlage
            // geplant; ihr Buchwert ist `Kosten - kumulierter Beleg der Nutzungseinlage`. Der
            // Vergleich gegen den linearen Festplan ergäbe sonst Fehlalarme.
            $share = (int) ($asset['business_share_percent'] ?? 0);

            return $share > 0
                ? $this->calculator->linearPlanUntilConsumed($cost, $life, $month, $share)
                : $this->calculator->linearPlan($cost, $life, $month);
        }

        if ($asset['method'] === DepreciationCalculator::METHOD_DEGRESSIVE && $rate > 0) {
            return $this->calculator->degressivePlan($cost, $life, $rate, $month, $switchYear);
        }

        return $this->calculator->linearPlan($cost, $life, $month);
    }

    private static function wholeEuro(int $cents): int
    {
        return intdiv($cents + 50, 100);
    }
}
