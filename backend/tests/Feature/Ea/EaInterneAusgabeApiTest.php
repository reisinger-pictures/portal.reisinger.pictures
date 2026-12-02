<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Http\Controllers\Ea\EaInterneAusgabeController;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaNutzungseinlageBelegService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Storage;
use ReflectionMethod;

/**
 * Portal #31 — Interne Ausgabe als Ausgabe mit Journal-Fallback 9230.
 *
 * Portal #91: der Interne Ausgabe ist zugleich der Belegnachweis. Er wird
 * als verschlüsseltes `EaDocument` gespeichert und bekommt eine generierte
 * Belegnummer, damit die Vollständigkeitsprüfung den Monat freigibt.
 */
class EaInterneAusgabeApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    /** @return array<string, mixed> */
    private function monthPayload(): array
    {
        return [
            'year' => 2026,
            'month' => 5,
            'day' => 17,
            'description' => 'Porto ohne Fremdbeleg',
            'amount_cents' => 350,
            'business_share' => 100,
        ];
    }

    public function test_store_creates_a_brand_scoped_expense_with_fallback_code(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', [
                'year' => 2026,
                'month' => 5,
                'day' => 17,
                'description' => 'Porto für Belegnachreichung',
                'amount_cents' => 350,
                'business_share' => 100,
            ]);

        $response->assertCreated()
            ->assertJsonPath('entry.year', 2026)
            ->assertJsonPath('entry.month', 5)
            ->assertJsonPath('entry.day', 17)
            ->assertJsonPath('entry.direction', 'expense')
            ->assertJsonPath('entry.description', 'Porto für Belegnachreichung')
            ->assertJsonPath('entry.e1a_code', '9230')
            ->assertJsonPath('entry.business_share', 100)
            ->assertJsonPath('entry.amount_cents', 350)
            ->assertJsonPath('entry.business_amount_cents', 350);

        $this->assertDatabaseHas('ea_entries', [
            'id' => $response->json('entry.id'),
            'brand' => BrandRegistry::currentId(),
            'direction' => 'expense',
            'e1a_code' => '9230',
            'business_amount_cents' => 350,
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'created', 'subject_type' => 'ea_entry',
            'subject_id' => $response->json('entry.id'),
        ]);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_store_applies_the_business_share_and_keeps_a_mapped_code(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', [
                'year' => 2026,
                'month' => 11,
                'day' => 3,
                'description' => 'Internet 50 % betrieblich',
                'amount_cents' => 4990,
                'business_share' => 50,
                'e1a_code' => '9160',
            ]);

        $response->assertCreated()
            ->assertJsonPath('entry.e1a_code', '9160')
            ->assertJsonPath('entry.business_amount_cents', 2495);
    }

    /**
     * Interne Ausgaben der Reise tragen die Reise-Kennzahl 9160, alle anderen Arten
     * behalten den Journal-Fallback 9230. Die Ableitung kommt aus der Art des
     * Interne Ausgabes, nicht aus einer Zuordnung im Freitext.
     */
    public function test_store_derives_the_e1a_code_from_the_interne_ausgabe_kind(): void
    {
        $token = $this->tokenFor();

        foreach ([
            'Reisen/Diäten' => '9160',
            'Nächtigung' => '9160',
            'Büromaterialien' => '9230',
        ] as $kind => $expectedCode) {
            $response = $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/interne-ausgaben', array_merge($this->monthPayload(), [
                    'description' => 'Interne Ausgabe '.$kind,
                    'kind_type' => $kind,
                ]));

            $response->assertCreated()
                ->assertJsonPath('entry.kind_type', $kind)
                ->assertJsonPath('entry.e1a_code', $expectedCode);
        }
    }

    public function test_store_rejects_unknown_year_zero_amount_and_invalid_share(): void
    {
        $token = $this->tokenFor();
        $payload = ['year' => 2026, 'month' => 5, 'day' => 5, 'description' => 'Porto', 'amount_cents' => 100];

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', array_merge($payload, ['year' => 2025]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', array_merge($payload, ['amount_cents' => 0]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('amount_cents');
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', array_merge($payload, ['business_share' => 33]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('business_share');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    /** #175: der Dialog spiegelt diese Regeln, der Endpunkt bleibt die letzte Instanz. */
    public function test_store_rejects_missing_description_and_invalid_day(): void
    {
        $token = $this->tokenFor();
        $payload = ['year' => 2026, 'month' => 5, 'day' => 5, 'description' => 'Porto', 'amount_cents' => 100];

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', array_merge($payload, ['description' => '']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('description');
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', array_merge($payload, ['day' => 32]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_interne_ausgabe_requires_authentication(): void
    {
        $this->postJson('/api/management/ea/interne-ausgaben', [
            'year' => 2026, 'month' => 5, 'day' => 5,
            'description' => 'Porto', 'amount_cents' => 100,
        ])->assertUnauthorized();
    }

    /**
     * F10: der Interne Ausgabe ist ein echter, verschlüsselter Beleg. Die
     * Buchung trägt die generierte Belegnummer, der Beleg dieselbe Nummer im
     * selben Brand/Jahr/Monat — und der #91-Gate gibt Signatur und PDF frei.
     */
    public function test_store_persists_an_encrypted_document_that_unlocks_the_month(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', $this->monthPayload());

        $response->assertCreated();

        $entryId = (int) $response->json('entry.id');
        $receiptNo = $response->json('entry.receipt_no');
        $this->assertIsString($receiptNo);
        $this->assertSame('IA-2026-001', $receiptNo);

        $document = $response->json('document');
        $this->assertIsArray($document);
        $this->assertArrayNotHasKey('storage_path', $document);
        $this->assertArrayNotHasKey('path', $document);
        $this->assertSame($receiptNo, $document['receipt_no']);
        $this->assertSame(2026, $document['year']);
        $this->assertSame(5, $document['month']);
        $this->assertSame('application/pdf', $document['mime_type']);
        $this->assertSame('uploaded', $document['status']);

        $this->assertDatabaseHas('ea_entries', [
            'id' => $entryId,
            'brand' => BrandRegistry::currentId(),
            'receipt_no' => $receiptNo,
        ]);
        $this->assertDatabaseHas('ea_documents', [
            'id' => $document['id'],
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => $receiptNo,
        ]);

        // Die Datei liegt als gebundener Chiffre-Envelope, nicht als PDF.
        $stored = EaDocument::forCurrentBrand()->findOrFail($document['id']);
        Storage::disk('local')->assertExists($stored->storage_path);
        $raw = Storage::disk('local')->get($stored->storage_path);
        $this->assertIsString($raw);
        $this->assertStringNotContainsString('%PDF', $raw);

        $plain = app(BoundFileEncryption::class)->read(
            $stored->storage_path,
            BrandRegistry::currentId(),
            (string) $stored->id,
        );
        $this->assertStringStartsWith('%PDF', $plain);

        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'created', 'subject_type' => 'ea_entry', 'subject_id' => $entryId,
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'interne_ausgabe_created',
            'subject_type' => 'ea_document',
            'subject_id' => $document['id'],
        ]);

        // #91: Signatur und Monatsbericht sind jetzt möglich.
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/signatures', [
            'year' => 2026,
            'month' => 5,
            'provider' => 'Externe Signatur',
            'status' => 'signed',
        ])->assertOk()->assertJsonPath('signature.status', 'signed');

        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5')
            ->assertOk();
    }

    /**
     * F10: schlägt die Chiffre-Persistenz fehl, bleibt keine halbe Buchung und
     * kein halber Beleg zurück — und kein Audit-Eintrag.
     */
    public function test_store_leaves_no_entry_or_document_when_the_encrypted_file_cannot_be_written(): void
    {
        $brand = BrandRegistry::currentId();
        // Ein Dateiname dort, wo die Verschlüsselung ihr Verzeichnis erwartet:
        // der Storage-Schreibvorgang scheitert nach dem Anlegen der Zeile.
        Storage::disk('local')->put('ea/'.$brand.'/eigenbeleg', 'blocked');

        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/interne-ausgaben', $this->monthPayload())
            ->assertStatus(500);

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_audit_logs', 0);
    }

    /**
     * D-131/#289: Beleg der Nutzungseinlage und interne Ausgabe haben getrennte
     * Kreise je Brand/Jahr: `ne`/`NE-2026-001` und `ia`/`IA-2026-001`.
     */
    public function test_asset_and_month_vouchers_use_separate_series(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Privates Gut',
            'invoice_no' => 'EB-SERIE-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'method' => 'linear',
        ])->assertCreated();

        $assetNumber = EaAssetYear::forCurrentBrand()->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no;
        $this->assertSame('NE-2026-001', $assetNumber);

        $month = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/interne-ausgaben', $this->monthPayload())
            ->assertCreated()
            ->json('entry.receipt_no');

        $this->assertSame('IA-2026-001', $month);
        $this->assertSame($month, EaDocument::forCurrentBrand()->where('year', 2026)->firstOrFail()->receipt_no);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ia', 'year' => 2026, 'current_value' => 1,
        ]);
    }

    /** #267: mit dem Jahr beginnt ein neuer Zähler bei 001. */
    public function test_a_new_year_starts_again_at_one(): void
    {
        $token = $this->tokenFor();

        foreach ([2026 => 'IA-2026-001', 2027 => 'IA-2027-001'] as $year => $expected) {
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/interne-ausgaben', array_merge($this->monthPayload(), ['year' => $year]))
                ->assertCreated()
                ->assertJsonPath('entry.receipt_no', $expected);

            $this->assertDatabaseHas('ea_number_sequences', [
                'brand' => BrandRegistry::currentId(), 'circle' => 'ia', 'year' => $year, 'current_value' => 1,
            ]);
        }
    }

    /** D-131/#289: jede Marke hat ihren eigenen `ne`-Zähler — auch am Anlagegut-Pfad. */
    public function test_the_series_is_isolated_per_brand(): void
    {
        $this->tokenFor();
        $service = app(EaNutzungseinlageBelegService::class);

        foreach (['rp', 'srp'] as $brand) {
            $asset = EaAsset::create([
                'brand' => $brand,
                'name' => 'Privates Gut '.$brand,
                'invoice_no' => 'EB-BRAND-'.$brand,
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 30,
                'scope' => 'nutzungseinlage',
                'method' => 'linear',
            ]);
            $year = EaAssetYear::create([
                'brand' => $brand,
                'ea_asset_id' => $asset->id,
                'year' => 2026,
                'scope' => 'nutzungseinlage',
                'method' => 'linear',
                'depreciation_cents' => 40000,
                'book_value_cents' => 200000,
                'private_use_percent' => 70,
            ]);

            $this->assertSame('NE-2026-001', $service->createForYear($asset, $year)['nutzungseinlage_beleg']['nutzungseinlage_beleg_no']);
            $this->assertDatabaseHas('ea_number_sequences', [
                'brand' => $brand, 'circle' => 'ne', 'year' => 2026, 'current_value' => 1,
            ]);
        }
    }

    /** #267: eine vorhandene Nummer wird übernommen, ohne einen Zähler zu verbrauchen. */
    public function test_an_existing_receipt_number_is_reused_without_consuming_a_number(): void
    {
        $this->tokenFor();
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 12,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1990,
            'business_amount_cents' => 1990,
            'receipt_no' => 'EB-2026-05-17',
        ]);

        $receiptNumber = new ReflectionMethod(EaInterneAusgabeController::class, 'receiptNumber');

        $this->assertSame('EB-2026-05-17', $receiptNumber->invoke(app(EaInterneAusgabeController::class), $entry));
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'ia', 'year' => 2026,
        ]);
    }
}
