<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaInvoicePreparation;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\Facades\Storage;

/**
 * EAR · E2E-only reset endpoint (#432).
 *
 * The reset is the server-side seam that makes month specs repeatable without
 * `migrate:fresh`. It must delete exactly the target period of the current
 * brand, keep neighbours and other brands untouched, and answer idempotently.
 * The production boundary is tested at the `app()->environment()` guard that
 * both routes and the controller use.
 */
class EaTestStateResetApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
    }

    public function test_reset_month_removes_exactly_the_target_month_of_the_current_brand(): void
    {
        $target = $this->createMonthState(2026, 5, BrandRegistry::currentId());
        $neighbour = $this->createMonthState(2026, 6, BrandRegistry::currentId());
        $foreign = $this->createMonthState(2026, 5, self::OTHER_BRAND);

        $this->postJson('/api/test/ea/reset-month', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('message', 'Der Monat 05/2026 wurde zurückgesetzt.')
            ->assertJsonPath('deleted.entries', 1)
            ->assertJsonPath('deleted.documents', 1)
            ->assertJsonPath('deleted.monthly_reports', 1)
            ->assertJsonPath('deleted.signatures', 1)
            ->assertJsonPath('deleted.warehouse_entries', 1)
            ->assertJsonPath('deleted.travel_trips', 1)
            ->assertJsonPath('deleted.hours', 1)
            ->assertJsonPath('deleted.invoice_preparations', 1);

        $this->assertMonthStateGone($target);
        $this->assertMonthStateIntact($neighbour);
        $this->assertMonthStateIntact($foreign);
    }

    public function test_reset_month_is_idempotent(): void
    {
        $this->createMonthState(2026, 5, BrandRegistry::currentId());

        $this->postJson('/api/test/ea/reset-month', ['year' => 2026, 'month' => 5])->assertOk();

        $this->postJson('/api/test/ea/reset-month', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('deleted.entries', 0)
            ->assertJsonPath('deleted.documents', 0)
            ->assertJsonPath('deleted.monthly_reports', 0)
            ->assertJsonPath('deleted.signatures', 0)
            ->assertJsonPath('deleted.warehouse_entries', 0)
            ->assertJsonPath('deleted.travel_trips', 0)
            ->assertJsonPath('deleted.hours', 0)
            ->assertJsonPath('deleted.invoice_preparations', 0);
    }

    public function test_reset_year_removes_every_month_of_the_current_brand_only(): void
    {
        $january = $this->createMonthState(2026, 1, BrandRegistry::currentId());
        $december = $this->createMonthState(2026, 12, BrandRegistry::currentId());
        $nextYear = $this->createMonthState(2027, 1, BrandRegistry::currentId());
        $foreign = $this->createMonthState(2026, 1, self::OTHER_BRAND);

        $this->postJson('/api/test/ea/reset-year', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('message', 'Das Jahr 2026 wurde zurückgesetzt.')
            ->assertJsonPath('deleted.entries', 2)
            ->assertJsonPath('deleted.documents', 2)
            ->assertJsonPath('deleted.warehouse_entries', 2)
            ->assertJsonPath('deleted.travel_trips', 2)
            ->assertJsonPath('deleted.hours', 2)
            ->assertJsonPath('deleted.invoice_preparations', 2);

        $this->assertMonthStateGone($january);
        $this->assertMonthStateGone($december);
        $this->assertMonthStateIntact($nextYear);
        $this->assertMonthStateIntact($foreign);
    }

    public function test_reset_month_rejects_unknown_periods(): void
    {
        $this->postJson('/api/test/ea/reset-month', ['year' => 2026])
            ->assertUnprocessable();
        $this->postJson('/api/test/ea/reset-month', ['year' => 2026, 'month' => 13])
            ->assertUnprocessable();
        $this->postJson('/api/test/ea/reset-year', [])
            ->assertUnprocessable();
    }

    public function test_reset_routes_are_registered_in_testing_but_refuse_outside_local_and_testing(): void
    {
        $this->assertTrue(Route::has('api.test.ea.reset-month'));
        $this->assertTrue(Route::has('api.test.ea.reset-year'));

        $state = $this->createMonthState(2026, 5, BrandRegistry::currentId());

        $this->app['env'] = 'production';

        try {
            $this->postJson('/api/test/ea/reset-month', ['year' => 2026, 'month' => 5])
                ->assertNotFound();
            $this->postJson('/api/test/ea/reset-year', ['year' => 2026])
                ->assertNotFound();
        } finally {
            $this->app['env'] = 'testing';
        }

        // The refused requests must not touch the data.
        $this->assertMonthStateIntact($state);
    }

    /**
     * @return array{
     *     entry: EaEntry,
     *     document: EaDocument,
     *     report: EaMonthlyReport,
     *     signature: EaSignature,
     *     warehouse: EaWarehouseEntry,
     *     trip: EaTravelTrip,
     *     hour: EaHour,
     *     preparation: EaInvoicePreparation,
     *     asset_year: EaAssetYear
     * }
     */
    private function createMonthState(int $year, int $month, string $brand): array
    {
        $receipt = sprintf('E2E-RESET-%d-%02d-%s', $year, $month, $brand);
        $path = sprintf('ea/%s/receipts/%d-%02d.pdf', $brand, $year, $month);
        $signedPath = sprintf('ea/%s/signed/%d-%02d.pdf', $brand, $year, $month);

        Storage::disk('local')->put($path, 'beleg-'.$brand);
        Storage::disk('local')->put($signedPath, 'signiert-'.$brand);

        $entry = EaEntry::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'day' => 10,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'E2E reset fixture',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => $receipt,
        ]);

        $document = EaDocument::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receipt,
            'original_name' => 'beleg.pdf',
            'storage_path' => $path,
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', $path),
            'status' => 'signed',
            'signed_storage_path' => $signedPath,
            'signed_sha256' => hash('sha256', $signedPath),
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => 12,
            'signed_at' => now(),
        ]);

        EaDocumentOcrAnalysis::create([
            'brand' => $brand,
            'ea_document_id' => $document->id,
            'status' => EaDocumentOcrAnalysis::STATUS_OK,
            'checked_at' => now(),
        ]);

        $assetId = $this->createAssetId($brand);

        EaAssetDocument::create([
            'brand' => $brand,
            'ea_asset_id' => $assetId,
            'ea_document_id' => $document->id,
        ]);

        $report = EaMonthlyReport::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $signature = EaSignature::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'provider' => 'E2E Testprovider',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        EaAuditLog::create([
            'brand' => $brand,
            'action' => 'month_closed',
            'subject_type' => 'ea_monthly_report',
            'subject_id' => $report->id,
            'payload' => ['year' => $year, 'month' => $month],
        ]);

        // Close-gate inputs that the completeness service counts like journal
        // rows: a reset must remove them so the next run of the same period
        // cannot see a missing-receipt blocker from the previous one.
        $warehouse = EaWarehouseEntry::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'day' => 11,
            'description' => 'E2E reset warehouse entry',
            'supplier' => 'E2E reset supplier',
            'expense_kind' => 'Material',
            'amount_cents' => 500,
            'business_share' => 100,
            'receipt_no' => $receipt,
        ]);

        $trip = EaTravelTrip::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receipt,
            'vehicle' => 'PKW',
            'kilometres' => 10,
            'start_km' => 100,
            'end_km' => 110,
            'passengers' => 0,
            'country' => 'Deutschland',
            'purpose' => 'Kundentermin',
            'days' => 1,
            'nights' => 0,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 100,
            'kilometre_cents' => 300,
            'day_cents' => 0,
            'night_cents' => 0,
            'total_cents' => 300,
            'business_cents' => 300,
        ]);

        $hour = EaHour::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'day' => 12,
            'started_at' => sprintf('%04d-%02d-12 09:00:00', $year, $month),
            'minutes' => 60,
            'project' => 'E2E reset',
            'description' => 'E2E reset hour',
        ]);

        $preparation = EaInvoicePreparation::create([
            'brand' => $brand,
            'invoice_number' => 'PREP-'.$receipt,
            'year' => $year,
            'month' => $month,
            'day' => 13,
            'amount_cents' => 1200,
        ]);

        // A booked annual asset row whose AfA entry lives in this period. The
        // FK only nulls the id on delete, so the reset has to unbook the row
        // itself while keeping it.
        $assetYear = EaAssetYear::create([
            'brand' => $brand,
            'ea_asset_id' => $assetId,
            'year' => $year,
            'scope' => 'business',
            'method' => 'linear',
            'depreciation_cents' => 1000,
            'book_value_cents' => 9000,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 1000,
            'status' => 'booked',
            'ea_entry_id' => $entry->id,
            'booked_at' => now(),
        ]);

        return [
            'entry' => $entry,
            'document' => $document,
            'report' => $report,
            'signature' => $signature,
            'warehouse' => $warehouse,
            'trip' => $trip,
            'hour' => $hour,
            'preparation' => $preparation,
            'asset_year' => $assetYear,
        ];
    }

    private function createAssetId(string $brand): int
    {
        return (int) EaAsset::create([
            'brand' => $brand,
            'name' => 'E2E reset asset',
            'supplier' => 'E2E reset supplier',
            'scope' => 'business',
            'business_share' => 100,
            'purchase_date' => '2026-01-15',
            'cost_cents' => 10000,
            'useful_life_years' => 3,
            'method' => 'linear',
        ])->id;
    }

    /**
     * @param  array<string, mixed>  $state
     */
    private function assertMonthStateGone(array $state): void
    {
        $this->assertDatabaseMissing('ea_entries', ['id' => $state['entry']->id]);
        $this->assertDatabaseMissing('ea_documents', ['id' => $state['document']->id]);
        $this->assertDatabaseMissing('ea_monthly_reports', ['id' => $state['report']->id]);
        $this->assertDatabaseMissing('ea_signatures', ['id' => $state['signature']->id]);
        $this->assertDatabaseMissing('ea_warehouse_entries', ['id' => $state['warehouse']->id]);
        $this->assertDatabaseMissing('ea_travel_trips', ['id' => $state['trip']->id]);
        $this->assertDatabaseMissing('ea_hours', ['id' => $state['hour']->id]);
        $this->assertDatabaseMissing('ea_invoice_preparations', ['id' => $state['preparation']->id]);
        $this->assertDatabaseMissing('ea_document_ocr_analyses', ['ea_document_id' => $state['document']->id]);
        $this->assertDatabaseMissing('ea_asset_documents', ['ea_document_id' => $state['document']->id]);
        $this->assertDatabaseMissing('ea_audit_logs', ['subject_type' => 'ea_monthly_report', 'subject_id' => $state['report']->id]);
        // The annual row survives, but no longer points at the deleted entry
        // and looks exactly like a year that was never booked.
        $this->assertDatabaseHas('ea_asset_years', [
            'id' => $state['asset_year']->id,
            'ea_entry_id' => null,
            'status' => 'planned',
            'booked_at' => null,
        ]);
        $this->assertTrue(Storage::disk('local')->missing($state['document']->storage_path));
        $this->assertTrue(Storage::disk('local')->missing((string) $state['document']->signed_storage_path));
    }

    /**
     * @param  array<string, mixed>  $state
     */
    private function assertMonthStateIntact(array $state): void
    {
        $this->assertDatabaseHas('ea_entries', ['id' => $state['entry']->id]);
        $this->assertDatabaseHas('ea_documents', ['id' => $state['document']->id]);
        $this->assertDatabaseHas('ea_monthly_reports', ['id' => $state['report']->id]);
        $this->assertDatabaseHas('ea_signatures', ['id' => $state['signature']->id]);
        $this->assertDatabaseHas('ea_warehouse_entries', ['id' => $state['warehouse']->id]);
        $this->assertDatabaseHas('ea_travel_trips', ['id' => $state['trip']->id]);
        $this->assertDatabaseHas('ea_hours', ['id' => $state['hour']->id]);
        $this->assertDatabaseHas('ea_invoice_preparations', ['id' => $state['preparation']->id]);
        $this->assertDatabaseHas('ea_document_ocr_analyses', ['ea_document_id' => $state['document']->id]);
        $this->assertDatabaseHas('ea_asset_years', [
            'id' => $state['asset_year']->id,
            'ea_entry_id' => $state['entry']->id,
            'status' => 'booked',
        ]);
        $this->assertTrue(Storage::disk('local')->exists($state['document']->storage_path));
        $this->assertTrue(Storage::disk('local')->exists((string) $state['document']->signed_storage_path));
    }
}
