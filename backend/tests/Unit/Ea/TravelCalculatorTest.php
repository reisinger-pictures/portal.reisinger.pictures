<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\TravelCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\ReferenceTables;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

/**
 * EAR · Reisen und Fahrtkosten (EUE-062 … EUE-081).
 */
class TravelCalculatorTest extends TestCase
{
    private TravelCalculator $calculator;

    protected function setUp(): void
    {
        parent::setUp();
        $tables = ReferenceTables::load();
        $this->calculator = new TravelCalculator(new RuleValues, $tables->travel());
    }

    public function test_km_rates_come_from_the_pinned_catalogue(): void
    {
        // EUE-062/063/064
        $this->assertSame(50, $this->calculator->kilometreRateCents('PKW'));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Motorrad'));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Fahrrad'));
    }

    public function test_passenger_surcharge_and_limit(): void
    {
        // EUE-062/066: 50 + 3 × 15 Cent je Kilometer, höchstens 6 Mitfahrer.
        $this->assertSame(9500, $this->calculator->kilometreAllowanceCents('PKW', 100, 3));
        $this->assertSame(6, $this->calculator->maximumPassengers('PKW'));
        $this->assertSame(0, $this->calculator->maximumPassengers('Fahrrad'));

        $this->expectException(InvalidArgumentException::class);
        $this->calculator->kilometreAllowanceCents('PKW', 100, 7);
    }

    public function test_vehicle_and_bicycle_quotas(): void
    {
        // EUE-065
        $this->assertSame(30000, $this->calculator->kilometreQuota('PKW'));
        $this->assertSame(30000, $this->calculator->kilometreQuota('Motorrad'));
        $this->assertSame(3000, $this->calculator->kilometreQuota('Fahrrad'));
    }

    public function test_km_allowance_is_capped_at_the_annual_quota(): void
    {
        // EUE-065 (Regression): ohne Kappe lieferte 40.000 km beim PKW
        // 2.000.000 ct statt der zulässigen 30.000 × 50 = 1.500.000 ct.
        $this->assertSame(1500000, $this->calculator->kilometreAllowanceCents('PKW', 40000));
        $this->assertSame(75000, $this->calculator->kilometreAllowanceCents('Fahrrad', 40000));

        // Unterhalb des Kontingents bleibt das Ergebnis unberührt.
        $this->assertSame(5000, $this->calculator->kilometreAllowanceCents('PKW', 100));

        // Die Kappe wirkt auch im betrieblichen Gesamtpfad (EUE-081).
        $costs = $this->calculator->businessTravelCostsCents('PKW', 40000, 0, 'Österreich', 1, 0, true, 100);
        // 1.500.000 (Kilometergeld gekappt) + 3.000 Tagesgeld + 1.700 Nächtigung.
        $this->assertSame(1504700, $costs);
    }

    public function test_distance_accepts_readings_or_distance_but_never_both(): void
    {
        // EUE-067
        $this->assertSame(120, $this->calculator->distance(1000, 1120, null));
        $this->assertSame(85, $this->calculator->distance(null, null, 85));

        $this->expectException(InvalidArgumentException::class);
        $this->calculator->distance(1000, 1120, 85);
    }

    public function test_meal_deduction_domestic_and_abroad(): void
    {
        // EUE-068: Inland halbe/keine Pauschale, Ausland volle/ein Drittel.
        $this->assertSame(3000, $this->calculator->perDiemCents(3000, 0, true));
        $this->assertSame(1500, $this->calculator->perDiemCents(3000, 1, true));
        $this->assertSame(0, $this->calculator->perDiemCents(3000, 2, true));
        $this->assertSame(3000, $this->calculator->perDiemCents(3000, 1, false));
        $this->assertSame(1000, $this->calculator->perDiemCents(3000, 2, false));
    }

    public function test_domestic_classification_is_normalized(): void
    {
        // EUE-068/069: abweichende Schreibweise und Groß-/Kleinschreibung
        // dürfen die Inlandspauschale und den Mahlzeitenabzug nicht ändern.
        $canonical = $this->calculator->dailyAllowancesCents('Österreich', 2, 1, true);
        $canonicalWithoutReceipt = $this->calculator->dailyAllowancesCents('Österreich', 2, 1, false);
        $canonicalTwoMeals = $this->calculator->dailyAllowancesCents('Österreich', 2, 2, true);

        $this->assertSame(3000, $canonical['day_cents']);
        $this->assertSame(3400, $canonical['night_cents']);
        $this->assertNull($canonical['status']);
        $this->assertSame(900, $canonicalWithoutReceipt['night_cents']);
        $this->assertSame(0, $canonicalTwoMeals['day_cents']);

        foreach ([' ÖSTERREICH ', 'österreich'] as $country) {
            $this->assertSame($canonical, $this->calculator->dailyAllowancesCents($country, 2, 1, true), $country);
            $this->assertSame(
                $canonicalWithoutReceipt,
                $this->calculator->dailyAllowancesCents($country, 2, 1, false),
                $country,
            );
            $this->assertSame($canonicalTwoMeals, $this->calculator->dailyAllowancesCents($country, 2, 2, true), $country);
        }
    }

    public function test_five_and_fifteen_day_rule_stops_day_and_night_money(): void
    {
        // EUE-070 / #142: 5 Zwölftel Tagesgeld, höchstens 15 Nächte.
        $short = $this->calculator->dailyAllowancesCents('Österreich', 3, 0, true);
        $long = $this->calculator->dailyAllowancesCents('Österreich', 20, 0, true);

        $this->assertSame(9000, $short['day_cents']);
        $this->assertSame(5100, $short['night_cents']);
        $this->assertNull($short['status']);
        $this->assertSame(15000, $long['day_cents']);
        $this->assertSame(25500, $long['night_cents']);
        $this->assertSame('5/15-TAGE-REGEL erreicht', $long['status']);
    }

    public function test_allowances_cap_at_exactly_five_days_and_fifteen_nights(): void
    {
        // EUE-070 / FR!AL3 (5 Zwölftel), AP3/AP4 (5 bzw. 15 Nächte) — die
        // Grenzen sind 5 und 15, nicht Grenze−1.
        $cases = [
            [5, 15000, 8500, null],
            [6, 15000, 10200, '5/15-TAGE-REGEL erreicht'],
            [15, 15000, 25500, '5/15-TAGE-REGEL erreicht'],
            [16, 15000, 25500, '5/15-TAGE-REGEL erreicht'],
        ];

        foreach ($cases as [$days, $dayCents, $nightCents, $status]) {
            $result = $this->calculator->dailyAllowancesCents('Österreich', $days, 0, true);

            $this->assertSame($dayCents, $result['day_cents'], "Tagesgeld bei {$days} Tagen");
            $this->assertSame($nightCents, $result['night_cents'], "Nächtigung bei {$days} Nächten");
            $this->assertSame($status, $result['status'], "Status bei {$days} Tagen");
        }
    }

    public function test_nights_run_out_after_fifteen_minus_previously_booked_nights(): void
    {
        // EUE-070 / FR!AP3/AP4: zehn bereits verbuchte Nächte lassen genau
        // fünf weitere zu; eine sechste Nacht wird nicht mehr bezahlt.
        $five = $this->calculator->dailyAllowancesCents('Österreich', 5, 0, true, 2026, 10);
        $six = $this->calculator->dailyAllowancesCents('Österreich', 6, 0, true, 2026, 10);

        $this->assertSame(8500, $five['night_cents']);
        $this->assertNull($five['status']);
        $this->assertSame(8500, $six['night_cents']);
        $this->assertSame('5/15-TAGE-REGEL erreicht', $six['status']);

        $exhausted = $this->calculator->dailyAllowancesCents('Österreich', 3, 0, true, 2026, 15);
        $this->assertSame(0, $exhausted['night_cents']);
        $this->assertSame('5/15-TAGE-REGEL erreicht', $exhausted['status']);
    }

    public function test_split_uses_business_units_only_and_keeps_every_day_and_night(): void
    {
        // Issue #285: 10 Tage, 6 Nächte, 4 Geschäftstage und 5 Geschäftsnächte.
        $split = $this->calculator->travelSplitCents('Österreich', 10, 6, 4, 5, 0, true);

        $this->assertCount(10, $split['day_plan']);
        $this->assertCount(6, $split['night_plan']);
        $this->assertSame(12000, $split['day_cents']);
        $this->assertSame(8500, $split['night_cents']);
        $this->assertSame(12000, $split['business_day_cents']);
        $this->assertSame(8500, $split['business_night_cents']);

        $this->assertTrue($split['day_plan'][3]['business']);
        $this->assertSame(3000, $split['day_plan'][3]['cents']);
        $this->assertFalse($split['day_plan'][4]['business']);
        $this->assertSame(0, $split['day_plan'][4]['cents']);
        $this->assertSame('Privat – kein Abzug', $split['day_plan'][4]['reason']);
        $this->assertTrue($split['night_plan'][4]['business']);
        $this->assertFalse($split['night_plan'][5]['business']);
        $this->assertSame('Privat – kein Abzug', $split['night_plan'][5]['reason']);
    }

    public function test_split_cap_counts_business_nights_with_ten_already_booked(): void
    {
        // Der geparkte Test aus #241: zehn verbuchte Nächte lassen fünf frei;
        // private Nächte verbrauchen kein Budget.
        $split = $this->calculator->travelSplitCents('Österreich', 10, 6, 6, 6, 0, true, 2026, 10);

        $this->assertSame(5, $split['remaining_nights']);
        $this->assertSame(1, $split['night_capped_nights']);
        $this->assertSame(8500, $split['night_cents']);
        $this->assertSame(0, $split['night_plan'][5]['cents']);
        $this->assertSame('Nicht vergütet (15-Nächte-Regel)', $split['night_plan'][5]['reason']);

        $private = $this->calculator->travelSplitCents('Österreich', 10, 10, 6, 6, 0, true, 2026, 10);

        $this->assertSame(8500, $private['night_cents']);
        $this->assertSame(8500, array_sum(array_column(
            array_filter($private['night_plan'], static fn (array $row): bool => $row['business']),
            'cents',
        )));
    }

    public function test_split_caps_the_five_day_allowance_at_business_days_only(): void
    {
        $split = $this->calculator->travelSplitCents('Österreich', 7, 6, 6, 6, 1, true);

        $this->assertSame(7500, $split['day_cents']);
        $this->assertSame(7500, array_sum(array_column($split['day_plan'], 'cents')));
        $this->assertSame('Nicht vergütet (5-Tage-Regel)', $split['day_plan'][5]['reason']);
        $this->assertSame('Privat – kein Abzug', $split['day_plan'][6]['reason']);
    }

    public function test_split_applies_itemised_actual_costs_only_in_the_entered_night(): void
    {
        $split = $this->calculator->travelSplitCents('Österreich', 4, 3, 3, 3, 0, true, 2026, 0, false, [5000, null, 2500]);

        $this->assertSame(5000, $split['night_plan'][0]['actual_cents']);
        $this->assertNull($split['night_plan'][1]['actual_cents']);
        $this->assertSame(2500, $split['night_plan'][2]['actual_cents']);
        $this->assertSame(5000, $split['night_plan'][0]['cents']);
        $this->assertSame(1700, $split['night_plan'][1]['cents']);
        $this->assertSame(2500, $split['night_plan'][2]['cents']);
        $this->assertSame(9200, $split['night_cents']);
        $this->assertSame(9200, $split['business_night_cents']);
    }

    public function test_split_private_units_and_actual_costs_are_cent_exact(): void
    {
        $split = $this->calculator->travelSplitCents('Österreich', 5, 4, 0, 0, 0, true, 2026, 0, false, [999, 888, 777, 666]);

        $this->assertSame(0, $split['day_cents']);
        $this->assertSame(0, $split['night_cents']);
        $this->assertSame(0, $split['business_day_cents']);
        $this->assertSame(0, $split['business_night_cents']);

        foreach ($split['day_plan'] as $row) {
            $this->assertSame('Privat – kein Abzug', $row['reason']);
        }

        foreach ($split['night_plan'] as $row) {
            $this->assertNull($row['actual_cents']);
            $this->assertSame('Privat – kein Abzug', $row['reason']);
        }

        $this->assertSame(0, $this->calculator->businessShareFromCents(0, 0));
        $this->assertSame(100, $this->calculator->businessShareFromCents(5000, 5000));
        $this->assertSame(50, $this->calculator->businessShareFromCents(2500, 5000));
    }

    public function test_split_day_rows_sum_to_the_total_after_a_rounding_remainder(): void
    {
        foreach (['Österreich', 'Deutschland'] as $country) {
            foreach ([0, 1, 2] as $meals) {
                $split = $this->calculator->travelSplitCents($country, 6, 5, 6, 5, $meals, true);
                $this->assertSame(
                    $split['day_cents'],
                    array_sum(array_column($split['day_plan'], 'cents')),
                    $country.' with '.$meals.' meals',
                );
            }
        }
    }

    public function test_split_rejects_plausible_but_invalid_unit_counts(): void
    {
        try {
            $this->calculator->travelSplitCents('Österreich', 2, 3, 1, 1, 0, true);
            $this->fail('Expected the nights to be rejected.');
        } catch (InvalidArgumentException $exception) {
            $this->assertStringContainsString('Nächte', $exception->getMessage());
        }

        $this->expectException(InvalidArgumentException::class);
        $this->calculator->travelSplitCents('Österreich', 2, 1, 1, 2, 0, true);
    }

    public function test_negative_booked_nights_are_rejected(): void
    {
        $this->expectException(InvalidArgumentException::class);
        $this->calculator->dailyAllowancesCents('Österreich', 2, 0, true, 2026, -1);
    }

    public function test_unknown_vehicle_has_no_kilometre_rate(): void
    {
        // EUE-011: ohne Zuordnung bleibt das Transportmittel ohne Kilometersatz.
        $this->assertTrue($this->calculator->hasKilometreRate('Privatauto'));
        $this->assertFalse($this->calculator->hasKilometreRate('Raumschiff'));
        $this->assertSame(0, $this->calculator->kilometreRateCents('Raumschiff'));
        $this->assertSame(0, $this->calculator->kilometreAllowanceCents('Raumschiff', 120));
        $this->assertSame(0, $this->calculator->passengerSurchargeCents('Raumschiff'));

        // Die Kategorie "Andere" (z. B. Flug) hat ebenfalls keinen Satz; Tag
        // und Nächtigung bleiben davon unberührt.
        $this->assertSame(0, $this->calculator->kilometreAllowanceCents('Flug', 500));
        $this->assertSame(
            4700,
            $this->calculator->businessTravelCostsCents('Raumschiff', 120, 0, 'Österreich', 1, 0, true, 100),
        );
    }

    public function test_night_without_receipt_uses_the_flat_rate(): void
    {
        // EUE-069
        $domestic = $this->calculator->dailyAllowancesCents('Österreich', 2, 0, false);
        $abroad = $this->calculator->dailyAllowancesCents('Deutschland', 2, 0, false);

        $this->assertSame(900, $domestic['night_cents']);
        $this->assertSame(1170, $abroad['night_cents']);
    }

    public function test_business_share_rounds_below_ten_to_zero_and_from_ninety_to_hundred(): void
    {
        // EUE-072 / #30: exakt 50/55/100 und 1/3 → 33 % → 35 % im Raster.
        $this->assertSame(0, $this->calculator->businessSharePercent(5, 100));
        $this->assertSame(100, $this->calculator->businessSharePercent(90, 100));
        $this->assertSame(50, $this->calculator->businessSharePercent(50, 100));
        $this->assertSame(55, $this->calculator->businessSharePercent(55, 100));
        $this->assertSame(100, $this->calculator->businessSharePercent(100, 100));
        $this->assertSame(35, $this->calculator->businessSharePercent(1, 3));
        $this->assertSame(50, $this->calculator->businessSharePercent(52, 100));

        // Regression: die Grenzen gelten für das exakte Verhältnis, nicht für
        // das bereits gerundete Prozent (9,6 % → 0 statt 10; 89,6 % → 90).
        $this->assertSame(0, $this->calculator->businessSharePercent(96, 1000));
        $this->assertSame(90, $this->calculator->businessSharePercent(896, 1000));
    }

    public function test_outbound_return_stops_day_money_and_applies_the_share_to_night_money(): void
    {
        // EUE-071: Hin-/Rückfahrt ohne Tagesgeld, Nächtigung bleibt; EUE-072:
        // der Anteil wirkt auf Fahrt und Nächtigung (6.000 + 3.400 ct × 55 %).
        $daily = $this->calculator->dailyAllowancesCents('Österreich', 2, 0, true, 2026, 0, true);

        $this->assertSame(0, $daily['day_cents']);
        $this->assertSame(3400, $daily['night_cents']);
        $this->assertSame('Hin-/Rückfahrt: kein Tagesgeld', $daily['status']);

        $this->assertSame(5170, $this->calculator->businessTravelCostsCents(
            'PKW', 120, 0, 'Österreich', 2, 0, true, 55, 2026, null, true,
        ));
    }

    public function test_travel_leg_uses_time_and_distance_limits(): void
    {
        // EUE-071: Hin-/Rückfahrt ab 3 Stunden und Mindestentfernung
        // (50 km Einzelzeile, 25 km verkettet). Die Bedingung war invertiert.
        $this->assertTrue($this->calculator->isTravelLeg(240, 50, false));
        $this->assertFalse($this->calculator->isTravelLeg(60, 50, false));
        $this->assertTrue($this->calculator->isTravelLeg(240, 25, true));
        $this->assertFalse($this->calculator->isTravelLeg(240, 24, true));

        // AE3: auch die Stunden des Belegs erfüllen die Zeitgrenze.
        $this->assertTrue($this->calculator->isTravelLeg(60, 50, false, 180));
    }

    public function test_km_rates_switch_at_the_2025_half_year_boundary(): void
    {
        // EUE-063/064: 30.06./01.07.2025 — 0,50 €/km vorher, 0,25 €/km danach.
        $this->assertSame(50, $this->calculator->kilometreRateCents('Motorrad', 2025, 6));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Motorrad', 2025, 7));
        $this->assertSame(50, $this->calculator->kilometreRateCents('Fahrrad', 2025, 6));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Fahrrad', 2025, 7));

        // Das API übermittelt keinen Monat: der Wert bleibt lesbar (kein HTTP 500).
        $this->assertSame(25, $this->calculator->kilometreRateCents('Motorrad', 2025));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Fahrrad', 2025));
        $this->assertSame(2500, $this->calculator->kilometreAllowanceCents('Motorrad', 100, 0, 2025));
    }

    public function test_km_rates_for_2024_and_2026_remain_stable(): void
    {
        // EUE-062/063/064
        $this->assertSame(42, $this->calculator->kilometreRateCents('PKW', 2024));
        $this->assertSame(24, $this->calculator->kilometreRateCents('Motorrad', 2024));
        $this->assertSame(38, $this->calculator->kilometreRateCents('Fahrrad', 2024));
        $this->assertSame(50, $this->calculator->kilometreRateCents('PKW', 2026));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Motorrad', 2026));
        $this->assertSame(25, $this->calculator->kilometreRateCents('Fahrrad', 2026));
    }

    public function test_business_travel_costs_apply_the_business_share(): void
    {
        // EUE-081: 100 km × 50 Cent + 2 × 3000 Cent Tagesgeld + 2 × 1700 Cent
        // Nächtigung = 14400 Cent; 50 % = 7200 Cent.
        $costs = $this->calculator->businessTravelCostsCents(
            'PKW', 100, 0, 'Österreich', 2, 0, true, 50,
        );

        $this->assertSame(7200, $costs);
    }

    public function test_actual_costs_replace_the_flat_components_and_carry_the_share(): void
    {
        // AUDIT-H4 / EUE-081: 25.000 ct Ist-Fahrt + 2 × 3.000 ct Tagesgeld +
        // 9.000 ct Ist-Nächtigung = 40.000 ct; 50 % = 20.000 ct. Die
        // Pauschalen für 100 km (5.000 ct) und 2 Nächte (3.400 ct) sind ersetzt.
        $this->assertSame(20000, $this->calculator->businessTravelCostsCents(
            'PKW', 100, 0, 'Österreich', 2, 0, true, 50, 2026, null, false, 25000, 9000,
        ));

        $this->expectException(InvalidArgumentException::class);
        $this->calculator->businessTravelCostsCents(
            'PKW', 100, 0, 'Österreich', 2, 0, true, 50, 2026, null, false, -1,
        );
    }

    public function test_working_days_follow_the_year_dependent_easter_formula(): void
    {
        // EUE-012/074: Ostermontag 2025 ist der 21.04.; die Ableitung über
        // die Osterformel wird in ReferenceTablesTest gegen das Artefakt geprüft.
        $this->assertSame(0, $this->calculator->workingDays('2025-04-21', '08:00', '2025-04-21', '17:00'));
        $this->assertSame(1, $this->calculator->workingDays('2025-04-22', '08:00', '2025-04-22', '17:00'));
    }

    public function test_working_days_use_the_pinned_holidays_and_the_half_day_rule(): void
    {
        // EUE-074 / FR!AV3: 2026-01-01 ist Donnerstag, aber gesetzlicher
        // Feiertag → null Werktage, obwohl die Zeitspanne einen Werktag deckt.
        $this->assertSame(0, $this->calculator->workingDays('2026-01-01', '08:00', '2026-01-01', '17:00'));

        // Fr 02.01. bis Mo 05.01. → Fr + Mo, das Wochenende zählt nicht.
        $this->assertSame(2, $this->calculator->workingDays('2026-01-02', '08:00', '2026-01-05', '17:00'));

        // Start nach 12:00 verschiebt auf den 14.05. (Feiertag), Ende bis 12:00
        // zieht auf denselben Tag zurück → null Werktage.
        $this->assertSame(0, $this->calculator->workingDays('2026-05-13', '13:00', '2026-05-15', '10:00'));

        // Do 24.12. + Fr 25.12. (Feiertag) + Sa 26.12. → nur der 24. zählt.
        $this->assertSame(1, $this->calculator->workingDays('2026-12-24', '09:00', '2026-12-26', '15:00'));

        // Ohne Enddatum gilt das Startdatum; 12:00 Uhr ist noch ganztägig.
        $this->assertSame(1, $this->calculator->workingDays('2026-05-07', '12:00'));
        $this->assertSame(0, $this->calculator->workingDays('2026-05-07', '12:01'));
    }

    public function test_working_days_reject_malformed_dates_and_times(): void
    {
        $this->expectException(InvalidArgumentException::class);
        $this->calculator->workingDays('07.05.2026', '08:00');
    }
}
