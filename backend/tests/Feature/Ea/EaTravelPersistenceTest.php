<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaTravelTrip;
use App\Support\BrandRegistry;

/**
 * D-83a: Reisezeilen werden brand-scoped persistiert; die Beträge stammen aus
 * derselben serverseitigen Berechnung wie `travel/calc`.
 */
class EaTravelPersistenceTest extends EaBookkeepingTestCase
{
    /**
     * @return array<string, mixed>
     */
    private function payload(): array
    {
        return [
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-REISE-E2E',
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 1,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 2,
            'meals' => 1,
            'with_receipts' => true,
            'business_share' => 80,
            'note' => 'Kundentermin Wien',
        ];
    }

    public function test_travel_persistence_requires_authentication(): void
    {
        $this->getJson('/api/management/ea/travel')->assertUnauthorized();
        $this->postJson('/api/management/ea/travel', [])->assertUnauthorized();
        $this->deleteJson('/api/management/ea/travel/1')->assertUnauthorized();
    }

    public function test_store_persists_the_server_calculated_amounts(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();

        $calc = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $payload)
            ->assertOk()
            ->json();

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json('trip');

        $this->assertSame($calc['kilometre_cents'], $created['kilometre_cents']);
        $this->assertSame($calc['day_cents'], $created['day_cents']);
        $this->assertSame($calc['night_cents'], $created['night_cents']);
        $this->assertSame($calc['total_cents'], $created['total_cents']);
        $this->assertSame($calc['business_cents'], $created['business_cents']);
        // Issue #285: der Anteil ist ein abgeleitetes Kompatibilitätsfeld.
        $this->assertSame(100, $created['business_share']);
        $this->assertSame('Kundentermin Wien', $created['note']);
        // EUE-077/081: Belegnummer und Kennzahl werden mitgespeichert.
        $this->assertSame('R-REISE-E2E', $created['receipt_no']);
        $this->assertSame('9160', $created['e1a_code']);
        $this->assertTrue($created['deductible']);

        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $created['id'],
            'brand' => BrandRegistry::currentId(),
            'total_cents' => $calc['total_cents'],
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'subject_type' => 'ea_travel_trip',
            'subject_id' => $created['id'],
            'action' => 'created',
        ]);
    }

    public function test_outbound_return_stops_per_diem_and_business_units_follow_the_split(): void
    {
        // Issue #285 / EUE-071: die Hin-/Rückfahrt streicht das Tagesgeld in
        // jeder Zeile; Nächtigung und Fahrt bleiben betrieblich, soweit die
        // Einheiten als geschäftlich markiert sind. BT/PT-Minuten leiten
        // keinen Anteil mehr ab (EUE-072 superseded).
        $token = $this->tokenFor();
        $payload = array_merge($this->payload(), [
            'receipt_no' => 'R-REISE-SPLIT-HINRET',
            'nights' => 2,
            'business_days' => 2,
            'business_nights' => 2,
            'business_time_minutes' => 55,
            'private_time_minutes' => 45,
            'outbound_return' => true,
        ]);

        $calc = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $payload)
            ->assertOk()
            ->json();

        $this->assertSame(100, $calc['business_share']);
        $this->assertTrue($calc['outbound_return']);
        $this->assertSame(0, $calc['day_cents']);
        $this->assertSame(3400, $calc['night_cents']);
        $this->assertSame(11200, $calc['total_cents']);
        $this->assertSame(11200, $calc['business_cents']);
        $this->assertSame('Hin-/Rückfahrt: kein Tagesgeld', $calc['status']);
        foreach ($calc['day_plan'] as $row) {
            $this->assertSame('Hin-/Rückfahrt', $row['reason']);
        }

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json('trip');

        $this->assertSame(100, $created['business_share']);
        $this->assertSame(0, $created['day_cents']);
        $this->assertSame(3400, $created['night_cents']);
        $this->assertSame(11200, $created['business_cents']);
        $this->assertSame(2, $created['business_days']);
        $this->assertSame(2, $created['business_nights']);
        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $created['id'],
            'brand' => BrandRegistry::currentId(),
            'business_share' => 100,
            'day_cents' => 0,
        ]);
    }

    public function test_store_detects_an_outbound_return_from_travel_time_and_voucher_hours(): void
    {
        // EUE-071/080: 240 Minuten und 120 km erfüllen die Grenze auch ohne
        // explizite Markierung. Die Minuten sind nur beschreibend; der
        // Betriebsanteil folgt den Geschäftseinheiten, nicht dem Zeitverhältnis.
        $created = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), [
                'receipt_no' => 'R-REISE-EUE-071',
                'nights' => 2,
                'business_days' => 2,
                'business_nights' => 2,
                'business_time_minutes' => 50,
                'private_time_minutes' => 50,
                'travel_minutes' => 240,
                'ledger_minutes' => 180,
            ]))
            ->assertCreated()
            ->json('trip');

        $this->assertSame(100, $created['business_share']);
        $this->assertSame(0, $created['day_cents']);
        $this->assertSame(11200, $created['business_cents']);
    }

    public function test_zero_travel_times_are_rejected_with_a_german_error(): void
    {
        $message = 'Die Reisezeiten müssen betriebliche oder private Minuten enthalten.';

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), [
                'business_time_minutes' => 0,
                'private_time_minutes' => 0,
            ]))
            ->assertUnprocessable()
            ->assertJsonPath('message', $message)
            ->assertJsonPath('error', $message);

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_index_is_brand_scoped_and_sums_integer_cents(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload())
            ->assertCreated();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), [
                'receipt_no' => 'R-REISE-E2E-2',
                'kilometres' => 30,
            ]))
            ->assertCreated();

        $foreign = EaTravelTrip::create(array_merge($this->payload(), [
            'brand' => self::OTHER_BRAND,
            'kilometre_cents' => 1,
            'day_cents' => 2,
            'night_cents' => 3,
            'total_cents' => 6,
            'business_cents' => 5,
        ]));

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026&month=5')
            ->assertOk();

        $response->assertJsonCount(2, 'trips');
        $this->assertSame(
            (int) $response->json('total_cents'),
            (int) $response->json('trips.0.total_cents') + (int) $response->json('trips.1.total_cents'),
        );
        $this->assertSame(
            (int) $response->json('business_cents'),
            (int) $response->json('trips.0.business_cents') + (int) $response->json('trips.1.business_cents'),
        );

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/travel/{$foreign->id}")
            ->assertNotFound();
    }

    public function test_actual_costs_are_brand_scoped(): void
    {
        $token = $this->tokenFor();

        $own = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), [
                'receipt_no' => 'R-REISE-IST-EIGEN',
                'actual_drive_cents' => 25000,
                'actual_night_cents' => 9000,
            ]))
            ->assertCreated()
            ->json('trip');

        EaTravelTrip::create(array_merge($this->payload(), [
            'brand' => self::OTHER_BRAND,
            'receipt_no' => 'R-REISE-IST-FREMD',
            'actual_drive_cents' => 999999,
            'actual_night_cents' => 888888,
            'kilometre_cents' => 1,
            'day_cents' => 2,
            'night_cents' => 3,
            'total_cents' => 6,
            'business_cents' => 5,
        ]));

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026&month=5')
            ->assertOk();

        $response->assertJsonCount(1, 'trips')
            ->assertJsonPath('trips.0.id', $own['id'])
            ->assertJsonPath('trips.0.actual_drive_cents', 25000)
            ->assertJsonPath('trips.0.actual_night_cents', 9000)
            ->assertJsonPath('total_cents', $own['total_cents']);
    }

    public function test_store_rejects_invalid_travel_input_without_persisting(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), ['business_days' => -1]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('business_days');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), ['country' => 'Nirgendwo']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('country');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), ['month' => 13]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('month');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_store_refuses_rule_only_years(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), ['year' => 2024]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_store_accepts_a_year_without_a_pinned_country_table(): void
    {
        $token = $this->tokenFor();

        // 2027 ist buchbar; die Ländertabelle von 2026 gilt als Fallback.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), ['year' => 2027]))
            ->assertCreated();

        $this->assertDatabaseCount('ea_travel_trips', 1);
    }

    public function test_store_generates_a_receipt_number_and_rejects_duplicate_supplied_numbers(): void
    {
        $token = $this->tokenFor();

        // #212: ohne Belegnummer ist die Reise gültig; der Server vergibt sie.
        $without = $this->payload();
        unset($without['receipt_no']);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $without)
            ->assertCreated();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload())
            ->assertCreated();

        // Ein ausdrücklich doppelt angegebener Wert bleibt ein Fehler (EUE-077).
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload())
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Diese Belegnummer ist bereits für eine andere Reise vergeben.');

        $this->assertDatabaseCount('ea_travel_trips', 2);
    }

    public function test_store_derives_distance_from_km_readings_and_rejects_mixing(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['kilometres']);
        $payload['start_km'] = 1000;
        $payload['end_km'] = 1120;

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json('trip');

        $this->assertSame(120, $created['kilometres']);
        $this->assertSame(1000, $created['start_km']);
        $this->assertSame(1120, $created['end_km']);

        // EUE-067: nie Distanz und Kilometerstand zusammen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', array_merge($this->payload(), [
                'start_km' => 1000,
                'end_km' => 1120,
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors(['kilometres', 'start_km', 'end_km']);

        // Und der Endstand muss größer sein als der Startstand.
        $reversed = $payload;
        $reversed['start_km'] = 1120;
        $reversed['end_km'] = 1000;
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $reversed)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('end_km');

        $this->assertDatabaseCount('ea_travel_trips', 1);
    }

    public function test_split_round_trips_through_calc_store_and_serialization(): void
    {
        // Issue #285: 10 Tage / 6 Nächte / 4 Geschäftstage / 5 Geschäftsnächte.
        $payload = array_merge($this->payload(), [
            'receipt_no' => 'R-REISE-SPLIT',
            'days' => 10,
            'nights' => 6,
            'business_days' => 4,
            'business_nights' => 5,
            'actual_night_cents' => [5000, null, 2500],
        ]);
        $token = $this->tokenFor();

        $calc = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $payload)
            ->assertOk()
            ->json();
        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json('trip');

        foreach ([
            'day_cents', 'night_cents', 'total_cents', 'business_cents', 'business_share',
            'day_plan', 'night_plan', 'night_business_cents',
        ] as $field) {
            $this->assertSame($calc[$field], $created[$field], $field);
        }

        $this->assertCount(10, $created['day_plan']);
        $this->assertCount(6, $created['night_plan']);
        $this->assertSame(4, $created['business_days']);
        $this->assertSame(5, $created['business_nights']);
        $this->assertSame(6, $created['nights']);
        $this->assertSame(4 * 1500, $created['day_cents']);
        $this->assertSame(5000 + 1700 + 2500 + 2 * 1700, $created['night_cents']);
        $this->assertSame($created['night_cents'], $created['night_business_cents']);
        $this->assertSame(7800 + 4 * 1500 + 12600, $created['business_cents']);

        $index = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026&month=5')
            ->assertOk()
            ->json('trips.0');
        $this->assertSame($created['day_plan'], $index['day_plan']);
        $this->assertSame($created['night_plan'], $index['night_plan']);

        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $created['id'],
            'nights' => 6,
            'business_days' => 4,
            'business_nights' => 5,
        ]);
    }

    public function test_private_units_yield_no_deductible_amount(): void
    {
        $payload = array_merge($this->payload(), [
            'receipt_no' => 'R-REISE-PRIVATEINHEITEN',
            'days' => 6,
            'nights' => 5,
            'business_days' => 2,
            'business_nights' => 1,
            'actual_night_cents' => [9000, 9000, 9000, 9000, 9000],
        ]);

        $calc = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel/calc', $payload)
            ->assertOk()
            ->json();

        $this->assertSame(2 * 1500, $calc['day_cents']);
        $this->assertSame(9000, $calc['night_cents']);
        $this->assertSame(7800 + 2 * 1500 + 9000, $calc['business_cents']);
        $this->assertSame('Privat – kein Abzug', $calc['day_plan'][2]['reason']);
        $this->assertSame('Privat – kein Abzug', $calc['night_plan'][1]['reason']);
        $this->assertNull($calc['night_plan'][1]['actual_cents']);
    }

    public function test_private_purpose_zeroes_the_deductible_amount(): void
    {
        $token = $this->tokenFor();
        $payload = array_merge($this->payload(), [
            'receipt_no' => 'R-REISE-PRIVAT',
            'purpose' => 'Privat',
        ]);

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json('trip');

        $this->assertSame('Privat', $created['purpose']);
        $this->assertSame(0, $created['business_cents']);
        $this->assertFalse($created['deductible']);
        $this->assertGreaterThan(0, $created['total_cents']);
        $this->assertSame('9160', $created['e1a_code']);

        $index = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026')
            ->assertOk()
            ->json('trips.0');
        $this->assertFalse($index['deductible']);
        $this->assertSame(0, $index['business_cents']);
    }
}
