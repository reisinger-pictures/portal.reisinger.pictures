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
        $this->assertStringContainsString('38,85 € erwartet', $missing['message']);
        $this->assertStringContainsString('0,00 € gebucht', $missing['message']);
        $this->assertStringNotContainsString(' ct', $missing['message']);
        $this->assertStringContainsString('💡', $missing['hint']);

        $done = $reminder->quarterEndCheck(2026, 6, 3885);
        $this->assertNotNull($done);
        $this->assertTrue($done['ok']);
        $this->assertStringContainsString('SV-Buchung Q2 2026 erfasst (38,85 €).', $done['message']);
        $this->assertStringNotContainsString(' ct', $done['message']);
    }

    public function test_a_missing_q2_is_labelled_and_offers_a_prepared_booking(): void
    {
        $result = (new EaSvBookingReminder)->forYear(2026, new Collection, $this->svMonthly());

        $this->assertSame('missing', $result['quarters'][1]['status']);
        // Q1 ist ebenfalls unbebucht, wird aber ohne belegten Zahlungstermin
        // nicht gemahnt (#179 hält die Q2-Beschränkung, bis eine Entscheidung zu
        // Q1/Q3/Q4 vorliegt — offen, siehe features/ea/05-ui.md).
        $this->assertSame('missing', $result['quarters'][0]['status']);
        $this->assertSame([2], $result['open_quarters']);

        $prepared = $result['prepared_booking'];
        $this->assertNotNull($prepared);
        $this->assertSame(2, $prepared['quarter']);
        $this->assertSame(2026, $prepared['year']);
        // Der gepinnte Zahlungsplan nennt Juni; der Entwurf startet im Quartalsmonat.
        $this->assertSame(6, $prepared['month']);
        $this->assertSame('expense', $prepared['direction']);
        $this->assertSame('9225', $prepared['kz']);
        $this->assertSame(100, $prepared['business_share']);
        // April + Mai + Juni à 100 + 200 + 30 + 40 = 370 ct.
        $this->assertSame(1110, $prepared['amount_cents']);
    }

    public function test_the_prepared_amount_is_not_the_pinned_quarter_value(): void
    {
        $prepared = (new EaSvBookingReminder)
            ->forYear(2026, new Collection, $this->svMonthly())['prepared_booking'];

        $this->assertNotNull($prepared);
        $this->assertNotSame(EaSvBookingReminder::QUARTER_TARGET_CENTS, $prepared['amount_cents']);
    }

    public function test_the_prepared_amount_leaves_out_months_of_other_quarters(): void
    {
        $rows = [
            ['month' => 3, 'kv_cents' => 999, 'pv_cents' => 0, 'svs_cents' => 0, 'uv_cents' => 0],
            ['month' => 4, 'kv_cents' => 100, 'pv_cents' => 200, 'svs_cents' => 30, 'uv_cents' => 40],
            ['month' => 6, 'kv_cents' => 1, 'pv_cents' => 2, 'svs_cents' => 3, 'uv_cents' => 4],
            ['month' => 7, 'kv_cents' => 999, 'pv_cents' => 0, 'svs_cents' => 0, 'uv_cents' => 0],
        ];

        $prepared = (new EaSvBookingReminder)
            ->forYear(2026, new Collection, $rows)['prepared_booking'];

        $this->assertNotNull($prepared);
        $this->assertSame(380, $prepared['amount_cents']);
    }

    public function test_a_covered_q2_offers_no_prepared_booking(): void
    {
        $entries = new Collection([$this->entry(6, '9225', 3885)]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries, $this->svMonthly());

        $this->assertSame('done', $result['quarters'][1]['status']);
        $this->assertNull($result['prepared_booking']);
    }

    /**
     * #186: Eine Teilbuchung im Quartal darf den vollen Betrag nicht erneut
     * anbieten — der Entwurf nennt nur den offenen Rest.
     */
    public function test_a_partial_q2_booking_reduces_the_prepared_amount(): void
    {
        $entries = new Collection([$this->entry(5, '9225', 300)]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries, $this->svMonthly());

        $this->assertSame('missing', $result['quarters'][1]['status']);
        $this->assertSame(300, $result['quarters'][1]['booked_cents']);
        $this->assertSame([2], $result['open_quarters']);

        $prepared = $result['prepared_booking'];
        $this->assertNotNull($prepared);
        // Quartalssumme 1110 ct minus die bereits gebuchten 300 ct.
        $this->assertSame(810, $prepared['amount_cents']);
    }

    public function test_a_partial_booking_that_covers_the_calculation_offers_no_draft(): void
    {
        // 2000 ct liegen über der Berechnung (1110 ct), aber unter der
        // Erinnerungsschwelle (3885 ct): gemahnt wird weiter, gebucht nicht
        // doppelt — es gibt keinen Entwurf mehr.
        $entries = new Collection([$this->entry(4, '9225', 2000)]);

        $result = (new EaSvBookingReminder)->forYear(2026, $entries, $this->svMonthly());

        $this->assertSame('missing', $result['quarters'][1]['status']);
        $this->assertSame([2], $result['open_quarters']);
        $this->assertNull($result['prepared_booking']);
    }

    public function test_bookings_of_other_quarters_do_not_reduce_the_q2_draft(): void
    {
        $entries = new Collection([
            $this->entry(3, '9225', 500),
            $this->entry(9, '9225', 700),
        ]);

        $prepared = (new EaSvBookingReminder)
            ->forYear(2026, $entries, $this->svMonthly())['prepared_booking'];

        $this->assertNotNull($prepared);
        $this->assertSame(1110, $prepared['amount_cents']);
    }

    public function test_without_a_sv_calculation_no_amount_is_invented(): void
    {
        $result = (new EaSvBookingReminder)->forYear(2026, new Collection);

        $this->assertSame([2], $result['open_quarters']);
        $this->assertNull($result['prepared_booking']);
    }

    /**
     * @return list<array{month: int, kv_cents: int, pv_cents: int, svs_cents: int, uv_cents: int}>
     */
    private function svMonthly(): array
    {
        $rows = [];

        for ($month = 1; $month <= 12; $month++) {
            $rows[] = [
                'month' => $month,
                'kv_cents' => 100,
                'pv_cents' => 200,
                'svs_cents' => 30,
                'uv_cents' => 40,
            ];
        }

        return $rows;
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
