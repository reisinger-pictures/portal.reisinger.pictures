<?php

namespace Tests\Unit\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use PHPUnit\Framework\TestCase;

/**
 * EAR · Anlagen und AfA (EUE-049 … EUE-061, DEG-001 … DEG-015).
 *
 * Die Erwartungswerte sind die im gepinnten DEG-Artefakt nachgerechneten
 * Beträge. Geprüft werden lineare AfA, Halbjahresregel, Erinnerungswert,
 * GWG-Grenze, Satzgrenzen und der einmalige Wechsel zur linearen AfA.
 */
class DepreciationCalculatorTest extends TestCase
{
    private DepreciationCalculator $calculator;

    protected function setUp(): void
    {
        parent::setUp();
        $this->calculator = new DepreciationCalculator(new RuleValues);
    }

    public function test_limits_come_from_the_rule_catalogue(): void
    {
        $this->assertSame(100000, $this->calculator->lowValueLimitCents());
        $this->assertSame(50, $this->calculator->minimumBusinessSharePercent());
        $this->assertSame(2, $this->calculator->usefulLifeMinimum());
        $this->assertSame(99, $this->calculator->usefulLifeMaximum());
    }

    public function test_low_value_asset_boundary(): void
    {
        // assets-requirements.md §3: "unter 1.000 €"; genau 1.000 € löst keinen Hinweis aus.
        $this->assertTrue($this->calculator->isLowValueAsset(99999));
        $this->assertFalse($this->calculator->isLowValueAsset(100000));
        $this->assertFalse($this->calculator->isLowValueAsset(100001));
        $this->assertFalse($this->calculator->isLowValueAsset(0));
    }

    public function test_business_share_requires_fifty_to_hundred_percent_in_five_percent_steps(): void
    {
        $this->assertTrue($this->calculator->isBusinessShareValid(50));
        $this->assertTrue($this->calculator->isBusinessShareValid(100));
        $this->assertFalse($this->calculator->isBusinessShareValid(45));
        $this->assertFalse($this->calculator->isBusinessShareValid(53));
        $this->assertFalse($this->calculator->isBusinessShareValid(110));
    }

    public function test_linear_afa_and_half_year_rule(): void
    {
        $this->assertSame(200000, $this->calculator->linearAnnualCents(2000000, 10, 3));
        $this->assertSame(100000, $this->calculator->linearAnnualCents(2000000, 10, 7));
        $this->assertSame(0, $this->calculator->linearAnnualCents(2000000, 0, 3));
    }

    /**
     * EUE-049/EUE-050: 240.000 ct auf drei Jahre, Anschaffung im Juli. Die
     * Halbjahresregel halbiert die erste Jahresrate (80.000 → 40.000 ct), das
     * zweite Jahr trägt die volle Rate, das letzte schreibt bis auf den
     * Erinnerungswert von 1 ct ab (120.000 - 119.999).
     */
    public function test_linear_plan_pins_half_year_and_residual(): void
    {
        $plan = $this->calculator->linearPlan(240000, 3, 7);

        $this->assertSame([
            ['year' => 1, 'method' => 'linear', 'depreciation_cents' => 40000, 'book_value_cents' => 200000],
            ['year' => 2, 'method' => 'linear', 'depreciation_cents' => 80000, 'book_value_cents' => 120000],
            ['year' => 3, 'method' => 'linear', 'depreciation_cents' => 119999, 'book_value_cents' => 1],
        ], $plan);
    }

    /**
     * D-130: die Nutzungsdauer bestimmt nur die Jahresrate. 300.000 ct / 3
     * Jahre / 10 % betrieblich → 100.000 ct AfA, 10.000 ct Beleg der Nutzungseinlage je
     * Jahr und 30 Jahre bis die Belege der Nutzungseinlage die Kosten erreicht haben.
     */
    public function test_until_consumed_plan_applies_the_business_share(): void
    {
        $plan = $this->calculator->linearPlanUntilConsumed(300000, 3, 1, 10);

        $this->assertCount(30, $plan);
        $this->assertSame([
            'year' => 1,
            'method' => 'linear',
            'depreciation_cents' => 100000,
            'book_value_cents' => 290000,
            'nutzungseinlage_beleg_cents' => 10000,
        ], $plan[0]);
        foreach (array_slice($plan, 0, 29) as $row) {
            $this->assertSame(100000, $row['depreciation_cents']);
            $this->assertSame(10000, $row['nutzungseinlage_beleg_cents']);
        }
        $this->assertSame(30, $plan[29]['year']);
        // Die regelmäßige Rate trifft den Rest exakt; sie bleibt ungekappt.
        $this->assertSame(100000, $plan[29]['depreciation_cents']);
        $this->assertSame(10000, $plan[29]['nutzungseinlage_beleg_cents']);
        $this->assertSame(0, $plan[29]['book_value_cents']);
        $this->assertSame(300000, array_sum(array_column($plan, 'nutzungseinlage_beleg_cents')));
    }

