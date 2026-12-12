<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\AssetPlausibility;
use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use PHPUnit\Framework\TestCase;

final class AssetPlausibilityTest extends TestCase
{
    private function plausibility(): AssetPlausibility
    {
        $rules = new RuleValues;

        return new AssetPlausibility(
            new DepreciationCalculator($rules),
            $rules->parameterFor('EUE-056', 'Toleranz AfA', 2026, 'cents'),
        );
    }

    /** @return array<string, mixed> */
    private function linearAsset(array $overrides = []): array
    {
        return array_merge([
            'current_year' => 2028,
            'acquisition_year' => 2026,
            'acquisition_month' => 1,
            'cost_cents' => 30000,
            'useful_life_years' => 3,
            'method' => DepreciationCalculator::METHOD_LINEAR,
            'degressive_rate_per_10000' => 0,
            'switch_year' => null,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10000, 'book_value_cents' => 10000],
            ],
        ], $overrides);
    }

    public function test_matching_prior_years_produce_no_warning(): void
    {
        $warnings = $this->plausibility()->warnings($this->linearAsset());

        $this->assertSame([], $warnings);
    }

    /**
     * Produktionsfall: Legacy-Zeilen aus dem Anschaffungsdatum liegen vor dem
     * ersten Buchungsjahr und dürfen keine Hinweise erzeugen.
     */
    public function test_legacy_pre_booking_years_produce_no_warning(): void
    {
        $asset = [
            'current_year' => 2026,
            'acquisition_year' => 2022,
            'acquisition_month' => 10,
            'cost_cents' => 29912,
            'useful_life_years' => 5,
            'method' => DepreciationCalculator::METHOD_LINEAR,
            'switched' => false,
            'nutzungseinlage' => true,
            'business_share_percent' => 0,
            'degressive_rate_per_10000' => 0,
            'switch_year' => null,
            'years' => [
                ['year' => 2022, 'depreciation_cents' => 2137, 'book_value_cents' => 27775],
                ['year' => 2023, 'depreciation_cents' => 4273, 'book_value_cents' => 23502],
                ['year' => 2024, 'depreciation_cents' => 4273, 'book_value_cents' => 19229],
                ['year' => 2025, 'depreciation_cents' => 4273, 'book_value_cents' => 14956],
            ],
        ];

        $this->assertSame([], $this->plausibility()->warnings($asset));
    }

    /** EUE-056 bleibt für echte Buchungsjahre aktiv. */
    public function test_eue_056_still_warns_for_a_booking_year_mismatch(): void
    {
        $asset = $this->linearAsset([
            'current_year' => 2027,
            'acquisition_year' => 2026,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 12000, 'book_value_cents' => 20000],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-056', $warnings[0]['code']);
        $this->assertStringContainsString('Abschreibung 2026', $warnings[0]['text']);
    }

    /**
     * D-130: eine Nutzungseinlage endet bei 0 ct und speichert den Buchwert
     * als `Kosten - kumulierter Beleg der Nutzungseinlage`. Der Vergleich gegen den linearen
     * Festplan würde hier zu Fehlalarmen führen.
     */
    public function test_d130_private_plan_ending_at_zero_produces_no_warning(): void
    {
        $rules = new RuleValues;
        $plan = (new DepreciationCalculator($rules))->linearPlanUntilConsumed(30000, 3, 1, 30);
        $years = array_map(static fn (array $row): array => [
            'year' => 2026 + $row['year'] - 1,
            'depreciation_cents' => $row['depreciation_cents'],
            'book_value_cents' => $row['book_value_cents'],
        ], $plan);

        $asset = $this->linearAsset([
            'current_year' => 2036,
            'nutzungseinlage' => true,
            'business_share_percent' => 30,
            'years' => $years,
        ]);

        $this->assertSame(0, $years[array_key_last($years)]['book_value_cents']);
        $this->assertSame([], $this->plausibility()->warnings($asset));
    }

    public function test_eue_056_warns_when_prior_year_depreciation_differs_by_more_than_one_cent(): void
    {
        $asset = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 12000, 'book_value_cents' => 10000],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-056', $warnings[0]['code']);
        $this->assertStringContainsString('Abschreibung 2027', $warnings[0]['text']);
        $this->assertStringContainsString('erwartet: 100,00 €', $warnings[0]['text']);
        $this->assertStringContainsString('tatsächlich: 120,00 €', $warnings[0]['text']);
    }

    public function test_pinned_one_cent_tolerance_does_not_warn_at_the_boundary(): void
    {
        $asset = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10001, 'book_value_cents' => 10000],
            ],
        ]);

        $this->assertSame([], $this->plausibility()->warnings($asset));
    }

    public function test_eue_057_warns_when_prior_year_book_value_is_missing(): void
    {
        $asset = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10000, 'book_value_cents' => null],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-057', $warnings[0]['code']);
        $this->assertStringContainsString('Restbuchwert 2027 fehlt.', $warnings[0]['text']);
    }

    public function test_zero_book_value_is_the_portal_equivalent_of_a_missing_ods_cell(): void
    {
        $asset = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10000, 'book_value_cents' => 0],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertStringContainsString('Restbuchwert 2027 fehlt.', $warnings[0]['text']);
    }

    public function test_eue_057_warns_when_prior_year_book_value_differs(): void
    {
        $asset = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10000, 'book_value_cents' => 12345],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-057', $warnings[0]['code']);
        $this->assertStringContainsString('Differenz: 23,45 €', $warnings[0]['text']);
        $this->assertStringNotContainsString('ct', $warnings[0]['text']);
    }

    public function test_eue_057_asks_to_remove_a_prior_year_value_in_the_acquisition_year(): void
    {
        $asset = $this->linearAsset([
            'current_year' => 2027,
            'acquisition_year' => 2027,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 10000, 'book_value_cents' => 20000],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-057', $warnings[0]['code']);
        $this->assertStringContainsString('Abschreibung 2026 entfernen.', $warnings[0]['text']);
    }

    public function test_a_completed_method_switch_suspends_the_reconstructed_plan_comparison(): void
    {
        // DEG-009/014: gespeicherte degressive Historie + Wechsel auf linear.
        // Ein rekonstruierter Plan würde hier drei Fehlalarme erzeugen.
        $asset = $this->linearAsset([
            'method' => DepreciationCalculator::METHOD_LINEAR,
            'switched' => true,
            'degressive_rate_per_10000' => 2000,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 6000, 'book_value_cents' => 24000],
                ['year' => 2027, 'depreciation_cents' => 12000, 'book_value_cents' => 12000],
            ],
        ]);

        $this->assertSame([], $this->plausibility()->warnings($asset));
    }

    public function test_degressive_expectation_follows_the_chosen_plan(): void
    {
        $asset = $this->linearAsset([
            'method' => DepreciationCalculator::METHOD_DEGRESSIVE,
            'degressive_rate_per_10000' => 2000,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 6000, 'book_value_cents' => 24000],
                ['year' => 2027, 'depreciation_cents' => 5000, 'book_value_cents' => 19200],
            ],
        ]);

        $warnings = $this->plausibility()->warnings($asset);

        $this->assertCount(1, $warnings);
        $this->assertSame('EUE-056', $warnings[0]['code']);
        $this->assertStringContainsString('erwartet: 48,00 €', $warnings[0]['text']);
    }

    /** #464: the linear stub year beyond the nominal useful life is expected. */
    public function test_linear_stub_year_beyond_the_useful_life_produces_no_warning(): void
    {
        $asset = $this->linearAsset([
            'current_year' => 2030,
            'acquisition_month' => 7,
            'cost_cents' => 240000,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 40000, 'book_value_cents' => 200000],
                ['year' => 2027, 'depreciation_cents' => 80000, 'book_value_cents' => 120000],
                ['year' => 2028, 'depreciation_cents' => 80000, 'book_value_cents' => 40000],
                ['year' => 2029, 'depreciation_cents' => 39999, 'book_value_cents' => 1],
            ],
        ]);

        $this->assertSame([], $this->plausibility()->warnings($asset));
    }

    /** #464 redo MEDIUM A: a booked legacy balloon row never warns; open mismatches still do. */
    public function test_booked_legacy_balloon_row_is_exempt_but_open_mismatch_still_warns(): void
    {
        // July linear purchase booked under the OLD plan: 2028 balloons with
        // the residual (119999 ct). The new expected plan has 80000 there.
        $bookedBalloon = $this->linearAsset([
            'current_year' => 2030,
            'acquisition_month' => 7,
            'cost_cents' => 240000,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 40000, 'book_value_cents' => 200000, 'booked' => true],
                ['year' => 2027, 'depreciation_cents' => 80000, 'book_value_cents' => 120000, 'booked' => true],
                ['year' => 2028, 'depreciation_cents' => 119999, 'book_value_cents' => 1, 'booked' => true],
                ['year' => 2029, 'depreciation_cents' => 39999, 'book_value_cents' => 1],
            ],
        ]);
        // The open stub row matches the new plan; nothing may warn.
        $warnings = $this->plausibility()->warnings($bookedBalloon);
        $codes = array_column($warnings, 'code');
        $this->assertNotContains('EUE-056', $codes, 'booked balloon must not warn EUE-056');
        // The sole warning (if any) must not be about the booked years.
        foreach ($warnings as $warning) {
            $this->assertStringNotContainsString('2028', $warning['text']);
        }

        $openMismatch = $this->linearAsset([
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 9000, 'book_value_cents' => 20000],
                ['year' => 2027, 'depreciation_cents' => 10000, 'book_value_cents' => 10000, 'booked' => true],
            ],
        ]);
        $openWarnings = $this->plausibility()->warnings($openMismatch);
        $this->assertNotSame([], $openWarnings);
        $this->assertSame('EUE-056', $openWarnings[0]['code']);
        $this->assertStringContainsString('2026', $openWarnings[0]['text']);
    }

    /** #464: a pure degressive plan continues beyond the useful life. */
    public function test_degressive_expectation_continues_beyond_the_useful_life(): void
    {
        $asset = $this->linearAsset([
            'current_year' => 2030,
            'method' => DepreciationCalculator::METHOD_DEGRESSIVE,
            'degressive_rate_per_10000' => 2000,
            'years' => [
                ['year' => 2026, 'depreciation_cents' => 6000, 'book_value_cents' => 24000],
                ['year' => 2027, 'depreciation_cents' => 4800, 'book_value_cents' => 19200],
                ['year' => 2028, 'depreciation_cents' => 3840, 'book_value_cents' => 15360],
                ['year' => 2029, 'depreciation_cents' => 3072, 'book_value_cents' => 12288],
            ],
        ]);

        $this->assertSame([], $this->plausibility()->warnings($asset));
    }
}
