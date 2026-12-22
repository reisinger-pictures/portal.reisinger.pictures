<?php

namespace Tests\Unit;

use App\Services\PayoutCalculationService;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\TestCase;

/**
 * BK-05 · P1 — Pure-Unit-Tests für PayoutCalculationService::getShareMultiplier().
 *
 * Framework-/DB-frei (PHPUnit\Framework\TestCase, NICHT Tests\TestCase).
 * Der match()-Default-Zweig deckt alle nicht explizit genannten Tiers ab
 * (inkl. null, leerer String, unbekannte Werte) → default => 1. Die exakten
 * Tier-Werte (4/2/1) belegen zugleich die Hierarchie original > print > web.
 */
class PayoutShareMultiplierTest extends TestCase
{
    private PayoutCalculationService $service;

    protected function setUp(): void
    {
        parent::setUp();
        $this->service = new PayoutCalculationService;
    }

    public function test_original_tier_returns_multiplier_4(): void
    {
        $this->assertSame(4, $this->service->getShareMultiplier('original'));
    }

    public function test_print_tier_returns_multiplier_2(): void
    {
        $this->assertSame(2, $this->service->getShareMultiplier('print'));
    }

    public function test_web_tier_returns_multiplier_1(): void
    {
        $this->assertSame(1, $this->service->getShareMultiplier('web'));
    }

    #[DataProvider('unlistedTierProvider')]
    public function test_unlisted_tier_falls_back_to_default_1(?string $tier): void
    {
        $this->assertSame(1, $this->service->getShareMultiplier($tier));
    }

    public static function unlistedTierProvider(): array
    {
        return [
            'unknown tier' => ['ultra'],
            'null tier' => [null],
            'empty string tier' => [''],
        ];
    }
}
