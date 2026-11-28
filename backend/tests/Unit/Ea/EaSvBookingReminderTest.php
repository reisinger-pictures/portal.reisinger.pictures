<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Services\Ea\EaSvBookingReminder;
use Illuminate\Support\Collection;
use PHPUnit\Framework\Attributes\CoversClass;
use Tests\TestCase;

#[CoversClass(EaSvBookingReminder::class)]
class EaSvBookingReminderTest extends TestCase
{
    public function test_no_bookings_reports_only_q2_open_and_still_delivers_all_quarters(): void
    {
        $result = (new EaSvBookingReminder)->forYear(2026, new Collection);

        $this->assertSame(3885, $result['target_per_quarter_cents']);
        $this->assertSame([1, 2, 3, 4], array_column($result['quarters'], 'quarter'));
        // Nur Q2 ist im gepinnten Zahlungsplan belegt.
        $this->assertSame([2], $result['open_quarters']);
        $this->assertStringContainsString('Q2 2026', (string) $result['message']);
        $this->assertStringContainsString('38,85 €', (string) $result['message']);
        $this->assertStringContainsString('KZ 9225', (string) $result['message']);
    }

    public function test_a_full_q2_booking_closes_the_only_reminded_quarter(): void
    {
        $entries = new Collection([
            $this->entry(6, '9225', 3885),
            $this->entry(7, '9100', 90000),
        ]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries);

        $this->assertSame([], $result['open_quarters']);
        $this->assertNull($result['message']);
        $this->assertTrue($result['quarters'][1]['done']);
        $this->assertSame(3885, $result['quarters'][1]['booked_cents']);
    }

    public function test_several_bookings_in_q2_add_up_in_whole_cents(): void
    {
        $entries = new Collection([
            $this->entry(4, '9225', 1500),
            $this->entry(6, '9225', 2385),
        ]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries);

        $this->assertSame([], $result['open_quarters']);
        $this->assertSame(3885, $result['quarters'][1]['booked_cents']);
    }

    public function test_a_q2_shortfall_stays_open_and_a_9225_prefix_counts(): void
    {
        $entries = new Collection([
            $this->entry(4, '9225', 3700),
            $this->entry(5, '9225_extra', 100),
        ]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries);

        $this->assertSame(3800, $result['quarters'][1]['booked_cents']);
        $this->assertSame([2], $result['open_quarters']);
    }

    public function test_a_booking_in_another_quarter_never_opens_a_reminder(): void
    {
        // Q1 ist mit demselben Betrag bebucht, der Zahlungsplan belegt aber
        // nur Q2 — Q1 erscheint deshalb nicht als offenes Quartal.
        $entries = new Collection([
            $this->entry(2, '9225', 3885),
        ]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries);

        $this->assertTrue($result['quarters'][0]['done']);
        $this->assertSame([2], $result['open_quarters']);
    }

    public function test_quarter_end_check_only_runs_for_q2(): void
    {
        $reminder = new EaSvBookingReminder;

        // Kein Quartalsmonat — und die anderen Quartalsmonate bleiben ohne
        // Hinweis, weil der Zahlungsplan dort keine Zahlung belegt.
        $this->assertNull($reminder->quarterEndCheck(2026, 4, 0));
        $this->assertNull($reminder->quarterEndCheck(2026, 11, 3885));
        $this->assertNull($reminder->quarterEndCheck(2026, 3, 0));
        $this->assertNull($reminder->quarterEndCheck(2026, 9, 0));
        $this->assertNull($reminder->quarterEndCheck(2026, 12, 3885));

        $missing = $reminder->quarterEndCheck(2026, 6, 0);
        $this->assertNotNull($missing);
        $this->assertSame('SV-9225', $missing['code']);
        $this->assertFalse($missing['ok']);
        $this->assertStringContainsString('⚠', $missing['message']);
        $this->assertStringContainsString('3885 ct erwartet', $missing['message']);
        $this->assertStringContainsString('💡', $missing['hint']);

        $done = $reminder->quarterEndCheck(2026, 6, 3885);
        $this->assertNotNull($done);
        $this->assertTrue($done['ok']);
        $this->assertStringContainsString('SV-Buchung Q2 2026 erfasst', $done['message']);
    }

    private function entry(int $month, string $code, int $cents): object
    {
        return (object) [
            'month' => $month,
            'e1a_code' => $code,
            'business_amount_cents' => $cents,
        ];
    }
}
