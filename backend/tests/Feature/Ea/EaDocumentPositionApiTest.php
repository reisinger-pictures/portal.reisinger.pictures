<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Exceptions\EaDocumentPositionException;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaAssetCreationService;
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

    // ——— #397: Splitting/Gruppen aus Belegen (1→n, n→1, n→n, Teilbeträge) ———

    public function test_split_into_a_new_group_is_atomic_and_the_group_share_applies_to_all_members(): void
    {
        $token = $this->tokenFor();
        $document = $this->document('R-397-GROUP', 300000);

        $response = $this->splitWithGroup($token, $document, [
            $this->position('Kamera', 200000, 100),
            $this->position('Objektiv', 100000, 90),
        ], 'Kamera-Set 2026', 60)->assertCreated()
            ->assertJsonPath('document.allocated_cents', 300000)
            ->assertJsonPath('document.remaining_cents', 0)
            ->assertJsonPath('document.suggested_group_name', 'R-397-GROUP 2026-05');

        $assets = EaAsset::forCurrentBrand()->orderBy('id')->get();
        $this->assertCount(2, $assets);
        $groupId = (int) $assets->first()->ea_asset_group_id;
        $this->assertGreaterThan(0, $groupId);
        $this->assertSame([$groupId], $response->json('document.group_ids'));
        $this->assertSame('Kamera-Set 2026', EaAssetGroup::findOrFail($groupId)->name);
        $this->assertSame(60, (int) EaAssetGroup::findOrFail($groupId)->business_share);

        foreach ($assets as $asset) {
            // D-89: der Gruppenanteil (60 %) gilt für alle Mitglieder,
            // unabhängig vom Anteil der Einzelposition.
            $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
            $this->assertSame(60, $asset->fresh()->effectiveBusinessShare());
            $this->assertSame('business', $asset->fresh()->resolvedScope());
        }
        $this->assertSame([200000, 100000], $assets->fresh()->pluck('cost_cents')->map(static fn (mixed $c): int => (int) $c)->all());

        // Eine Abrechnungseinheit: genau eine Entnahme über die Summe.
        $entnahmen = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entnahmen);
        $this->assertSame('GR-'.$groupId, $entnahmen->first()->receipt_no);
        $this->assertSame(120000, (int) $entnahmen->first()->amount_cents);
    }

    public function test_split_group_with_a_booked_existing_asset_rolls_back_everything(): void
    {
        $token = $this->tokenFor();
        $source = $this->document('R-397-SOURCE', 100000);
        $this->split($token, $source, [$this->position('Gebucht', 100000, 100)])->assertCreated();
        $booked = EaAsset::forCurrentBrand()->firstOrFail();
        $booked->years()->first()->update(['status' => 'booked']);

        $document = $this->document('R-397-ROLLBACK', 150000);
        $this->splitWithGroup($token, $document, [
            $this->existingPosition((int) $booked->id, 50000),
            $this->position('Neu', 100000, 100),
        ], 'Rollback-Set', 60)
            ->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::BOOKED_MESSAGE);

        // Atomar: kein neues Gut, keine neue Gruppe, keine Pivot-Zeile.
        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertSame(0, EaAssetGroup::forCurrentBrand()->where('name', 'Rollback-Set')->count());
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->where('ea_document_id', $document->id)->count());
        $this->assertSame(150000, (int) $document->fresh()->total_cents);
    }

    public function test_partial_amounts_on_one_existing_asset_from_two_documents_keep_its_cost(): void
    {
        $token = $this->tokenFor();
        $source = $this->document('R-397-ASSET', 500000);
        $this->split($token, $source, [$this->position('Kamera', 500000, 100)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();

        // n→1 auf ein Gut: Anzahlung als Teilbetrag, Restrechnung als zweiter
        // Beleg auf dasselbe Gut. Der Anschaffungswert bleibt manuell bestätigt.
        $downPayment = $this->document('R-397-ANZAHLUNG', 120000);
        $this->split($token, $downPayment, [$this->existingPosition((int) $asset->id, 120000)])
            ->assertCreated()
            ->assertJsonPath('document.allocated_cents', 120000)
            ->assertJsonPath('document.remaining_cents', 0);

        $finalInvoice = $this->document('R-397-REST', 300000);
        $this->split($token, $finalInvoice, [$this->existingPosition((int) $asset->id, 180000)])
            ->assertCreated()
            ->assertJsonPath('document.allocated_cents', 180000)
            ->assertJsonPath('document.remaining_cents', 120000);

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertSame(500000, (int) $asset->fresh()->cost_cents);
        $this->assertSame(3, EaAssetDocument::forCurrentBrand()->where('ea_asset_id', $asset->id)->count());
    }

    public function test_existing_asset_position_over_allocation_is_refused(): void
    {
        $token = $this->tokenFor();
        $source = $this->document('R-397-OVER-SRC', 500000);
        $this->split($token, $source, [$this->position('Kamera', 500000, 100)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();

        $document = $this->document('R-397-OVER', 100000);
        $this->split($token, $document, [$this->existingPosition((int) $asset->id, 100001)])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Die Summe der Positionen darf den Belegbetrag nicht überschreiten.');

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->where('ea_document_id', $document->id)->count());
    }

    public function test_duplicate_existing_asset_position_is_refused(): void
    {
        $token = $this->tokenFor();
        $source = $this->document('R-397-DUP-SRC', 500000);
        $this->split($token, $source, [$this->position('Kamera', 500000, 100)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();

        $document = $this->document('R-397-DUP', 100000);
        $this->split($token, $document, [
            $this->existingPosition((int) $asset->id, 40000),
            $this->existingPosition((int) $asset->id, 40000),
        ])->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::DUPLICATE_ASSET_POSITION_MESSAGE);

        $this->assertSame(1, EaAsset::forCurrentBrand()->where('name', 'Kamera')->count());
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->where('ea_document_id', $document->id)->count());
    }

    public function test_foreign_existing_asset_is_not_found_and_unknown_is_unprocessable(): void
    {
        $token = $this->tokenFor();
        $foreignAsset = app(EaAssetCreationService::class)->create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdgut',
            'supplier_invoice_no' => null,
            'supplier' => 'Fremd',
            'purchase_date' => '2026-05-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'degressive_rate' => null,
            'ea_asset_group_id' => null,
        ], null);

        $document = $this->document('R-397-FOREIGN-ASSET', 100000);
        $this->split($token, $document, [$this->existingPosition((int) $foreignAsset->id, 100000)])
            ->assertNotFound();
        $this->split($token, $document, [$this->existingPosition(999999, 100000)])
            ->assertUnprocessable();

        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->where('ea_document_id', $document->id)->count());
        $this->assertSame(0, EaAsset::forCurrentBrand()->count());
    }

    public function test_signed_monthly_document_can_never_be_split_or_grouped(): void
    {
        $token = $this->tokenFor();
        $signed = $this->signedMonthlyPdf(2026, 5);

        $this->split($token, $signed, [$this->position('Kamera', 100000, 100)])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::SIGNED_MONTHLY_MESSAGE);

        $own = $this->document('R-397-OWN', 100000);
        $this->split($token, $own, [$this->position('Objektiv', 100000, 100)])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->firstOrFail();

        $this->batchGroup($token, [(int) $signed->id, (int) $own->id], [
            'group_name' => 'Signed-Set', 'group_business_share' => 60,
        ])->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::SIGNED_MONTHLY_MESSAGE);

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
        $this->assertNull($asset->fresh()->ea_asset_group_id);
        $this->assertSame(0, EaAssetGroup::forCurrentBrand()->where('name', 'Signed-Set')->count());
    }

    public function test_multiple_documents_form_a_new_private_group_atomically(): void
    {
        $token = $this->tokenFor();
        $first = $this->document('R-397-N1', 240000);
        $second = $this->document('R-397-N2', 60000);
        $this->split($token, $first, [$this->position('Objektiv', 240000, 100)])->assertCreated();
        $this->split($token, $second, [$this->position('Blende', 60000, 100)])->assertCreated();

        $response = $this->batchGroup($token, [(int) $first->id, (int) $second->id], [
            'group_name' => 'Gemeinsames Set', 'group_business_share' => 30,
        ])->assertOk();

        $groupId = (int) $response->json('group.id');
        $this->assertSame('Gemeinsames Set', $response->json('group.name'));
        $this->assertSame(
            [$first->id, $second->id],
            array_map(static fn (mixed $id): int => (int) $id, $response->json('group.document_ids')),
        );
        foreach (EaAsset::forCurrentBrand()->get() as $asset) {
            // Gruppenanteil 30 % gilt für alle; scope folgt der 50-%-Grenze.
            $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
            $this->assertSame(30, $asset->fresh()->effectiveBusinessShare());
            $this->assertSame('nutzungseinlage', $asset->fresh()->resolvedScope());
        }
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
    }

    public function test_batch_group_with_a_booked_asset_rolls_back_without_a_new_group(): void
    {
        $token = $this->tokenFor();
        $first = $this->document('R-397-B1', 100000);
        $second = $this->document('R-397-B2', 100000);
        $this->split($token, $first, [$this->position('Gut A', 100000, 100)])->assertCreated();
        $this->split($token, $second, [$this->position('Gut B', 100000, 100)])->assertCreated();
        EaAsset::forCurrentBrand()->where('name', 'Gut B')->firstOrFail()
            ->years()->first()->update(['status' => 'booked']);

        $this->batchGroup($token, [(int) $first->id, (int) $second->id], [
            'group_name' => 'Atomares Nein', 'group_business_share' => 60,
        ])->assertUnprocessable()
            ->assertJsonPath('error', EaDocumentPositionException::BOOKED_MESSAGE);

        $this->assertSame(0, EaAssetGroup::forCurrentBrand()->where('name', 'Atomares Nein')->count());
        $this->assertSame(0, EaAsset::forCurrentBrand()->whereNotNull('ea_asset_group_id')->count());
    }

    public function test_batch_group_with_a_foreign_document_is_not_found_and_creates_nothing(): void
    {
        $token = $this->tokenFor();
        $own = $this->document('R-397-OWN2', 100000);
        $foreign = $this->document('R-397-FOREIGN2', 100000, 2026, self::OTHER_BRAND);
        $this->split($token, $own, [$this->position('Eigen', 100000, 100)])->assertCreated();

        $this->batchGroup($token, [(int) $own->id, (int) $foreign->id], [
            'group_name' => 'Fremd-Set', 'group_business_share' => 60,
        ])->assertNotFound();

        $this->assertSame(0, EaAssetGroup::forCurrentBrand()->where('name', 'Fremd-Set')->count());
        $this->assertNull(EaAsset::forCurrentBrand()->firstOrFail()->fresh()->ea_asset_group_id);
    }

    public function test_split_in_a_closed_month_is_allowed_and_marks_the_month_dirty(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 5);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);
        $document = $this->document('R-397-DIRTY', 14901);

        // Ganze Cent exakt: 149,00 € + 0,01 € = Belegbetrag, Rest 0.
        $this->split($token, $document, [
            $this->position('Klein A', 14900, 100),
            $this->position('Klein B', 1, 100),
        ])->assertCreated()
            ->assertJsonPath('document.allocated_cents', 14901)
            ->assertJsonPath('document.remaining_cents', 0);

        // D-136: kein 422, der Monat wird stattdessen dirty markiert.
        $this->assertSame('open', (string) EaMonthlyReport::forCurrentBrand()
            ->where('year', 2026)->where('month', 5)->firstOrFail()->status);
    }

    /**
     * @return array{asset_id: int, amount_cents: int, label: string}
     */
    private function existingPosition(int $assetId, int $cents): array
    {
        return ['asset_id' => $assetId, 'amount_cents' => $cents, 'label' => 'Teilbetrag'];
    }

    /**
     * @param  list<array<string, mixed>>  $positions
     */
    private function splitWithGroup(string $token, EaDocument $document, array $positions, string $groupName, int $groupShare): TestResponse
    {
        return $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/documents/'.$document->id.'/positions',
            ['positions' => $positions, 'group_name' => $groupName, 'group_business_share' => $groupShare],
        );
    }

    /**
     * @param  list<int>  $documentIds
     * @param  array<string, mixed>  $payload
     */
    private function batchGroup(string $token, array $documentIds, array $payload): TestResponse
    {
        return $this->withHeaders($this->bearer($token))->putJson(
            '/api/management/ea/documents/group',
            array_merge(['document_ids' => $documentIds], $payload),
        );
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