    /** D-130: Julikauf halbiert nur das erste Jahr; 31 Zeilen, erster EB 5.000 ct. */
    public function test_until_consumed_plan_halves_only_the_first_year(): void
    {
        $plan = $this->calculator->linearPlanUntilConsumed(300000, 3, 7, 10);

        $this->assertCount(31, $plan);
        $this->assertSame(50000, $plan[0]['depreciation_cents']);
        $this->assertSame(5000, $plan[0]['nutzungseinlage_beleg_cents']);
        $this->assertSame(100000, $plan[1]['depreciation_cents']);
        $this->assertSame(10000, $plan[1]['nutzungseinlage_beleg_cents']);
        $last = $plan[30];
        $this->assertSame(31, $last['year']);
        // Nur 5.000 ct Rest, die 10.000 ct Rate würde überschießen: kleinste
        // ganze Cent-AfA mit 10 % = 5.000 ct ist 49.995 ct.
        $this->assertSame(49995, $last['depreciation_cents']);
        $this->assertSame(5000, $last['nutzungseinlage_beleg_cents']);
        $this->assertSame(0, $last['book_value_cents']);
        $this->assertSame(300000, array_sum(array_column($plan, 'nutzungseinlage_beleg_cents')));
    }

    /**
     * D-130/#284: nach vier gebuchten Jahren à 2.991 ct (Opening 11.964 ct)
     * bleibt von 29.912 ct ein Rest, den die letzte Zeile exakt ausschöpft.
     */
    public function test_until_consumed_plan_uses_opening_nutzungseinlage_beleg_and_caps_the_last_row(): void
    {
        $plan = $this->calculator->linearPlanUntilConsumed(29912, 3, 1, 30, 5, 11964);

        $this->assertSame([5, 6, 7, 8, 9, 10, 11], array_column($plan, 'year'));
        $this->assertSame([2991, 2991, 2991, 2991, 2991, 2991, 2], array_column($plan, 'nutzungseinlage_beleg_cents'));
        $this->assertSame([9971, 9971, 9971, 9971, 9971, 9971, 5], array_column($plan, 'depreciation_cents'));
        $this->assertSame([14957, 11966, 8975, 5984, 2993, 2, 0], array_column($plan, 'book_value_cents'));
        $this->assertSame(29912, 11964 + array_sum(array_column($plan, 'nutzungseinlage_beleg_cents')));
    }

    /** D-130: auch 3 ct über 3 Jahre / 50 % schreiben drei 1-ct-Belege der Nutzungseinlage. */
    public function test_until_consumed_plan_can_end_at_zero(): void
    {
        $this->assertSame([
            ['year' => 1, 'method' => 'linear', 'depreciation_cents' => 1, 'book_value_cents' => 2, 'nutzungseinlage_beleg_cents' => 1],
            ['year' => 2, 'method' => 'linear', 'depreciation_cents' => 1, 'book_value_cents' => 1, 'nutzungseinlage_beleg_cents' => 1],
            ['year' => 3, 'method' => 'linear', 'depreciation_cents' => 1, 'book_value_cents' => 0, 'nutzungseinlage_beleg_cents' => 1],
        ], $this->calculator->linearPlanUntilConsumed(3, 3, 1, 50));
    }

    /** D-130: ohne Betriebsanteil gibt es keinen Beleg der Nutzungseinlage und keinen endlosen Plan. */
    public function test_zero_share_returns_a_finite_fixed_plan_without_nutzungseinlage_beleg(): void
    {
        $plan = $this->calculator->linearPlanUntilConsumed(240000, 3, 7, 0);

        $this->assertSame($this->calculator->linearPlan(240000, 3, 7), $plan);
        foreach ($plan as $row) {
            $this->assertArrayNotHasKey('nutzungseinlage_beleg_cents', $row);
        }
    }

