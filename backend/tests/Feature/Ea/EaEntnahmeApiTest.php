<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaEntnahmeService;
use App\Support\BrandRegistry;

/** EUE-055: automatische Entnahme-Einnahmebuchung bei Anschaffung. */
class EaEntnahmeApiTest extends EaBookkeepingTestCase
{
    /**
     * D-85/D-130: nur gemischte Betriebsgüter (55–95 %) buchen die Entnahme;
     * das private Verzeichnis (≤ 50 %) dokumentiert ausschließlich im Beleg der Nutzungseinlage.
     */
    public function test_a_mixed_share_entnahme_stays_numberless_until_closing_preparation_assigns_the_asset_number(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Teilprivates Gut',
            'invoice_no' => 'ENT-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 55,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        // #384: Gut und Entnahme entstehen ohne Nummer; die Entnahme hängt
        // am stabilen `external_id` aus Anlagegut-ID, Position und Jahr.
        $response->assertJsonPath('asset.invoice_no', null);
        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail();
        $this->assertNull($entry->receipt_no);
        $this->assertSame(
            'entnahme:'.$response->json('asset.id').':-:2026',
            $entry->external_id,
        );
        $this->assertSame('income', $entry->direction);
        $this->assertSame('Entnahme', $entry->kind_type);
        $this->assertSame('Entnahme', $entry->category);
        $this->assertSame('9040', $entry->e1a_code);
        $this->assertSame(2026, (int) $entry->year);
        $this->assertSame(1, (int) $entry->month);
        $this->assertSame(15, (int) $entry->day);
        $this->assertSame(100, (int) $entry->business_share);
        // 240000 ct × 45 % privat = 108000 ct, ganzzahlige Cent.
        $this->assertSame(108000, (int) $entry->amount_cents);
        $this->assertSame(108000, (int) $entry->business_amount_cents);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());

        $response->assertJsonPath('asset.entnahme.done', true);
        $response->assertJsonPath('asset.entnahme.entry_id', $entry->id);
        $response->assertJsonPath('asset.entnahme.amount_cents', 108000);

        // Die Abschlussvorbereitung zieht die ANG-Nummer an beiden Zeilen nach.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 1);
        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
        $this->assertSame('ANG-2026-0001', $asset->invoice_no);
        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
        $this->assertSame('entnahme:'.$asset->id.':-:2026', $entry->fresh()->external_id);
    }

    /** D-107: die Entnahme ist eine Systembuchung ohne CATEGORY-Hinweis. */
    public function test_the_entnahme_has_no_category_badge(): void
    {
        $token = $this->tokenFor();
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Teilprivates Gut',
            'invoice_no' => 'ENT-BADGE-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 55,
            'method' => 'linear',
        ])->assertCreated();

        $entries = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026&month=1')
            ->assertOk()
            ->json('entries');

        $entry = collect($entries)->firstWhere('kind_type', 'Entnahme');
        $this->assertNotNull($entry);
        $this->assertSame('Entnahme', $entry['category']);

        $failed = array_column(array_filter(
            $entry['checks'],
            static fn (array $check): bool => ! $check['ok'],
        ), 'code');
        $this->assertNotContains('CATEGORY', $failed);
    }

    public function test_a_fully_business_asset_gets_no_entnahme_entry(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Betriebliches Gut',
            'invoice_no' => 'ENT-2',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $response->assertJsonPath('asset.entnahme.done', false);
        $response->assertJsonPath('asset.entnahme.entry_id', null);
    }

    /**
     * #241/P3-7: 2025 ist ein Regeljahr, kein Buchungsjahr. Der AfA-Plan folgt
     * dem Kaufdatum, eine Einnahme im Journal entsteht dafür nicht.
     */
    public function test_a_purchase_in_2025_creates_a_plan_but_no_entnahme(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Altbestand 2025',
            'invoice_no' => 'ENT-2025',
            'supplier' => 'Lieferant',
            'purchase_date' => '2025-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 55,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
        $this->assertSame([2025, 2026, 2027], $asset->years()->pluck('year')->all());
        $this->assertGreaterThan(0, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('receipt_no', 'ENT-2025')->count());
        $response->assertJsonPath('asset.entnahme.done', false);
    }

    public function test_a_legacy_asset_without_entnahme_raises_eue_055_but_is_not_blocked(): void
    {
        $asset = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Altgut',
            'invoice_no' => 'ENT-3',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 55,
            'scope' => 'business',
            'method' => 'linear',
        ]);

        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $response->assertOk();
        $row = collect($response->json('assets'))->firstWhere('id', $asset->id);
        $this->assertContains('EUE-055', array_column($row['warnings'], 'code'));
        $this->assertFalse($row['entnahme']['done']);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_a_deleted_split_entnahme_is_missing_only_for_its_own_position(): void
    {
        $token = $this->tokenFor();
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 5,
            'receipt_no' => 'ENT-SPLIT',
            'original_name' => 'ENT-SPLIT.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/ENT-SPLIT.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'ENT-SPLIT'),
            'total_cents' => 300000,
            'status' => 'uploaded',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/'.$document->id.'/positions', [
                'positions' => [
                    [
                        'name' => 'Gut A', 'label' => 'A Position', 'amount_cents' => 200000,
                        'business_share' => 55, 'useful_life_years' => 3, 'method' => 'linear',
                    ],
                    [
                        'name' => 'Gut B', 'label' => 'B Position', 'amount_cents' => 100000,
                        'business_share' => 55, 'useful_life_years' => 3, 'method' => 'linear',
                    ],
                ],
            ])->assertCreated();

        $assets = EaAsset::forCurrentBrand()->orderBy('id')->get()->keyBy('name');
        $service = app(EaEntnahmeService::class);
        // #384: jede Position hat ihren eigenen stabilen Entnahme-Schlüssel
        // (und später ihre eigene ANG-Nummer); nur die gelöschte Entnahme
        // darf EUE-055 auslösen.
        $entryA = EaEntry::forCurrentBrand()->findOrFail((int) $service->status($assets['Gut A'])['entry_id']);
        $this->assertStringContainsString('Gut A', (string) $entryA->description);
        $entryA->delete();
        $this->assertFalse($service->status($assets['Gut A'])['done']);
        $this->assertTrue($service->status($assets['Gut B'])['done']);
        $this->assertSame(45000, $service->status($assets['Gut B'])['amount_cents']);

        $rows = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/assets')->assertOk()->json('assets');
        $rowA = collect($rows)->firstWhere('id', $assets['Gut A']->id);
        $rowB = collect($rows)->firstWhere('id', $assets['Gut B']->id);
        $this->assertContains('EUE-055', array_column($rowA['warnings'], 'code'));
        $this->assertNotContains('EUE-055', array_column($rowB['warnings'], 'code'));
    }

    public function test_foreign_brand_receipt_numbers_do_not_count_as_entnahme(): void
    {
        EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdgut',
            'invoice_no' => 'ENT-4',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);
        EaEntry::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026, 'month' => 1, 'day' => 15,
            'direction' => 'income', 'kind_type' => 'Entnahme', 'category' => 'Entnahme',
            'business_share' => 100, 'amount_cents' => 168000,
            'business_amount_cents' => 168000, 'receipt_no' => 'ENT-4',
        ]);

        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Eigenes Gut',
            'invoice_no' => 'ENT-4',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 55,
            'method' => 'linear',
        ]);
        $response->assertCreated();
        $response->assertJsonPath('asset.entnahme.done', true);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }
}
