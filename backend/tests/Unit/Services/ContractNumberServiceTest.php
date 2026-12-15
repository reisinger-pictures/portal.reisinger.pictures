<?php

declare(strict_types=1);

namespace Tests\Unit\Services;

use App\Services\Contract\ContractNumberService;
use Carbon\CarbonImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

final class ContractNumberServiceTest extends TestCase
{
    use RefreshDatabase;

    public function test_allocates_per_brand_and_year_in_vienna_time(): void
    {
        $service = app(ContractNumberService::class);
        // 23:30 UTC on New Year's Eve is already the next year in Vienna.
        $newYear = CarbonImmutable::parse('2025-12-31 23:30:00', 'UTC');

        $this->assertSame('2026-0001', $service->allocate('rp', $newYear));
        $this->assertSame('2026-0002', $service->allocate('rp', $newYear));
        $this->assertSame('2026-0001', $service->allocate('srp', $newYear));

        $nextYear = CarbonImmutable::parse('2026-06-01 10:00:00', 'Europe/Vienna');
        $this->assertSame('2026-0003', $service->allocate('rp', $nextYear));
    }

    public function test_sequence_continues_persistently_after_a_new_service_instance(): void
    {
        $this->assertSame('2026-0001', app(ContractNumberService::class)->allocate(
            'rp',
            CarbonImmutable::parse('2026-02-01 10:00:00', 'Europe/Vienna'),
        ));

        $this->assertSame('2026-0002', app(ContractNumberService::class)->allocate(
            'rp',
            CarbonImmutable::parse('2026-02-02 10:00:00', 'Europe/Vienna'),
        ));
    }
}
