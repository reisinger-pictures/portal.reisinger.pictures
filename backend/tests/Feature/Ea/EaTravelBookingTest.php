<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaTravelBookingService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Contracts\Filesystem\Filesystem;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Storage;
use Mockery;
use RuntimeException;

/**
 * D-126 (#97): Speichern einer Reise erzeugt Interne Ausgaben und die zugehörigen
 * Buchungen. Der Rechner bleibt Eingabehilfe; die Beträge kommen aus der
 * serverseitig berechneten Reisezeile.
 */
class EaTravelBookingTest extends EaBookkeepingTestCase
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
            'receipt_no' => 'R-REISE-BUCHUNG',
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 0,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 2,
            'nights' => 1,
            'business_days' => 2,
            'business_nights' => 1,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 80,
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function store(string $token, array $payload): array
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $payload)
            ->assertCreated()
            ->json();
    }

    public function test_saving_a_trip_creates_exactly_one_booking_and_interne_ausgabe(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload());

        $trip = $response['trip'];
        $this->assertCount(1, $response['entries']);
        $this->assertCount(1, $response['documents']);

        $entry = $response['entries'][0];
        $this->assertSame('expense', $entry['direction']);
        $this->assertSame(EaTravelBookingService::KIND_TRAVEL, $entry['kind_type']);
        $this->assertSame(EaTravelBookingService::KIND_TRAVEL, $entry['category']);
        $this->assertSame(EaTravelBookingService::E1A_CODE, $entry['e1a_code']);
        $this->assertSame($trip['receipt_no'], $entry['receipt_no']);
        $this->assertSame('travel:'.$trip['id'], $entry['external_id']);
        $this->assertSame((int) $trip['total_cents'], $entry['amount_cents']);
        $this->assertSame((int) $trip['business_cents'], $entry['business_amount_cents']);
        $this->assertSame(2026, $entry['year']);
        $this->assertSame(5, $entry['month']);

        $document = $response['documents'][0];
        $this->assertSame($trip['receipt_no'], $document['receipt_no']);
        $this->assertSame('application/pdf', $document['mime_type']);
        $this->assertArrayNotHasKey('storage_path', $document);

        $this->assertDatabaseHas('ea_entries', ['id' => $entry['id'], 'brand' => BrandRegistry::currentId()]);
        $this->assertDatabaseHas('ea_documents', ['id' => $document['id'], 'brand' => BrandRegistry::currentId()]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'subject_type' => 'ea_entry',
            'subject_id' => $entry['id'],
            'action' => 'created',
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'subject_type' => 'ea_document',
            'subject_id' => $document['id'],
            'action' => 'interne_ausgabe_created',
        ]);
    }

    public function test_actual_costs_flow_from_the_trip_into_the_booking_and_month(): void
    {
        // AUDIT-H4 / EUE-081: Anlegen → Buchung → Monatszeilen. Die Ist-Kosten
        // ersetzen Fahrt- und Nächtigungspauschale; das Tagesgeld bleibt.
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload([
            'business_share' => 100,
            'actual_drive_cents' => 25000,
            'actual_night_cents' => 9000,
        ]));

        $trip = $response['trip'];
        $this->assertSame(25000, $trip['actual_drive_cents']);
        $this->assertSame(9000, $trip['actual_night_cents']);
        $this->assertSame(25000, $trip['kilometre_cents']);
        $this->assertSame(6000, $trip['day_cents']);
        $this->assertSame(9000, $trip['night_cents']);
        $this->assertSame(40000, $trip['total_cents']);
        $this->assertSame(40000, $trip['business_cents']);

        $this->assertCount(1, $response['entries']);
        $entry = $response['entries'][0];
        $this->assertSame(40000, $entry['amount_cents']);
        $this->assertSame(40000, $entry['business_amount_cents']);
        $this->assertSame(EaTravelBookingService::E1A_CODE, $entry['e1a_code']);
        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $trip['id'],
            'brand' => BrandRegistry::currentId(),
            'actual_drive_cents' => 25000,
            'actual_night_cents' => 9000,
        ]);

        $month = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();

        $this->assertSame(0, $month->json('totals.travel_cents'));
        $this->assertSame(40000, $month->json('totals.expense_cents'));
        $this->assertSame(-40000, $month->json('income_tax.profit_cents'));
        $aLine = array_values(array_filter(
            $month->json('lines'),
            static fn (array $line): bool => $line['type'] === 'A' && $line['receipt_no'] === 'R-REISE-BUCHUNG',
        ));
        $this->assertCount(1, $aLine);
        $this->assertSame(40000, $aLine[0]['amount_cents']);
    }

    public function test_an_actual_overnight_with_its_own_receipt_books_the_actual_amount(): void
    {
        $response = $this->store($this->tokenFor(), $this->payload([
            'receipt_no' => 'R-REISE-IST-NACHT',
            'night_receipt_no' => 'R-IST-HOTEL',
            'business_share' => 100,
            'actual_night_cents' => 9000,
        ]));

        $this->assertCount(2, $response['entries']);
        $main = $response['entries'][0];
        $night = $response['entries'][1];
        $this->assertSame(12000, $main['amount_cents']);
        $this->assertSame(9000, $night['amount_cents']);
        $this->assertSame(EaTravelBookingService::KIND_NIGHT, $night['kind_type']);
        $this->assertSame('R-IST-HOTEL', $night['receipt_no']);
        $this->assertSame(
            (int) $response['trip']['total_cents'],
            (int) $main['amount_cents'] + (int) $night['amount_cents'],
        );
    }

    public function test_the_month_counts_the_booked_trip_once(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload());
        $trip = $response['trip'];

        $month = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();

        // Die FR-Zeile bleibt sichtbar, trägt aber keinen zweiten
        // betrieblichen Betrag; die A-Buchung mit 9160 zählt einmal.
        $this->assertSame(0, $month->json('totals.travel_cents'));
        $this->assertSame((int) $trip['business_cents'], $month->json('totals.expense_cents'));
        $this->assertSame(-(int) $trip['business_cents'], $month->json('income_tax.profit_cents'));

        $fr = array_values(array_filter(
            $month->json('lines'),
            static fn (array $line): bool => $line['type'] === 'FR' && $line['receipt_no'] === 'R-REISE-BUCHUNG',
        ));
        $this->assertCount(1, $fr);
        $this->assertTrue($fr[0]['booked']);
        $this->assertSame(0, $fr[0]['business_amount_cents']);

        $travelEntry = array_values(array_filter(
            $month->json('lines'),
            static fn (array $line): bool => $line['type'] === 'A' && $line['receipt_no'] === 'R-REISE-BUCHUNG',
        ));
        $this->assertCount(1, $travelEntry);
    }

    public function test_an_overnight_with_its_own_receipt_becomes_its_own_booking_and_interne_ausgabe(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload([
            'receipt_no' => 'R-REISE-NACHT',
            'night_receipt_no' => 'R-HOTEL-1',
        ]));

        $trip = $response['trip'];
        $this->assertGreaterThan(0, (int) $trip['night_cents']);
        $this->assertCount(2, $response['entries']);
        $this->assertCount(2, $response['documents']);

        $main = $response['entries'][0];
        $night = $response['entries'][1];
        $this->assertSame(EaTravelBookingService::KIND_TRAVEL, $main['kind_type']);
        $this->assertSame('R-REISE-NACHT', $main['receipt_no']);
        $this->assertSame(EaTravelBookingService::KIND_NIGHT, $night['kind_type']);
        $this->assertSame('R-HOTEL-1', $night['receipt_no']);
        $this->assertSame((int) $trip['night_cents'], $night['amount_cents']);
        $this->assertSame((int) $trip['total_cents'], (int) $main['amount_cents'] + (int) $night['amount_cents']);
        $this->assertSame((int) $trip['business_cents'], (int) $main['business_amount_cents'] + (int) $night['business_amount_cents']);
        $this->assertSame('travel:'.$trip['id'].':night', $night['external_id']);

        $receipts = array_column($response['documents'], 'receipt_no');
        sort($receipts);
        $this->assertSame(['R-HOTEL-1', 'R-REISE-NACHT'], $receipts);
        $this->assertDatabaseCount('ea_entries', 2);
        $this->assertDatabaseCount('ea_documents', 2);
    }

    public function test_a_private_trip_books_a_non_deductible_entry(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload([
            'purpose' => 'Privat',
            'business_share' => 0,
        ]));

        $entry = $response['entries'][0];
        $this->assertSame(0, $entry['business_share']);
        $this->assertSame(0, $entry['business_amount_cents']);
        $this->assertNull($entry['e1a_code']);
        $this->assertGreaterThan(0, $entry['amount_cents']);

        $month = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk();
        $this->assertSame(0, $month->json('totals.expense_cents'));
        $this->assertSame(0, $month->json('totals.travel_cents'));
        $this->assertSame(0, $month->json('income_tax.profit_cents'));
    }

    public function test_deleting_a_trip_removes_its_bookings_documents_and_files(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload());
        $tripId = (int) $response['trip']['id'];
        $entryIds = array_column($response['entries'], 'id');

        $storagePaths = EaDocument::forCurrentBrand()->pluck('storage_path')->all();
        $this->assertNotEmpty($storagePaths);
        $disk = Storage::disk(BoundFileEncryption::DISK);
        foreach ($storagePaths as $path) {
            $this->assertTrue($disk->exists($path), 'Interne Ausgabe file is missing before delete: '.$path);
        }

        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/travel/'.$tripId)
            ->assertOk();

        $this->assertDatabaseCount('ea_travel_trips', 0);
        // The booking cascade closes the entries for all normal queries while
        // keeping a restorable row until the 30-day purge (MCP soft-delete
        // contract). Only their documents are removed outright.
        $this->assertSame(0, EaEntry::query()->count());
        foreach ($entryIds as $entryId) {
            $this->assertSoftDeleted('ea_entries', ['id' => $entryId]);
        }
        $this->assertDatabaseCount('ea_documents', 0);
        foreach ($storagePaths as $path) {
            $this->assertFalse($disk->exists($path), 'Interne Ausgabe file survived the trip delete: '.$path);
        }
    }

    public function test_a_failed_store_after_the_interne_ausgabe_write_leaves_no_rows_or_files(): void
    {
        $token = $this->tokenFor();
        $disk = Storage::disk(BoundFileEncryption::DISK);
        $filesBefore = $disk->allFiles();

        $entryCreates = 0;
        $fileWrittenBeforeFailure = false;

        // Zwei Buchungsteile: der erste schreibt seinen Interne Ausgabe, der zweite
        // INSERT scheitert innerhalb der Transaktion. Damit trifft der Fehler
        // genau nach einem `BoundFileEncryption::store()` ein.
        EaEntry::creating(function () use (&$entryCreates, &$fileWrittenBeforeFailure, $disk): void {
            if (++$entryCreates !== 2) {
                return;
            }

            $document = EaDocument::forCurrentBrand()->first();
            $fileWrittenBeforeFailure = $document !== null && $disk->exists($document->storage_path);

            throw new RuntimeException('simulated persistence failure after the Interne Ausgabe write');
        });

        $this->withoutExceptionHandling();

        try {
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/travel', $this->payload([
                    'receipt_no' => 'R-REISE-ROLLBACK',
                    'night_receipt_no' => 'R-ROLLBACK-HOTEL',
                ]));
            $this->fail('Expected the simulated persistence failure.');
        } catch (RuntimeException $exception) {
            $this->assertSame('simulated persistence failure after the Interne Ausgabe write', $exception->getMessage());
        } finally {
            Event::forget('eloquent.creating: '.EaEntry::class);
        }

        $this->assertTrue($fileWrittenBeforeFailure, 'The failure must occur after an Interne Ausgabe file was written.');
        $this->assertDatabaseCount('ea_travel_trips', 0);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame($filesBefore, $disk->allFiles());
    }

    public function test_deleting_a_trip_removes_its_rows_when_the_storage_delete_throws(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload(['receipt_no' => 'R-REISE-DELETE-FEHLER']));
        $tripId = (int) $response['trip']['id'];
        $entryIds = array_column($response['entries'], 'id');

        $storagePaths = EaDocument::forCurrentBrand()->pluck('storage_path')->all();
        $disk = Storage::disk(BoundFileEncryption::DISK);
        $this->assertNotEmpty($storagePaths);
        foreach ($storagePaths as $path) {
            $this->assertTrue($disk->exists($path), 'Interne Ausgabe file is missing before delete: '.$path);
        }

        $failingDisk = Mockery::mock(Filesystem::class);
        $failingDisk->shouldReceive('exists')->andReturn(true);
        $failingDisk->shouldReceive('delete')->andThrow(new RuntimeException('Speicher nicht erreichbar'));

        $manager = Storage::getFacadeRoot();
        Storage::shouldReceive('disk')->andReturnUsing(
            static fn (?string $name = null) => $name === BoundFileEncryption::DISK
                ? $failingDisk
                : $manager->disk($name),
        );

        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/travel/'.$tripId)
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseCount('ea_travel_trips', 0);
        // Even when the file delete throws, the entries are closed, not lost:
        // no active rows, restorable trashed rows.
        $this->assertSame(0, EaEntry::query()->count());
        foreach ($entryIds as $entryId) {
            $this->assertSoftDeleted('ea_entries', ['id' => $entryId]);
        }
        $this->assertDatabaseCount('ea_documents', 0);
        foreach ($storagePaths as $path) {
            $this->assertTrue($disk->exists($path), 'A failed storage delete must not keep the DB rows hostage: '.$path);
        }
    }

    public function test_booking_the_same_trip_twice_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, $this->payload());
        $trip = EaTravelTrip::forCurrentBrand()->findOrFail((int) $response['trip']['id']);

        $service = app(EaTravelBookingService::class);
        $storagePaths = [];
        $again = $service->book($trip, null, $storagePaths);

        $this->assertSame([], $storagePaths);
        $this->assertSame(array_column($response['entries'], 'id'), array_map(
            static fn (EaEntry $entry): int => (int) $entry->id,
            $again['entries'],
        ));
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertDatabaseCount('ea_documents', 1);
    }

    public function test_two_trips_in_one_month_cap_nights_at_the_remaining_allowance(): void
    {
        // Geparkter Test aus #241 (P2-5): zehn Geschäftsnächte der ersten
        // Reise lassen für die zweite Reise genau fünf frei. Private Nächte
        // verbrauchen kein Budget; `calc` und `POST` stimmen überein.
        $token = $this->tokenFor();
        $base = [
            'year' => 2026, 'month' => 5, 'vehicle' => 'Privatauto',
            'kilometres' => 0, 'passengers' => 0, 'country' => 'Österreich',
            'purpose' => 'Geschäftlich', 'meals' => 0, 'with_receipts' => true,
            'days' => 10, 'nights' => 10,
            'business_days' => 10, 'business_nights' => 10,
        ];

        $first = $this->store($token, $base + ['receipt_no' => 'R-REISE-MONAT-1']);
        $this->assertSame(17000, $first['trip']['night_cents']);
        $this->assertSame(10, count($first['trip']['night_plan']));

        $secondPayload = array_merge($base, [
            'receipt_no' => 'R-REISE-MONAT-2',
            'days' => 6, 'nights' => 6,
            'business_days' => 6, 'business_nights' => 6,
        ]);
        $calc = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $secondPayload)
            ->assertOk()
            ->json();
        $second = $this->store($token, $secondPayload);

        $this->assertSame(8500, $calc['night_cents']);
        $this->assertSame($calc['night_cents'], $second['trip']['night_cents']);
        $this->assertSame('Nicht vergütet (15-Nächte-Regel)', $second['trip']['night_plan'][5]['reason']);
        $this->assertStringContainsString('bereits 10 betriebliche Nächte verbucht', (string) $calc['status']);
        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => (int) $second['trip']['id'],
            'night_cents' => 8500,
            'business_nights' => 6,
        ]);

        // Ein Monat ohne Zuordnung zählt in kein Monatsbudget (direkt
        // gespeicherte Bestandszeile; die Store-API verlangt einen Monat).
        EaTravelTrip::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => null, 'receipt_no' => 'R-REISE-OHNE-MONAT',
            'vehicle' => 'Privatauto', 'kilometres' => 0, 'passengers' => 0,
            'country' => 'Österreich', 'purpose' => 'Geschäftlich',
            'days' => 15, 'nights' => 15, 'business_days' => 15, 'business_nights' => 15,
            'meals' => 0, 'with_receipts' => true, 'business_share' => 100,
            'kilometre_cents' => 0, 'day_cents' => 15000, 'night_cents' => 25500,
            'total_cents' => 40500, 'business_cents' => 40500,
        ]);
        $again = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel/calc', $secondPayload)
            ->assertOk()
            ->json();
        $this->assertSame(8500, $again['night_cents']);
    }

    public function test_itemised_night_costs_and_private_rows_book_only_business_amounts(): void
    {
        $response = $this->store($this->tokenFor(), $this->payload([
            'receipt_no' => 'R-REISE-SPLIT-BUCHUNG',
            'night_receipt_no' => 'R-SPLIT-HOTEL',
            'days' => 4, 'nights' => 3,
            'business_days' => 2, 'business_nights' => 1,
            'actual_night_cents' => [9000, 8000, 7000],
        ]));

        $trip = $response['trip'];
        $this->assertSame(9000, $trip['night_cents']);
        $this->assertSame(9000, $trip['night_business_cents']);
        // Aufgeschlüsselte Ist-Kosten liegen in den Nachtzeilen, nicht im
        // Sammelfeld; das bleibt null.
        $this->assertNull($trip['actual_night_cents']);
        $this->assertSame('Privat – kein Abzug', $trip['night_plan'][1]['reason']);
        $this->assertNull($trip['night_plan'][1]['actual_cents']);

        $this->assertCount(2, $response['entries']);
        $main = $response['entries'][0];
        $night = $response['entries'][1];
        $this->assertSame(12000, $main['amount_cents']);
        $this->assertSame(12000, $main['business_amount_cents']);
        $this->assertSame(9000, $night['amount_cents']);
        $this->assertSame(9000, $night['business_amount_cents']);
        $this->assertSame(
            (int) $trip['total_cents'],
            (int) $main['amount_cents'] + (int) $night['amount_cents'],
        );
    }

    public function test_bulk_night_costs_book_the_summed_split_not_the_scalar(): void
    {
        // Review F1: der Sammelbetrag gilt je bezahlter Geschäftsnacht und bleibt
        // als Skalar in der Reisezeile; gebucht werden muss die Summe des
        // Nachtplans, sonst landet der Rest fälschlich in der Hauptbuchung.
        $payload = $this->payload([
            'receipt_no' => 'R-REISE-SAMMEL-NACHT',
            'night_receipt_no' => 'R-SAMMEL-HOTEL',
            'days' => 4, 'nights' => 3,
            'business_days' => 3, 'business_nights' => 3,
            'actual_night_cents' => 9000,
        ]);

        $calc = $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/travel/calc', $payload)
            ->assertOk()
            ->json();
        $this->assertSame(27000, $calc['night_cents']);
        $this->assertSame(27000, $calc['night_business_cents']);

        $response = $this->store($this->tokenFor(), $payload);
        $trip = $response['trip'];
        $this->assertSame($calc['night_cents'], $trip['night_cents']);
        $this->assertSame($calc['night_business_cents'], $trip['night_business_cents']);
        $this->assertSame(27000, $trip['night_cents']);
        $this->assertSame(27000, $trip['night_business_cents']);
        // Die Eingabe bleibt als Rückmeldung erhalten, ist aber nicht die
        // Buchungsgrundlage.
        $this->assertSame(9000, $trip['actual_night_cents']);
        $this->assertCount(3, $trip['night_plan']);

        $this->assertCount(2, $response['entries']);
        $main = $response['entries'][0];
        $night = $response['entries'][1];
        $this->assertSame(27000, $night['amount_cents']);
        $this->assertSame(27000, $night['business_amount_cents']);
        $this->assertSame((int) $trip['total_cents'] - 27000, $main['amount_cents']);
        $this->assertSame(
            (int) $trip['total_cents'],
            (int) $main['amount_cents'] + (int) $night['amount_cents'],
        );
    }

    public function test_the_night_receipt_must_differ_from_the_trip_receipt(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload([
                'night_receipt_no' => 'R-REISE-BUCHUNG',
            ]))
            ->assertUnprocessable()
            ->assertJsonPath('message', 'Die Belegnummer der Übernachtung muss sich von der Reisebelegnummer unterscheiden.');

        $this->assertDatabaseCount('ea_travel_trips', 0);
        $this->assertDatabaseCount('ea_entries', 0);
    }
}
