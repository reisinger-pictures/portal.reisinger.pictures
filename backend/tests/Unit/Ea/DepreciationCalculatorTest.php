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
}
