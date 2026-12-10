<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Exceptions\EaDocumentPositionException;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaEntnahmeService;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/** Portal #59/D-90: 1 Beleg → N Items und N Belege → 1 Gruppe. */
class EaDocumentPositionApiTest extends EaBookkeepingTestCase
{
    public function test_one_document_splits_into_two_independently_billed_assets(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-SPLIT-1', 320000);

        $this->split($token, $document, [
            $this->position('Objektiv', 240000),
            $this->position('Blende', 60000),
        ])->assertCreated()
            ->assertJsonPath('document.allocated_cents', 300000)
            ->assertJsonPath('document.remaining_cents', 20000);

        $assets = EaAsset::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $assets);
        $this->assertSame([240000, 60000], $assets->pluck('cost_cents')->map(static fn (mixed $c): int => (int) $c)->all());

        foreach ($assets as $asset) {
            // #211/#384: der Quellbeleg bleibt als Lieferantennummer erhalten;
            // das Gut entsteht ohne `ANG-`Nummer — sie vergibt die
            // Abschlussvorbereitung.
            $this->assertNull($asset->invoice_no);
            $this->assertSame('R-SPLIT-1', $asset->supplier_invoice_no);
            $this->assertNull($asset->ea_asset_group_id);
            $this->assertCount(3, $asset->years);
            // #383/#384: genau 0 % betrieblich ist rein privat — kein Beleg,
            // keine Nummer, auch nicht in der Vorbereitung.
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_created_at')->count());
        }