    /**
     * D-130: die Fail-closed-Grenze folgt dem gerundeten Jahres-Beleg der Nutzungseinlage.
     * Kaufmännische Rundung und die Halbjahresregel dürfen einen langsamen
     * Plan nicht vor dem Kostenverbrauch abschneiden.
     */
    public function test_long_horizon_reaches_zero_despite_rounded_annual_nutzungseinlage_beleg(): void
    {
        foreach ([[24, 483], [99, 1995]] as [$life, $expectedYears]) {
            $plan = $this->calculator->linearPlanUntilConsumed(29912, $life, 1, 5);

            $this->assertCount($expectedYears, $plan);
            $this->assertSame(29912, array_sum(array_column($plan, 'nutzungseinlage_beleg_cents')));
            $this->assertSame(0, $plan[array_key_last($plan)]['book_value_cents']);
        }
    }

    /** D-130: eine auf 0 ct gerundete Halbjahresrate beendet den Plan nicht. */
    public function test_zero_first_year_nutzungseinlage_beleg_is_skipped_not_terminal(): void
    {
        $plan = $this->calculator->linearPlanUntilConsumed(1000, 99, 7, 5);

        $this->assertSame(2, $plan[0]['year']);
        $this->assertCount(1000, $plan);
        $this->assertSame(1000, array_sum(array_column($plan, 'nutzungseinlage_beleg_cents')));
        $this->assertSame(0, $plan[array_key_last($plan)]['book_value_cents']);
    }

    /** D-130: kleinste ganze Cent-AfA, die einen gegebenen Beleg der Nutzungseinlage erzeugt. */
    public function test_depreciation_for_nutzungseinlage_beleg_cents_is_the_smallest_solution(): void
    {
        $this->assertSame(5, $this->calculator->depreciationForNutzungseinlageBelegCents(2, 30));
        $this->assertSame(99995, $this->calculator->depreciationForNutzungseinlageBelegCents(10000, 10));
        $this->assertSame(0, $this->calculator->depreciationForNutzungseinlageBelegCents(1, 0));
    }

    public function test_residual_keeps_one_cent_memory_value(): void
    {
        $this->assertSame(1, $this->calculator->residualCents(2000000, 2000000));
        $this->assertSame(1, $this->calculator->residualCents(2000000, 3000000));
        $this->assertSame(500000, $this->calculator->residualCents(2000000, 1500000));
    }

    public function test_degressive_rate_is_limited_to_one_through_thirty_percent(): void
    {
        $this->assertTrue($this->calculator->isDegressiveRateValid(100));
        $this->assertTrue($this->calculator->isDegressiveRateValid(3000));
        $this->assertFalse($this->calculator->isDegressiveRateValid(0));
        $this->assertFalse($this->calculator->isDegressiveRateValid(3100));
    }

    public function test_degressive_plan_matches_the_documented_example(): void
    {
        $plan = $this->calculator->degressivePlan(2000000, 10, 3000, 1);

        $this->assertSame(600000, $plan[0]['depreciation_cents']);
        $this->assertSame(1400000, $plan[0]['book_value_cents']);
        $this->assertSame(420000, $plan[1]['depreciation_cents']);
        $this->assertSame(980000, $plan[1]['book_value_cents']);
        $this->assertSame(294000, $plan[2]['depreciation_cents']);
        $this->assertSame(686000, $plan[2]['book_value_cents']);
        $this->assertSame(70589, $plan[6]['depreciation_cents']);
        $this->assertSame(164709, $plan[6]['book_value_cents']);
        $this->assertSame(1, $plan[9]['book_value_cents']);
    }

    public function test_july_acquisition_halves_the_first_degressive_year(): void
    {
        $plan = $this->calculator->degressivePlan(2000000, 10, 3000, 7);

        $this->assertSame(300000, $plan[0]['depreciation_cents']);
    }

    public function test_once_only_switch_spreads_the_residual_over_remaining_years(): void
    {
        $plan = $this->calculator->degressivePlan(2000000, 10, 3000, 1, 8);

        $this->assertSame('degressive', $plan[6]['method']);
        $this->assertSame('linear', $plan[7]['method']);
        $this->assertSame(54903, $plan[7]['depreciation_cents']);
        $this->assertSame(109806, $plan[7]['book_value_cents']);
        $this->assertSame(54903, $plan[8]['depreciation_cents']);
        $this->assertSame(54903, $plan[8]['book_value_cents']);
        $this->assertSame(54902, $plan[9]['depreciation_cents']);
        $this->assertSame(1, $plan[9]['book_value_cents']);
    }

