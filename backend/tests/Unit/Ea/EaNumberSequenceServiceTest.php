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

    public function test_peek_uses_the_floor_only_while_no_sequence_row_exists(): void
    {
        $this->assertSame(348, $this->service->peek(self::BRAND, 'r', self::YEAR, 347));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'r', 'year' => self::YEAR,
        ]);

        // Die Vorschau reserviert nichts; auch ein zweiter Blick bleibt bei 348.
        $this->assertSame(348, $this->service->peek(self::BRAND, 'r', self::YEAR, 347));
        $this->assertSame(348, $this->service->next(self::BRAND, 'r', self::YEAR, 347));
        $this->assertSame(349, $this->service->peek(self::BRAND, 'r', self::YEAR, 347));
        $this->assertSame(349, $this->service->next(self::BRAND, 'r', self::YEAR, 1));
    }

    public function test_raise_to_only_increases_the_counter_and_never_consumes_a_number(): void
    {
        $this->service->raiseTo(self::BRAND, 'r', self::YEAR, 500);
        $this->assertSame(500, (int) EaNumberSequence::where('brand', self::BRAND)
            ->where('circle', 'r')->where('year', self::YEAR)->value('current_value'));
        $this->assertSame(501, $this->service->peek(self::BRAND, 'r', self::YEAR, 347));

        // Ein kleinerer Wert darf den Stand nicht zurücksetzen.
        $this->service->raiseTo(self::BRAND, 'r', self::YEAR, 400);
        $this->assertSame(501, $this->service->next(self::BRAND, 'r', self::YEAR));

        $this->service->raiseTo(self::BRAND, 'r', 2027, 0);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'r', 'year' => 2027,
        ]);
    }

    public function test_parse_manual_invoice_number_only_accepts_the_r_format(): void
    {
        $this->assertSame(['year' => 2026, 'value' => 7], EaNumberSequenceService::parseManualInvoiceNumber('R-2026-0007'));
        $this->assertSame(['year' => 2026, 'value' => 347], EaNumberSequenceService::parseManualInvoiceNumber('R-2026-347'));

        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('RE-4711'));
        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('R-2026-'));
        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('R-2026-abc'));
        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('R-26-0007'));
        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('r-2026-0007'));
        $this->assertNull(EaNumberSequenceService::parseManualInvoiceNumber('R-2026-'.str_repeat('9', 10)));
    }

    public function test_reserve_manual_invoice_number_raises_the_r_circle_only(): void
    {
        // RE-10: die gedruckte Nummer hebt den Kreis an, damit `peek`
        // sie nie wieder vorschlägt; die Vorschau selbst bleibt lesend.
        $this->service->reserveManualInvoiceNumber(self::BRAND, 'R-2026-0007');

        $this->assertSame(8, $this->service->peek(self::BRAND, 'r', self::YEAR));
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => self::BRAND, 'circle' => 'r', 'year' => self::YEAR, 'current_value' => 7,
        ]);

        // Freie Nummer außerhalb des `R-`Formats: kein Zählerkontakt.
        $this->service->reserveManualInvoiceNumber(self::BRAND, 'RE-4711');
        $this->assertSame(1, $this->service->peek(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, EaNumberSequence::where('brand', self::BRAND)
            ->where('circle', 'r')->where('year', self::YEAR)->count());
    }

    public function test_floor_does_not_affect_other_circles_years_or_brands(): void
    {
        $this->assertSame(348, $this->service->next(self::BRAND, 'r', self::YEAR, 347));

        // Ohne Floor bleiben die anderen Kreise, Jahre und Marken bei 1.
        $this->assertSame(1, $this->service->peek(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, $this->service->peek(self::BRAND, 'r', 2027));
        $this->assertSame(1, $this->service->peek(self::OTHER_BRAND, 'r', self::YEAR));

        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, $this->service->next(self::BRAND, 'r', 2027));
        $this->assertSame(1, $this->service->next(self::OTHER_BRAND, 'r', self::YEAR));
        $this->assertSame(4, EaNumberSequence::count());
    }

    public function test_ang_is_a_separate_circle_with_four_digit_format(): void
    {
        $this->assertSame(1, $this->service->next(self::BRAND, 'ang', self::YEAR));
        $this->assertSame(2, $this->service->next(self::BRAND, 'ang', self::YEAR));

        // `eb` und `r` behalten ihren eigenen Stand; Jahr und Marke ebenfalls.
        $this->assertSame(1, $this->service->next(self::BRAND, 'eb', self::YEAR));
        $this->assertSame(1, $this->service->next(self::BRAND, 'r', self::YEAR));
        $this->assertSame(1, $this->service->next(self::BRAND, 'ang', 2027));
        $this->assertSame(1, $this->service->next(self::OTHER_BRAND, 'ang', self::YEAR));

        $this->assertSame('0002', EaNumberSequenceService::format(2, 4));
        $this->assertSame('10000', EaNumberSequenceService::format(10000, 4));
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
