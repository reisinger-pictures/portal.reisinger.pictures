<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Models\EaNumberSequence;
use App\Services\Ea\EaNumberSequenceService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * #267: der gemeinsame Nummernkreis ist je Marke, Kreis und Jahr abgeschlossen,
 * race-sicher (`insertOrIgnore` + `lockForUpdate`) und ohne Lücke beim `peek`.
 */
final class EaNumberSequenceServiceTest extends TestCase
{
    use RefreshDatabase;

    private const BRAND = 'rp';

    private const OTHER_BRAND = 'srp';

    private const YEAR = 2026;

    private EaNumberSequenceService $service;

    protected function setUp(): void
    {
        parent::setUp();
        $this->service = new EaNumberSequenceService;
    }

    public function test_first_call_creates_the_sequence_row_and_returns_one(): void
    {
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'eb', 'year' => self::YEAR,
        ]);

        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));

        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'eb', 'year' => self::YEAR, 'current_value' => 1,
        ]);
    }

    public function test_sequential_calls_increment_the_same_series(): void
    {
        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(2, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(3, $this->service->next(self::BRAND, 'eb', self::YEAR));

        $this->assertSame(1, EaNumberSequence::where('brand', self::BRAND)
            ->where('circle', 'eb')->where('year', self::YEAR)->count());
    }

    public function test_peek_does_not_consume_a_number(): void
    {
        $this->assertSame(1, $this->service->peek(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, $this->service->peek(self::BRAND, 'eb', self::YEAR));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'eb', 'year' => self::YEAR,
        ]);

        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(2, $this->service->peek(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(2, $this->service->next(self::BRAND, 'eb', self::YEAR));
    }

    public function test_circles_years_and_brands_have_independent_sequences(): void
    {
        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', 2027));
        $this->assertSame(1, $this->service->next(self::BRAND, 'r', self::YEAR));
        $this->assertSame(1, $this->service->next(self::OTHER_BRAND, 'eb', self::YEAR));

        $this->assertSame(2, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(2, $this->service->next(self::BRAND, 'eb', 2027));
        $this->assertSame(2, $this->service->next(self::BRAND, 'r', self::YEAR));
        $this->assertSame(2, $this->service->next(self::OTHER_BRAND, 'eb', self::YEAR));

        $this->assertSame(4, EaNumberSequence::count());
    }

    public function test_an_existing_row_is_tolerated_and_incremented(): void
    {
        // `insertOrIgnore` darf auf dem bereits vorhandenen Unique-Key nicht
        // mit einem Duplicate-Key-Fehler abbrechen (Verlierer der Race).
        EaNumberSequence::create([
            'brand' => self::BRAND, 'circle' => 'eb', 'year' => self::YEAR, 'current_value' => 5,
        ]);

        $this->assertSame(6, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, EaNumberSequence::count());
    }

    public function test_format_pads_to_three_digits_and_grows_beyond_the_width(): void
    {
        $this->assertSame('001', EaNumberSequenceService::format(1));
        $this->assertSame('007', EaNumberSequenceService::format(7));
        $this->assertSame('123', EaNumberSequenceService::format(123));
        $this->assertSame('1000', EaNumberSequenceService::format(1000));
        $this->assertSame('0007', EaNumberSequenceService::format(7, 4));
    }
}
