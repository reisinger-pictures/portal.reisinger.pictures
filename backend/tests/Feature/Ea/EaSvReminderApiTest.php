<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;

/**
 * Portal #58: nicht blockierende Erinnerung an die reale SV-Buchung.
 *
 * Der gepinnte Zahlungsplan des Sheets belegt nur Q2 mit 38,85 €; die
 * Erinnerung ist deshalb auf Q2 begrenzt.
 */
class EaSvReminderApiTest extends EaBookkeepingTestCase
{
    public function test_summary_reports_the_quarterly_booking_status(): void
    {
        $token = $this->tokenFor();
        $this->entry(6, 3885, '9225');

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $response->assertOk();

        $reminder = $response->json('sv_reminder');
        $this->assertSame(3885, $reminder['target_per_quarter_cents']);
        $this->assertTrue($reminder['quarters'][1]['done']);
        $this->assertSame([], $reminder['open_quarters']);
        $this->assertNull($reminder['message']);
        // Die bereits vorhandenen Schlüssel bleiben unverändert.
        $this->assertSame(3885, $response->json('booked_sv_cents'));
    }

    public function test_quarter_end_check_reports_only_q2(): void
    {
        $token = $this->tokenFor();

        $june = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/month?year=2026&month=6');
        $june->assertOk();
        $missing = collect($june->json('checks'))->firstWhere('code', 'SV-9225');
        $this->assertNotNull($missing);
        $this->assertFalse($missing['ok']);
        $this->assertStringContainsString('38,85 € erwartet', $missing['message']);
        $this->assertStringNotContainsString(' ct', $missing['message']);

        // Q1, Q3 und Q4 haben keinen belegten Zahlungsbetrag — kein Hinweis.
        foreach ([3, 9, 12, 4] as $month) {
            $other = $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/month?year=2026&month='.$month);
            $other->assertOk();
            $this->assertNull(
                collect($other->json('checks'))->firstWhere('code', 'SV-9225'),
                sprintf('Monat %d darf keinen SV-Hinweis tragen.', $month),
            );
        }
    }

    public function test_a_booked_q2_payment_turns_the_check_into_done(): void
    {
        $token = $this->tokenFor();
        $this->entry(6, 3885, '9225');

        $june = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/month?year=2026&month=6');
        $june->assertOk();
        $check = collect($june->json('checks'))->firstWhere('code', 'SV-9225');
        $this->assertNotNull($check);
        $this->assertTrue($check['ok']);
        $this->assertStringContainsString('SV-Buchung Q2 2026 erfasst', $check['message']);
    }

    public function test_foreign_brand_bookings_do_not_count(): void
    {
        $token = $this->tokenFor();
        EaEntry::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026, 'month' => 6, 'day' => 15,
            'direction' => 'expense', 'kind_type' => 'Pflichtversicherungen', 'category' => 'Pflichtversicherungen',
            'e1a_code' => '9225', 'business_share' => 100,
            'amount_cents' => 3885, 'business_amount_cents' => 3885,
        ]);

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $response->assertOk();
        $this->assertSame([2], $response->json('sv_reminder.open_quarters'));
    }

    /**
     * #179: Der Entwurf kommt aus der jahresabhängigen SV-Berechnung — die
     * Summe der Quartalsmonate 4–6 aus `sv_monthly`, nicht 3885 ct.
     */
    public function test_an_open_q2_returns_a_prepared_booking_from_the_year_calculation(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $response->assertOk();

        $prepared = $response->json('sv_reminder.prepared_booking');
        $this->assertIsArray($prepared);
        $this->assertSame(2, $prepared['quarter']);
        $this->assertSame(2026, $prepared['year']);
        $this->assertSame(6, $prepared['month']);
        $this->assertSame('expense', $prepared['direction']);
        $this->assertSame('9225', $prepared['kz']);
        $this->assertSame(100, $prepared['business_share']);

        $expected = 0;
        foreach ($response->json('sv_monthly') as $row) {
            if ($row['month'] >= 4 && $row['month'] <= 6) {
                $expected += $row['kv_cents'] + $row['pv_cents'] + $row['svs_cents'] + $row['uv_cents'];
            }
        }

        $this->assertGreaterThan(0, $expected);
        $this->assertSame($expected, $prepared['amount_cents']);
        $this->assertNotSame(3885, $prepared['amount_cents']);
        $this->assertSame('missing', $response->json('sv_reminder.quarters')[1]['status']);
    }

    public function test_a_booked_q2_payment_removes_the_prepared_booking(): void
    {
        $token = $this->tokenFor();
        $this->entry(6, 3885, '9225');

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $response->assertOk();

        $this->assertNull($response->json('sv_reminder.prepared_booking'));
        $this->assertSame('done', $response->json('sv_reminder.quarters')[1]['status']);
    }

    /**
     * #186: Eine Teilbuchung im Quartal bleibt gemahnt, aber der Entwurf bietet
     * nur den offenen Rest an — nicht denselben Betrag ein zweites Mal.
     */
    public function test_a_partial_q2_booking_reduces_the_prepared_amount(): void
    {
        $token = $this->tokenFor();
        $this->entry(5, 1000, '9225');

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/summary?year=2026');
        $response->assertOk();

        $calculated = 0;
        foreach ($response->json('sv_monthly') as $row) {
            if ($row['month'] >= 4 && $row['month'] <= 6) {
                $calculated += $row['kv_cents'] + $row['pv_cents'] + $row['svs_cents'] + $row['uv_cents'];
            }
        }

        $this->assertGreaterThan(1000, $calculated);
        $this->assertSame('missing', $response->json('sv_reminder.quarters')[1]['status']);
        $this->assertSame(1000, $response->json('sv_reminder.quarters')[1]['booked_cents']);
        $this->assertSame(
            $calculated - 1000,
            $response->json('sv_reminder.prepared_booking.amount_cents'),
        );
    }

    private function entry(int $month, int $cents, string $code): EaEntry
    {
        return EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => $month, 'day' => 15,
            'direction' => 'expense', 'kind_type' => 'Pflichtversicherungen', 'category' => 'Pflichtversicherungen',
            'e1a_code' => $code, 'business_share' => 100,
            'amount_cents' => $cents, 'business_amount_cents' => $cents,
        ]);
    }
}