    public function test_recommends_the_first_year_where_linear_catches_up(): void
    {
        $this->assertSame(8, $this->calculator->recommendedSwitchYear(2000000, 10, 3000, 1));
        $this->assertSame(25804, $this->calculator->switchAdvantageCents(2000000, 10, 3000, 1));
    }

    public function test_switch_year_outside_the_useful_life_is_rejected(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $this->calculator->degressivePlan(2000000, 10, 3000, 1, 11);
    }

    public function test_degressive_rate_outside_the_range_is_rejected(): void
    {
        $this->expectException(\InvalidArgumentException::class);
        $this->calculator->degressivePlan(2000000, 10, 3100, 1);
    }

    /**
     * #241/P2-6: feste Gebäudepläne — 2,5 % über 40 Jahre, 1,5 % über 67
     * Jahre, Halbjahresregel ab Juli und Restbuchwert von genau einem Cent.
     */
    public function test_building_plan_years_and_residual_boundaries(): void
    {
        $this->assertSame(40, $this->calculator->buildingPlanYears(250));
        $this->assertSame(67, $this->calculator->buildingPlanYears(150));

        $plan = $this->calculator->buildingPlan(1000000, 250, 7);

        $this->assertCount(40, $plan);
        // 2,5 % von 1.000.000 ct = 25.000 ct; Julikauf halbiert das erste Jahr.
        $this->assertSame(12500, $plan[0]['depreciation_cents']);
        $this->assertSame(987500, $plan[0]['book_value_cents']);
        $this->assertSame('linear', $plan[39]['method']);
        $this->assertSame(37499, $plan[39]['depreciation_cents']);
        $this->assertSame(1, $plan[39]['book_value_cents']);
        $this->assertSame(999999, array_sum(array_column($plan, 'depreciation_cents')));

        $this->expectException(\InvalidArgumentException::class);
        $this->calculator->buildingPlanYears(200);
    }

    /**
     * #348: die Halbjahresregel beim Ausscheiden wirkt auf die geplante Rate
     * des Stichtagsjahres — nicht auf die Anschaffung und nicht auf eine neu
     * berechnete Jahresrate. 30.06. → 50 %, 01.07. → 100 %, danach keine AfA.
     */
    public function test_final_year_depreciation_uses_the_disposal_half_year_rule(): void
    {
        $this->assertSame(40000, $this->calculator->finalYearDepreciationCents(80000, 6));
        $this->assertSame(80000, $this->calculator->finalYearDepreciationCents(80000, 7));
        $this->assertSame(0, $this->calculator->finalYearDepreciationCents(80000, 0));
        $this->assertSame(0, $this->calculator->finalYearDepreciationCents(80000, 13));
        $this->assertSame(0, $this->calculator->finalYearDepreciationCents(0, 6));
    }

    /** #348: im ersten Nutzungsjahr ist die Anschaffungs-Halbjahresregel bereits in der Rate enthalten. */
    public function test_final_year_depreciation_keeps_the_first_year_acquisition_rule(): void
    {
        $first = $this->calculator->linearPlan(240000, 3, 7)[0];

        // Julikauf: 80.000 ct Jahresrate, im ersten Jahr 40.000 ct. Ein
        // Ausscheiden im November kürzt nicht erneut, im März auf 20.000 ct.
        $this->assertSame(40000, $this->calculator->finalYearDepreciationCents(
            (int) $first['depreciation_cents'], 11,
        ));
        $this->assertSame(20000, $this->calculator->finalYearDepreciationCents(
            (int) $first['depreciation_cents'], 3,
        ));
    }

    /** #348: GWG-Rate und Cent-Rundung bleiben auch beim Ausscheiden ganzzahlig. */
    public function test_final_year_depreciation_for_a_low_value_asset_is_whole_cents(): void
    {
        $plan = $this->calculator->linearPlan(99900, 2, 1);
        $annual = (int) $plan[0]['depreciation_cents'];

        $this->assertSame(49950, $annual);
        $this->assertSame(24975, $this->calculator->finalYearDepreciationCents($annual, 5));
        $this->assertSame($annual, $this->calculator->finalYearDepreciationCents($annual, 12));
    }
}
