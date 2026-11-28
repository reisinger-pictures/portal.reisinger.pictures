<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * #98 / D-100: Wareneingänge zählen für Signatur, Monatsbericht und
 * Berichtigungs-PDF wie Journalbuchungen. Ein Wareneingang ohne passenden
 * Beleg im selben Monat blockiert; die Ausnahme für Systembuchungen
 * (AfA `AV-…`, Gruppe `GR-…`) bleibt auf Journalzeilen beschränkt.
 */
class EaWarehouseCompletenessApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    private function warehouse(
        ?string $receiptNo = 'W-1',
        ?string $brand = null,
        int $year = 2026,
        int $month = 5,
    ): EaWarehouseEntry {
        return EaWarehouseEntry::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'day' => 6,
            'description' => 'Wareneingang Druckpapier',
            'supplier' => 'Papier Großhandel',
            'expense_kind' => 'Material',
            'business_share' => 100,
            'amount_cents' => 1000,
            'receipt_no' => $receiptNo,
        ]);
    }

    private function entry(string $receiptNo, string $kindType = 'Material', ?string $brand = null, ?int $id = null): EaEntry
    {
        $attributes = [
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'direction' => 'expense',
            'kind_type' => $kindType,
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'description' => 'Buchung',
            'receipt_no' => $receiptNo,
        ];

        $entry = new EaEntry($attributes);
        if ($id !== null) {
            // `id` ist nicht fillable: direkt setzen, damit beide Zeilen
            // bewusst dieselbe ID haben.
            $entry->id = $id;
        }
        $entry->save();

        return $entry;
    }

    private function document(string $receiptNo, ?string $brand = null, int $year = 2026, int $month = 5): EaDocument
    {
        return EaDocument::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/'.($brand ?? BrandRegistry::currentId()).'/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_pad($receiptNo, 64, '0'),
            'status' => 'uploaded',
        ]);
    }

    /** @param array<string, mixed> $overrides */
    private function sign(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', array_merge([
                'year' => 2026,
                'month' => 5,
                'provider' => 'TestSign',
                'status' => 'signed',
            ], $overrides));
    }

    public function test_a_warehouse_entry_without_a_document_blocks_the_signature(): void
    {
        $this->warehouse('W-1');

        $response = $this->sign($this->tokenFor());

        $response->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['W-1'])
            ->assertJsonPath('count', 1);
        $this->assertDatabaseCount('ea_signatures', 0);
    }

    public function test_a_warehouse_entry_without_a_receipt_no_falls_back_to_its_id(): void
    {
        $warehouse = $this->warehouse('');

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', [$warehouse->id])
            ->assertJsonPath('count', 1);
    }

    /** Die Rückfallschlüssel sind quellenpräfigiert: gleiche IDs dürfen nicht verschmelzen. */
    public function test_a_journal_and_a_warehouse_row_with_the_same_id_are_both_missing(): void
    {
        $warehouse = $this->warehouse('');
        $entry = $this->entry('', 'Material', null, (int) $warehouse->id);

        $this->assertSame($warehouse->id, $entry->id);

        // Zwei Zeilen, zwei verschiedene Fallback-Keys (`entry:id:` und
        // `warehouse:id:`): vor der Präfigierung überschrieb eine die andere.
        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('count', 2)
            ->assertJsonPath('missing_receipts', [$warehouse->id, $entry->id]);
    }

    public function test_a_warehouse_entry_document_in_the_same_month_satisfies_the_gate(): void
    {
        $this->warehouse('W-2');
        $this->document('W-2');

        $this->sign($this->tokenFor())->assertOk()->assertJsonPath('signature.status', 'signed');
    }

    public function test_a_warehouse_document_from_another_brand_does_not_satisfy_the_gate(): void
    {
        $this->warehouse('W-3');
        $this->document('W-3', brand: self::OTHER_BRAND);

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['W-3']);
    }

    public function test_a_warehouse_document_from_another_month_does_not_satisfy_the_gate(): void
    {
        $this->warehouse('W-4');
        $this->document('W-4', month: 6);

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['W-4']);
    }

    public function test_a_warehouse_entry_of_another_brand_does_not_block(): void
    {
        $this->warehouse('W-5', brand: self::OTHER_BRAND);

        $this->sign($this->tokenFor())->assertOk();
    }

    public function test_the_monthly_pdf_is_blocked_by_an_open_warehouse_entry(): void
    {
        $this->warehouse('W-6');
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=5')
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['W-6'])
            ->assertJsonPath('count', 1);
    }

    public function test_the_monthly_correction_is_blocked_by_an_open_warehouse_entry(): void
    {
        $this->warehouse('W-7');
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'monthly',
                'year' => 2026,
                'month' => 5,
            ])
            ->assertUnprocessable()
            ->assertJsonPath('action', 'missing_receipts')
            ->assertJsonPath('missing_receipts', ['W-7'])
            ->assertJsonPath('count', 1);

        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_journal_and_warehouse_rows_are_reported_together_and_sorted(): void
    {
        $this->entry('R-9');
        $this->warehouse('W-2');

        $this->sign($this->tokenFor())
            ->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-9', 'W-2'])
            ->assertJsonPath('count', 2);
    }

    public function test_system_entries_stay_exempt_while_a_complete_warehouse_entry_counts(): void
    {
        // AfA- und Gruppenbuchungen entstehen aus ihrem eigenen Stamm, nicht
        // aus einem Beleg; der Wareneingang braucht seinen Beleg.
        $this->entry('AV-1-2026', 'AfA');
        $this->entry('GR-1');
        $this->warehouse('W-8');
        $this->document('W-8');

        $this->sign($this->tokenFor())->assertOk();
    }
}
