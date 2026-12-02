<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Support\BrandRegistry;

/**
 * Issue #212: der Reisen-Tab verlangt keine Belegnummer mehr vom Nutzer.
 * Der Server vergibt eine brand-weite, eindeutige A-Kreis-Nummer nach D-122
 * und liefert sie in der Speicherantwort zurück (EUE-077/D-126).
 */
class EaTravelReceiptNumberTest extends EaBookkeepingTestCase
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
            'vehicle' => 'Privatauto',
            'kilometres' => 120,
            'passengers' => 1,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 2,
            'meals' => 1,
            'with_receipts' => true,
            'business_share' => 80,
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function store(string $token, array $overrides = []): array
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload($overrides))
            ->assertCreated()
            ->json();
    }

    private function trip(string $receiptNo, string $brand = self::OTHER_BRAND): EaTravelTrip
    {
        return EaTravelTrip::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => $receiptNo,
            'vehicle' => 'Privatauto',
            'kilometres' => 10,
            'passengers' => 0,
            'country' => 'Österreich',
            'purpose' => 'Geschäftlich',
            'days' => 1,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 100,
            'kilometre_cents' => 100,
            'day_cents' => 0,
            'night_cents' => 0,
            'total_cents' => 100,
            'business_cents' => 100,
        ]);
    }

    public function test_a_missing_receipt_number_is_generated_brand_scoped_and_unique(): void
    {
        $token = $this->tokenFor();
        // Eine Nummer des fremden Brands blockiert den eigenen Zähler nicht.
        $foreign = $this->trip('A-2026-001');

        $first = $this->store($token);
        $second = $this->store($token);

        $this->assertMatchesRegularExpression('/^A-2026-\d{3}$/', $first['trip']['receipt_no']);
        $this->assertSame('A-2026-001', $first['trip']['receipt_no']);
        $this->assertSame('A-2026-002', $second['trip']['receipt_no']);
        $this->assertNotSame($first['trip']['receipt_no'], $second['trip']['receipt_no']);
        $this->assertSame('A-2026-001', $foreign->fresh()->receipt_no);

        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $first['trip']['id'],
            'brand' => BrandRegistry::currentId(),
            'receipt_no' => 'A-2026-001',
        ]);
        $this->assertDatabaseCount('ea_travel_trips', 3);
    }

    public function test_an_explicitly_supplied_receipt_number_is_preserved(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token, ['receipt_no' => 'KUNDE-2026-07']);

        $this->assertSame('KUNDE-2026-07', $response['trip']['receipt_no']);
        $this->assertSame('KUNDE-2026-07', $response['receipt_no']);
        $this->assertSame('KUNDE-2026-07', $response['entries'][0]['receipt_no']);
        $this->assertDatabaseHas('ea_travel_trips', [
            'id' => $response['trip']['id'],
            'receipt_no' => 'KUNDE-2026-07',
        ]);
    }

    public function test_a_colliding_generated_number_is_skipped_instead_of_duplicated(): void
    {
        $token = $this->tokenFor();

        // Kollisionen in allen drei Quellen: Buchung, Reise und interne Ausgabe.
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 1,
            'direction' => 'expense',
            'kind_type' => 'Material',
            'category' => 'Material',
            'description' => 'Beleg mit generierter Nummer',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'A-2026-001',
        ]);
        $this->trip('A-2026-002', BrandRegistry::currentId());
        EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'A-2026-003',
            'original_name' => 'A-2026-003.pdf',
            'storage_path' => 'ea/test/A-2026-003.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'A-2026-003'),
            'status' => 'uploaded',
        ]);

        $response = $this->store($token);

        $this->assertSame('A-2026-004', $response['trip']['receipt_no']);
        $this->assertSame('A-2026-004', $response['entries'][0]['receipt_no']);
        $this->assertSame('A-2026-004', $response['documents'][0]['receipt_no']);
        $this->assertDatabaseCount('ea_travel_trips', 2);
        $this->assertSame(1, EaTravelTrip::forCurrentBrand()->where('receipt_no', 'A-2026-004')->count());
    }

    public function test_the_generated_number_is_returned_for_the_ui(): void
    {
        $token = $this->tokenFor();
        $response = $this->store($token);

        $receiptNo = $response['trip']['receipt_no'];
        $this->assertSame($receiptNo, $response['receipt_no']);
        $this->assertSame($receiptNo, $response['entries'][0]['receipt_no']);
        $this->assertSame($receiptNo, $response['documents'][0]['receipt_no']);

        $listed = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/travel?year=2026&month=5')
            ->assertOk()
            ->json('trips.0.receipt_no');
        $this->assertSame($receiptNo, $listed);
    }

    public function test_the_asset_number_prefix_is_reserved_for_assets(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/travel', $this->payload([
                'receipt_no' => 'ang-2026-0001',
            ]))->assertUnprocessable()
            ->assertJsonValidationErrors('receipt_no');

        $this->assertSame(0, EaTravelTrip::count());
    }
}
