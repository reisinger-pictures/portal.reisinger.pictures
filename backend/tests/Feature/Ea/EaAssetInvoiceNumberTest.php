<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaKindService;
use App\Support\BrandRegistry;

/**
 * #211: `invoice_no` ist die serverseitig vergebene, schreibgeschützte
 * Belegnummer `ANG-<Jahr>-<NNNN}`; die Lieferanten-Rechnungsnummer liegt in
 * `supplier_invoice_no`. Bestandsnummern werden nicht umgeschrieben.
 */
class EaAssetInvoiceNumberTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function createViaApi(string $token, array $overrides = []): array
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', array_merge([
            'name' => 'Testgut',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 10,
            'business_share' => 100,
            'method' => 'linear',
        ], $overrides));

        $response->assertCreated();

        return $response->json('asset');
    }

    public function test_creation_without_a_number_assigns_consecutive_ang_numbers(): void
    {
        $token = $this->tokenFor();

        $first = $this->createViaApi($token, [
            'name' => 'Erstes Gut',
            'supplier_invoice_no' => 'LIEF-4711',
        ]);
        $second = $this->createViaApi($token, ['name' => 'Zweites Gut']);

        $this->assertSame('ANG-2026-0001', $first['invoice_no']);
        $this->assertSame('LIEF-4711', $first['supplier_invoice_no']);
        $this->assertSame('ANG-2026-0002', $second['invoice_no']);
        $this->assertNull($second['supplier_invoice_no']);
        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($first['id'])->invoice_no);
    }

    public function test_the_number_uses_the_purchase_year_and_is_isolated_per_brand(): void
    {
        $token = $this->tokenFor();

        $older = $this->createViaApi($token, [
            'name' => 'Altjahr',
            'purchase_date' => '2025-03-10',
        ]);
        $current = $this->createViaApi($token);

        $this->assertSame('ANG-2025-0001', $older['invoice_no']);
        $this->assertSame('ANG-2026-0001', $current['invoice_no']);

        // Ein anderer Brand beginnt im selben Jahr bei 1; der Kreis `ang`
        // teilt sich weder mit `eb`/`r` noch mit anderen Marken.
        $foreign = app(EaAssetCreationService::class)->create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdmarke',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-02-15',
            'cost_cents' => 100000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ], null);

        $this->assertSame('ANG-2026-0001', $foreign->invoice_no);
        $this->assertSame(3, EaNumberSequence::count());
        foreach ([
            [BrandRegistry::currentId(), 2025],
            [BrandRegistry::currentId(), 2026],
            [self::OTHER_BRAND, 2026],
        ] as [$brand, $year]) {
            $this->assertSame(1, EaNumberSequence::where('brand', $brand)
                ->where('circle', 'ang')->where('year', $year)->count());
        }
    }

    public function test_an_explicit_legacy_number_is_kept_byte_identical_and_does_not_move_the_counter(): void
    {
        $token = $this->tokenFor();

        $legacy = $this->createViaApi($token, ['name' => 'Altbestand', 'invoice_no' => 'RF 16mm']);
        $next = $this->createViaApi($token, ['name' => 'Neues Gut']);

        $this->assertSame('RF 16mm', $legacy['invoice_no']);
        $this->assertSame('RF 16mm', EaAsset::findOrFail($legacy['id'])->invoice_no);
        $this->assertSame('ANG-2026-0001', $next['invoice_no']);
    }

    public function test_an_explicit_ang_number_raises_the_counter_and_grows_past_four_digits(): void
    {
        $token = $this->tokenFor();

        $this->createViaApi($token, ['name' => 'Import', 'invoice_no' => 'ANG-2026-9999']);
        $next = $this->createViaApi($token, ['name' => 'Danach']);

        $this->assertSame('ANG-2026-10000', $next['invoice_no']);
        $this->assertSame(10000, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2026)->value('current_value'));
    }

    public function test_an_update_cannot_change_the_assigned_number_but_saves_the_supplier_number(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createViaApi($token);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/assets/'.$asset['id'], [
                'name' => 'Korrigiert',
                'invoice_no' => 'GEAENDERT',
                'supplier_invoice_no' => 'RE-2026-77',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 200000,
                'useful_life_years' => 10,
                'business_share' => 100,
                'method' => 'linear',
            ])->assertOk();

        $this->assertSame('ANG-2026-0001', $response->json('asset.invoice_no'));
        $this->assertSame('RE-2026-77', $response->json('asset.supplier_invoice_no'));
        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($asset['id'])->invoice_no);
    }

    public function test_a_split_asset_gets_an_ang_number_and_keeps_the_document_and_its_withdrawal(): void
    {
        $token = $this->tokenFor();
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LIEF-SPLIT-1',
            'original_name' => 'LIEF-SPLIT-1.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/LIEF-SPLIT-1.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'LIEF-SPLIT-1'),
            'total_cents' => 200000,
            'status' => 'uploaded',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/'.$document->id.'/positions', [
                'positions' => [[
                    'name' => 'Gut A',
                    'label' => 'A Position',
                    'amount_cents' => 200000,
                    'business_share' => 70,
                    'useful_life_years' => 5,
                    'method' => 'linear',
                ]],
            ])->assertCreated();

        $asset = EaAsset::forCurrentBrand()->firstOrFail();
        $this->assertSame('ANG-2026-0001', $asset->invoice_no);
        $this->assertSame('LIEF-SPLIT-1', $asset->supplier_invoice_no);
        $this->assertSame([$document->id], EaAssetDocument::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->pluck('ea_document_id')->map('intval')->all());

        $entry = EaEntry::forCurrentBrand()->where('kind_type', EaEntnahmeService::KIND)->firstOrFail();
        $this->assertSame($asset->invoice_no, $entry->receipt_no);
        $this->assertSame(
            (int) $entry->id,
            app(EaEntnahmeService::class)->status($asset)['entry_id'],
        );
    }

    public function test_an_ang_prefix_is_rejected_as_a_manual_entry_receipt_number(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 5,
                'day' => 15,
                'direction' => 'expense',
                'kind_type' => 'Bürobedarf',
                'description' => 'Reservierter Kreis',
                'business_share' => 100,
                'amount_cents' => 1000,
                'receipt_no' => 'ang-2026-0001',
            ])->assertUnprocessable()
            ->assertJsonPath('errors.receipt_no.0', 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.');

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /**
     * @return array<string, mixed>
     */
    private function entnahmePayload(string $receiptNo): array
    {
        return [
            'year' => 2026,
            'month' => 5,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: Gut',
            'business_share' => 100,
            'amount_cents' => 72000,
            'receipt_no' => $receiptNo,
        ];
    }

    private function storedEntnahme(): EaEntry
    {
        // Die automatische Entnahme trägt die ANG-Nummer des Guts; der
        // Bearbeiten-Dialog muss sie unverändert zurücksenden dürfen.
        app(EaKindService::class)->save([
            'expense' => [],
            'income' => [['type' => 'Entnahme', 'e1a' => '9040', 'share_percent' => null]],
        ]);

        return EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: Gut',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 72000,
            'business_amount_cents' => 72000,
            'receipt_no' => 'ANG-2026-0001',
        ]);
    }

    public function test_an_unchanged_ang_receipt_number_can_be_saved_on_an_entnahme(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntnahme();

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entnahmePayload('ANG-2026-0001'))
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', 'ANG-2026-0001');

        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
    }

    public function test_changing_an_entnahme_receipt_number_to_another_ang_number_is_still_rejected(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntnahme();

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entnahmePayload('ang-2026-0002'))
            ->assertUnprocessable()
            ->assertJsonPath('errors.receipt_no.0', 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.');

        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
    }
}