        // #82/#383: beide Positionen sind privat (0 % betrieblich) und
        // erzeugen keine Entnahme-Buchung.
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('kind_type', 'Entnahme')
            ->count());

        // Die Vorbereitung vergibt jedem Gut eine eigene `ANG-`Nummer; die
        // 0-%-Regel (#383) sperrt weiterhin nur den Eigenbeleg (`NE`).
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 2)->assertJsonPath('prepared.ne', 0);
        $numbers = $assets->fresh()->pluck('invoice_no')->all();
        foreach ($numbers as $number) {
            $this->assertMatchesRegularExpression('/^ANG-2026-\d{4}$/', (string) $number);
        }
        $this->assertCount(2, array_unique($numbers));

        $listed = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents')
            ->assertOk()
            ->json('documents.0');
        $this->assertSame(320000, $listed['total_cents']);
        $this->assertSame(300000, $listed['allocated_cents']);
        $this->assertSame(20000, $listed['remaining_cents']);
        $this->assertCount(2, $listed['positions']);
        $this->assertArrayNotHasKey('storage_path', $listed);
        $this->assertSame([], $listed['linked_entry_ids']);
    }

    public function test_over_allocation_is_refused(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-OVER', 100000);

        $this->split($token, $document, [
            $this->position('Erste', 60000),
            $this->position('Zweite', 40001),
        ])->assertUnprocessable()->assertJsonPath('error', 'Die Summe der Positionen darf den Belegbetrag nicht überschreiten.');

        $this->assertSame(0, EaAsset::forCurrentBrand()->count());
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->count());
        $this->assertSame(100000, (int) $document->fresh()->total_cents);
    }

    public function test_a_second_split_of_the_same_document_is_refused(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-DOUBLE', 100000);

        $this->split($token, $document, [$this->position('Erste', 60000)])->assertCreated();
        $this->split($token, $document, [$this->position('Zweite', 40000)])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Dieser Beleg wurde bereits aufgeteilt. Eine zweite Aufteilung ist nicht zulässig.');

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
    }

    public function test_a_document_linked_to_a_booking_refuses_a_split(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-LINKED', 100000);
        $entry = $this->bookingFor('R-LINKED');

        // Dieselbe Sicht wie im Panel: die Buchung ist über die Belegnummer verknüpft.
        $listed = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents')
            ->assertOk()
            ->json('documents.0');
        $this->assertSame([(int) $entry->id], $listed['linked_entry_ids']);

        $assetsBefore = EaAsset::forCurrentBrand()->count();
        $pivotsBefore = EaAssetDocument::forCurrentBrand()->count();

        $this->split($token, $document, [$this->position('Kamera', 100000)])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::LINKED_DOCUMENT_MESSAGE);

        $this->assertSame($assetsBefore, EaAsset::forCurrentBrand()->count());
        $this->assertSame($pivotsBefore, EaAssetDocument::forCurrentBrand()->count());
        $this->assertSame(0, EaAsset::forCurrentBrand()->where('name', 'Kamera')->count());
    }

    public function test_a_document_without_receipt_number_can_still_be_split(): void
    {
        $token = $this->tokenFor();
        $document = $this->document(null, 100000);

        $this->split($token, $document, [$this->position('Kamera', 100000)])->assertCreated();

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());
    }

    public function test_a_foreign_brand_booking_does_not_block_a_split(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-FOREIGN-LINKED', 100000);
        $this->bookingFor('R-FOREIGN-LINKED', self::OTHER_BRAND);

        $this->split($token, $document, [$this->position('Kamera', 100000)])->assertCreated();

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());
        $this->assertSame(0, EaEntry::where('receipt_no', 'R-FOREIGN-LINKED')
            ->where('brand', BrandRegistry::currentId())->count());
    }

    public function test_deleting_a_position_removes_only_the_link(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-DELETE', 320000);
        $this->split($token, $document, [
            $this->position('Objektiv', 240000),
            $this->position('Blende', 60000),
        ])->assertCreated();

        $pivot = EaAssetDocument::forCurrentBrand()->where('amount_cents', 240000)->firstOrFail();
        $assetId = (int) $pivot->ea_asset_id;

        $this->withHeaders($this->bearer($token))
            ->deleteJson('/api/management/ea/documents/positions/'.$pivot->id)
            ->assertOk();

        $this->assertNull(EaAssetDocument::find($pivot->id));
        $asset = EaAsset::forCurrentBrand()->findOrFail($assetId);
        $this->assertSame(240000, (int) $asset->cost_cents);
        // #383/#384: 0 % betrieblich bleibt ohne Beleg und ohne Nummer.
        $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->whereIn('receipt_no', EaAsset::forCurrentBrand()->pluck('invoice_no')->all())
            ->where('kind_type', 'Entnahme')->count());

        $positions = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents/'.$document->id.'/positions')
            ->assertOk()
            ->json('document');
        $this->assertCount(1, $positions['positions']);
        $this->assertSame(60000, $positions['allocated_cents']);
        $this->assertSame(260000, $positions['remaining_cents']);
    }

    public function test_two_documents_merge_into_one_business_group_with_a_single_withdrawal(): void
    {
        $token = $this->tokenFor();
        $first = $this->document('R-MERGE-1', 240000);
        $second = $this->document('R-MERGE-2', 60000);

        $this->split($token, $first, [$this->position('Objektiv', 240000, 100)])->assertCreated();
        $this->split($token, $second, [$this->position('Blende', 60000, 100)])->assertCreated();

        $groupId = $this->createGroup($token, 'Merge-Set', 60);
        $this->assignGroup($token, $first, $groupId)->assertOk();
        $response = $this->assignGroup($token, $second, $groupId)->assertOk();

        $this->assertSame(
            [$first->id, $second->id],
            array_map(static fn (mixed $id): int => (int) $id, $response->json('group.document_ids')),
        );
        $this->assertSame(0, EaAsset::forCurrentBrand()->whereNull('ea_asset_group_id')->count());

        $entnahmen = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entnahmen);
        $this->assertSame('GR-'.$groupId, $entnahmen->first()->receipt_no);
        $this->assertSame(120000, (int) $entnahmen->first()->amount_cents);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->whereIn('receipt_no', ['R-MERGE-1', 'R-MERGE-2'])
            ->where('kind_type', 'Entnahme')->count());
    }

    public function test_two_documents_merge_into_one_private_group_with_one_nutzungseinlage_beleg_per_year(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $first = $this->document('R-PRIV-1', 240000, 2024);
        $second = $this->document('R-PRIV-2', 60000, 2024);

        $this->split($token, $first, [$this->position('Objektiv', 240000, 100)])->assertCreated();
        $this->split($token, $second, [$this->position('Blende', 60000, 100)])->assertCreated();

        $groupId = $this->createGroup($token, 'Privat-Merge', 30);
        $this->assignGroup($token, $first, $groupId)->assertOk();
        $this->assignGroup($token, $second, $groupId)->assertOk();

        $group = EaAssetGroup::findOrFail($groupId);
        $this->assertCount(3, $group->years);
        foreach ($group->years as $year) {
            // #384: die Gruppenbelege entstehen ohne Nummer.
            $this->assertNull($year->nutzungseinlage_beleg_no);
            $this->assertSame(30000, (int) $year->nutzungseinlage_beleg_cents);
        }

        // Nur das Buchungsjahr 2026 wird vorbereitet; 2024/2025 bleiben offen.
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepare(2026)['ne_group']);
        $this->assertStringStartsWith('NE-2026-', (string) $group->years()->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->assertNull($group->years()->where('year', 2024)->firstOrFail()->nutzungseinlage_beleg_no);

        foreach (EaAsset::forCurrentBrand()->get() as $asset) {
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        }
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
    }

    public function test_a_booked_year_refuses_group_assignment(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-BOOKED', 100000);
        $this->split($token, $document, [$this->position('Gebucht', 100000, 100)])->assertCreated();

        $asset = EaAsset::forCurrentBrand()->firstOrFail();
        $asset->years()->first()->update(['status' => 'booked']);
        $groupId = $this->createGroup($token, 'Sperr-Set', 60);

        $this->assignGroup($token, $document, $groupId)->assertUnprocessable();
        $this->assertNull($asset->fresh()->ea_asset_group_id);
    }

    public function test_switching_from_a_group_with_a_booked_member_is_refused(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-BOOKED-SWITCH', 240000, 2024);
        $this->split($token, $document, [$this->position('Gebucht', 240000)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();
        $oldGroup = $this->createGroup($token, 'Alt', 60);
        $this->assignGroup($token, $document, $oldGroup)->assertOk();
        $asset->years()->first()->update(['status' => 'booked']);
        $newGroup = $this->createGroup($token, 'Neu', 70);

        $this->assignGroup($token, $document, $newGroup)
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame($oldGroup, (int) $asset->fresh()->ea_asset_group_id);
        $this->assertSame(
            [(int) $asset->id],
            array_map('intval', EaAssetGroup::findOrFail($oldGroup)->assets()->pluck('id')->all()),
        );
    }

    public function test_detaching_a_group_with_a_booked_member_is_refused(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-BOOKED-DETACH', 240000, 2024);
        $this->split($token, $document, [$this->position('Gebucht', 240000)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assignGroup($token, $document, $groupId)->assertOk();
        $asset->years()->first()->update(['status' => 'booked']);

        $this->assignGroup($token, $document, null)
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('receipt_no', 'R-BOOKED-DETACH')->where('kind_type', 'Entnahme')->count());
    }

    public function test_foreign_brand_document_and_group_are_not_found(): void
    {
        $token = $this->tokenFor();
        $foreignDocument = $this->document('R-FOREIGN', 100000, 2026, self::OTHER_BRAND);
        $foreignGroup = EaAssetGroup::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdgruppe',
            'business_share' => 60,
        ]);
        $ownDocument = $this->document('R-OWN', 100000);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents/'.$foreignDocument->id.'/positions')
            ->assertNotFound();
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/'.$foreignDocument->id.'/positions', [
                'positions' => [$this->position('Fremd', 100000)],
            ])->assertNotFound();
        $this->assignGroup($token, $foreignDocument, null)->assertNotFound();
        $this->assignGroup($token, $ownDocument, (int) $foreignGroup->id)->assertNotFound();

        $this->assertSame(0, EaAsset::forCurrentBrand()->count());
    }

    public function test_detaching_a_group_restores_individual_bookkeeping(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-DETACH', 300000, 2024);
        $this->split($token, $document, [
            $this->position('Objektiv', 240000),
            $this->position('Blende', 60000),
        ])->assertCreated();

        $groupId = $this->createGroup($token, 'Detach-Set', 30);
        $this->assignGroup($token, $document, $groupId)->assertOk();

        foreach (EaAsset::forCurrentBrand()->get() as $asset) {
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        }
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('receipt_no', 'R-DETACH')->where('kind_type', 'Entnahme')->count());

        $this->assignGroup($token, $document, null)->assertOk();

        foreach (EaAsset::forCurrentBrand()->get() as $asset) {
            $this->assertNull($asset->fresh()->ea_asset_group_id);
            // #383/#384: 0 % betrieblich — auch nach dem Detach kein Beleg,
            // keine Nummer.
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
            $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_created_at')->count());
        }
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('receipt_no', 'R-DETACH')->where('kind_type', 'Entnahme')->count());
    }

    private function document(?string $receiptNo, int $totalCents, int $year = 2026, ?string $brand = null): EaDocument
    {
        $name = $receiptNo ?? 'ohne-belegnummer';

        return EaDocument::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
            'month' => 5,
            'receipt_no' => $receiptNo,
            'original_name' => $name.'.pdf',
            'storage_path' => 'ea/'.($brand ?? BrandRegistry::currentId()).'/'.$name.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', $name),
            'total_cents' => $totalCents,
            'status' => 'uploaded',
        ]);
    }

    private function bookingFor(string $receiptNo, ?string $brand = null): EaEntry
    {
        return EaEntry::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 15,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'business_share' => 100,
            'amount_cents' => 3885,
            'business_amount_cents' => 3885,
            'description' => 'Belegnachweis',
            'receipt_no' => $receiptNo,
        ]);
    }

    /**
     * @return array{name: string, label: string, amount_cents: int, business_share: int, useful_life_years: int, method: string}
     */
    private function position(string $name, int $cents, int $businessShare = 0): array
    {
        return [
            'name' => $name,
            'label' => $name.' Position',
            'amount_cents' => $cents,
            'business_share' => $businessShare,
            'useful_life_years' => 3,
            'method' => 'linear',
        ];
    }

    /**
     * @param  list<array<string, mixed>>  $positions
     */
    private function split(string $token, EaDocument $document, array $positions, ?int $total = null): TestResponse
    {
        return $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/documents/'.$document->id.'/positions',
            ['total_cents' => $total, 'positions' => $positions],
        );
    }

    public function test_grouping_one_split_asset_keeps_its_siblings_individual_entnahme(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-GROUP-SPLIT', 300000);
        $this->split($token, $document, [
            $this->position('Gut A', 200000, 90),
            $this->position('Gut B', 100000, 90),
        ])->assertCreated();

        $assets = EaAsset::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $assets);
        $groupId = $this->createGroup($token, 'Nur-eine-Position', 60);
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $assets->first()->id])
            ->assertOk();

        // Regressionsfall: ohne Positionsschlüssel löschte das Gruppieren
        // die Entnahme des ungruppierten Geschwisters. #384: die Entnahmen
        // hängen am stabilen `external_id` aus Anlagegut-ID + Position;
        // nur die des gruppierten Guts A ist entfernt.
        $remaining = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaEntnahmeService::EXTERNAL_PREFIX.$assets->last()->id.':%')
            ->where('kind_type', 'Entnahme')
            ->get();
        $this->assertCount(1, $remaining);
        $this->assertStringContainsString('Gut B', (string) $remaining->first()->description);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaEntnahmeService::EXTERNAL_PREFIX.$assets->first()->id.':%')
            ->where('kind_type', 'Entnahme')
            ->count());
        $this->assertNull($assets->last()->fresh()->ea_asset_group_id);
    }

    private function createGroup(string $token, string $name, int $share): int
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => $name,
            'business_share' => $share,
        ]);
        $response->assertCreated();

        return (int) $response->json('group.id');
    }

    private function assignGroup(string $token, EaDocument $document, ?int $groupId): TestResponse
    {
        return $this->withHeaders($this->bearer($token))->putJson(
            '/api/management/ea/documents/'.$document->id.'/group',
            ['group_id' => $groupId],
        );
    }
}
