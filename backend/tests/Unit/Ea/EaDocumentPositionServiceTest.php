<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Exceptions\EaDocumentPositionException;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaDocumentPositionService;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaNutzungseinlageBelegService;
use PHPUnit\Framework\TestCase;
use ReflectionMethod;

/** Portal #59/D-90: reine Allokationsarithmetik in ganzen Cent. */
class EaDocumentPositionServiceTest extends TestCase
{
    public function test_residual_is_reported_in_whole_cents(): void
    {
        $totals = $this->service()->allocationTotals([
            ['amount_cents' => 240000],
            ['amount_cents' => 60000],
        ], 320000);

        $this->assertSame(300000, $totals['allocated_cents']);
        $this->assertSame(20000, $totals['remaining_cents']);
        $this->assertIsInt($totals['allocated_cents']);
        $this->assertIsInt($totals['remaining_cents']);
    }

    public function test_without_a_receipt_total_the_remainder_is_null(): void
    {
        $totals = $this->service()->allocationTotals([['amount_cents' => 12345]], null);

        $this->assertSame(12345, $totals['allocated_cents']);
        $this->assertNull($totals['remaining_cents']);
    }

    public function test_over_allocation_is_refused(): void
    {
        $this->expectException(EaDocumentPositionException::class);
        $this->expectExceptionMessage(EaDocumentPositionException::OVER_ALLOCATION_MESSAGE);

        $this->service()->allocationTotals([
            ['amount_cents' => 240000],
            ['amount_cents' => 60001],
        ], 300000);
    }

    public function test_invalid_position_amount_message_is_in_euros(): void
    {
        $this->expectException(EaDocumentPositionException::class);
        $this->expectExceptionMessage('Der Positionsbetrag muss ein positiver Betrag in Euro sein.');

        $validate = new ReflectionMethod(EaDocumentPositionService::class, 'validatePosition');
        $validate->invoke($this->service(), [
            'name' => 'Body',
            'amount_cents' => 0,
            'business_share' => 100,
            'useful_life_years' => 3,
            'method' => 'linear',
        ]);
    }

    public function test_exact_allocation_leaves_no_remainder(): void
    {
        $totals = $this->service()->allocationTotals([
            ['amount_cents' => 14900],
            ['amount_cents' => 1],
        ], 14901);

        $this->assertSame(14901, $totals['allocated_cents']);
        $this->assertSame(0, $totals['remaining_cents']);
    }

    private function service(): EaDocumentPositionService
    {
        return new EaDocumentPositionService(
            new EaAssetCreationService(
                new EaNutzungseinlageBelegService,
                new EaEntnahmeService,
                new EaAssetGroupService,
            ),
            new EaAssetGroupService,
        );
    }
}
