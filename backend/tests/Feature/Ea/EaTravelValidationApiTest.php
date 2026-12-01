<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaTravelTrip;

/**
 * #132 — beim Speichern einer Reise sind Monat und Veranlassung Pflicht, und
 * ein privater Zweck schließt einen betrieblichen Anteil aus (EUE-073).
 *
 * Die Antwort auf fehlende Pflichtfelder und auf den Widerspruch trägt
 * deutschen Text in `message` und `error`; gespeichert wird die
 * ODS-Bezeichnung (`Geschäftlich`/`Privat`), unabhängig davon, ob der Client
 * die interne Kurzform (`business`/`private`) gesendet hat.
 *
 * #142/#144 ergänzen die fachlichen Antworten: die 5/15-Tage-Regel weist den
 * Status im Ergebnis aus, und ein nicht katalogisiertes Transportmittel wird
 * mit deutschem Hinweis abgewiesen statt still PKW-Kilometergeld zu zahlen.
 */
class EaTravelValidationApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-REISE-132',
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 0,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 2,
            'meals' => 1,
            'with_receipts' => true,
            'business_share' => 80,
        ], $overrides);
    }

    public function test_store_requires_a_month(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['month']);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload);

        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Bitte den Monat der Reise angeben.')
            ->assertJsonPath('error', 'Bitte den Monat der Reise angeben.');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_store_requires_a_purpose(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['purpose']);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload);

        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Bitte die Veranlassung der Reise angeben (Geschäftlich oder Privat).')
            ->assertJsonPath('error', 'Bitte die Veranlassung der Reise angeben (Geschäftlich oder Privat).');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_store_rejects_an_unknown_purpose(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', $this->payload(['purpose' => 'Sonstiges']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('purpose');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_an_internal_private_purpose_conflicts_with_a_business_share(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload([
                'purpose' => 'private',
                'business_share' => 50,
            ]));

        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Bei privater Veranlassung muss der betriebliche Anteil 0 % betragen.')
            ->assertJsonPath('error', 'Bei privater Veranlassung muss der betriebliche Anteil 0 % betragen.');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_an_internal_private_purpose_without_a_business_share_is_stored_as_privat(): void
    {
        $created = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', $this->payload([
                'purpose' => 'private',
                'business_share' => 0,
            ]))
            ->assertCreated()
            ->json('trip');

        $this->assertSame('Privat', $created['purpose']);
        $this->assertFalse($created['deductible']);
        $this->assertSame(0, $created['business_cents']);
    }

    public function test_the_internal_business_purpose_is_stored_as_geschaeftlich(): void
    {
        $created = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', $this->payload(['purpose' => 'business']))
            ->assertCreated()
            ->json('trip');

        $this->assertSame('Geschäftlich', $created['purpose']);
        $this->assertTrue($created['deductible']);
        $this->assertGreaterThan(0, $created['business_cents']);
    }

    public function test_store_rejects_an_undefined_vehicle_with_a_german_message(): void
    {
        // EUE-011b / #144: kein stilles PKW-Kilometergeld für ein unbekanntes
        // Transportmittel, keine Buchung.
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel', $this->payload(['vehicle' => 'Raumschiff']));

        $response->assertUnprocessable()
            ->assertJsonValidationErrors('vehicle')
            ->assertJsonPath('errors.vehicle.0', 'Transportmittel ist im Katalog nicht definiert');

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_calculation_reports_an_undefined_vehicle_with_a_german_message(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel/calc', $this->payload(['vehicle' => 'Raumschiff']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('vehicle')
            ->assertJsonPath('errors.vehicle.0', 'Transportmittel ist im Katalog nicht definiert');
    }

    public function test_a_catalogued_other_vehicle_has_no_kilometre_allowance(): void
    {
        // EUE-011: "Flug" ist im Katalog definiert, aber ohne Fahrzeugtyp und
        // damit ohne Kilometersatz — kein Fehler, nur null Kilometergeld.
        $result = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel/calc', $this->payload(['vehicle' => 'Flug']))
            ->assertOk()
            ->json();

        $this->assertSame(0, $result['kilometre_cents']);
        $this->assertNull($result['message']);
        $this->assertGreaterThan(0, $result['day_cents']);
    }

    public function test_calculation_reports_the_five_fifteen_day_rule_status(): void
    {
        // EUE-070 / #142: ab dem 6. Tag ist das Tagesgeld auf 5 Zwölftel
        // gekappt; der Status ist deutsch im Berechnungsergebnis sichtbar.
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel/calc', $this->payload([
                'days' => 6,
                'meals' => 0,
            ]));

        $response->assertOk()
            ->assertJsonPath('day_cents', 15000)
            ->assertJsonPath('night_cents', 10200)
            ->assertJsonPath('status', '5/15-TAGE-REGEL erreicht')
            ->assertJsonPath('message', null);
    }

    public function test_invalid_actual_costs_are_rejected_with_a_german_error(): void
    {
        // AUDIT-H4 / EUE-081: whole cents internally, but the user sees a euro range.
        $driveMessage = 'Tatsächliche Fahrtkosten müssen zwischen 0,00 € und 10.000.000,00 € liegen.';
        $nightMessage = 'Tatsächliche Nächtigungskosten müssen zwischen 0,00 € und 10.000.000,00 € liegen.';
        $token = $this->tokenFor();

        foreach ([
            ['actual_drive_cents' => -1, 'message' => $driveMessage],
            ['actual_drive_cents' => 12.5, 'message' => $driveMessage],
            ['actual_night_cents' => -5, 'message' => $nightMessage],
            ['actual_night_cents' => 1000000001, 'message' => $nightMessage],
        ] as $case) {
            $field = array_key_first($case);
            $payload = $this->payload([$field => $case[$field]]);

            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/travel', $payload)
                ->assertUnprocessable()
                ->assertJsonPath('message', $case['message'])
                ->assertJsonPath('error', $case['message']);
        }

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $this->payload(['actual_drive_cents' => -1]))
            ->assertUnprocessable()
            ->assertJsonPath('message', $driveMessage);

        $this->assertDatabaseCount('ea_travel_trips', 0);
    }

    public function test_the_index_returns_the_stored_purpose(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload())
            ->assertCreated();

        $index = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026&month=5')
            ->assertOk();

        $index->assertJsonCount(1, 'trips')
            ->assertJsonPath('trips.0.purpose', 'Geschäftlich');

        $this->assertSame(1, EaTravelTrip::forCurrentBrand()->count());
    }
}
