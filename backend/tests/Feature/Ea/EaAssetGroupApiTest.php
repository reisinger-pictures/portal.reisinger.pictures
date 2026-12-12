<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;

/** Portal #57: Anlagegruppen als eine Abrechnungseinheit. */
class EaAssetGroupApiTest extends EaBookkeepingTestCase
{
    public function test_business_group_creates_one_entnahme_for_all_members(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Objektiv', 80, 240000);
        $second = $this->createAsset($token, 'Streulichtblende', 80, 60000);
        $groupId = $this->createGroup($token, 'Objektiv-Set', 60);

        foreach ([$first, $second] as $asset) {
            $this->assign($token, $groupId, $asset);
        }

        // 300000 ct × 40 % privat = 120000 ct, genau eine Buchung.
        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entries);
        $this->assertSame('GR-'.$groupId, $entries->first()->receipt_no);
        $this->assertSame(120000, (int) $entries->first()->amount_cents);
        $this->assertSame('income', $entries->first()->direction);
        $this->assertSame('9040', $entries->first()->e1a_code);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->whereIn('receipt_no', [$first->invoice_no, $second->invoice_no])
            ->where('kind_type', 'Entnahme')->count());

        $group = $this->group($token, $groupId);
        $this->assertSame('business', $group['scope']);
        $this->assertSame([$first->id, $second->id], $group['asset_ids']);
    }

    /** #394/M1: die Asset-Payload serialisiert den effektiven Anteil additiv. */
    public function test_asset_payload_serializes_effective_business_share(): void
    {
        $token = $this->tokenFor();
        $solo = $this->createAsset($token, 'Solo-Gut', 80, 200000);
        $member = $this->createAsset($token, 'Mitglied-Gut', 100, 200000);
        $groupId = $this->createGroup($token, 'Effektiv-Set', 30);
        $this->assign($token, $groupId, $member);

        $assets = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/assets')->assertOk()->json('assets');
        $byId = collect($assets)->keyBy('id');

        // Solo: effektiv = eigen.
        $this->assertSame(80, $byId[$solo->id]['business_share']);
        $this->assertSame(80, $byId[$solo->id]['effective_business_share']);
        // Mitglied: Eigenanteil bleibt Information, effektiv ist der Gruppenanteil.
        $this->assertSame(100, $byId[$member->id]['business_share']);
        $this->assertSame(30, $byId[$member->id]['effective_business_share']);
    }

    public function test_an_issued_ebg_number_stays_byte_identical_on_resync(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Alt-Objektiv', 100, 240000, '2024-01-15');
        $second = $this->createAsset($token, 'Alt-Blende', 100, 60000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Bestandsgruppe', 30);
        foreach ([$first, $second] as $asset) {
            $this->assign($token, $groupId, $asset);
        }

        $year = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->firstOrFail();
        $historical = sprintf('EBG-%d-2024', $groupId);
        $year->forceFill(['nutzungseinlage_beleg_no' => $historical])->save();

        $counterBefore = (int) EaNumberSequence::query()
            ->where('brand', BrandRegistry::currentId())
            ->where('circle', 'ne')->where('year', 2024)->value('current_value');

        $this->withHeaders($this->bearer($token))->putJson("/api/management/ea/asset-groups/{$groupId}", [
            'name' => 'Bestandsgruppe (neu)', 'business_share' => 25,
        ])->assertOk();

        $this->assertSame($historical, (string) $year->fresh()->nutzungseinlage_beleg_no);
        $counter = static fn () => EaNumberSequence::query()
            ->where('brand', BrandRegistry::currentId())
            ->where('circle', 'ne')->where('year', 2024)->value('current_value');
        $this->assertSame($counterBefore, (int) $counter());
    }

    public function test_private_group_creates_one_nutzungseinlage_beleg_per_year_over_all_members(): void
    {
        // Gruppen-Jahreszeilen reichen bis zum laufenden Buchungsjahr; das hier
        // geprüfte Fenster ist 2024–2026 und damit uhrunabhängig.
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Objektiv', 100, 240000, '2024-01-15');
        $second = $this->createAsset($token, 'Blende', 100, 60000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Privat-Set', 30);

        foreach ([$first, $second] as $asset) {
            $this->assign($token, $groupId, $asset);
        }

        $group = EaAssetGroup::findOrFail($groupId);
        $years = $group->years;
        $this->assertCount(3, $years);
        // (240000/3 + 60000/3) × 30 % = 100000 × 30 % = 30000 ct je Jahr.
        foreach ($years as $year) {
            $this->assertSame(100000, (int) $year->depreciation_cents);
            $this->assertSame(30000, (int) $year->nutzungseinlage_beleg_cents);
            $this->assertSame(30, (int) $year->usage_percent);
            // #384: die Gruppenbelege entstehen ohne Nummer; 2024/2025 sind
            // keine Buchungsjahre und werden auch nicht vorbereitet.
            $this->assertNull($year->nutzungseinlage_beleg_no);
        }
        $this->prepare(2026);
        $this->assertStringStartsWith('NE-2026-', (string) $group->years()->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSame(0, $first->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        $this->assertSame(0, $second->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        $this->assertSame('nutzungseinlage', $this->group($token, $groupId)['scope']);

        // D-130: bis zum Verbrauch fortgeschrieben endet die letzte Zeile mit
        // der vollen Mitglieds-AfA — die Rate trifft den Rest exakt und darf
        // nicht durch den Solver verkleinert werden.
        app(EaAssetGroupService::class)->sync($group->refresh(), 2033);
        $all = $group->years()->orderBy('year')->get();
        $this->assertSame(range(2024, 2033), $all->pluck('year')->map(static fn (mixed $y): int => (int) $y)->all());
        $this->assertSame(300000, (int) $all->sum('nutzungseinlage_beleg_cents'));
        $this->assertSame(0, (int) $all->last()->book_value_cents);
        $this->assertSame(100000, (int) $all->last()->depreciation_cents);
    }

    /**
     * Portal #57: die private Gruppe ist der einzige Träger des Belegs der Nutzungseinlage. Der
     * Jahreswechsel übergibt sein Zieljahr als Horizont, damit die Gruppe auch
     * in einem Buchungsjahr ohne gepinnte Basis (2027) ihre Jahreszeile erhält.
     */
    public function test_carry_over_adds_the_target_year_row_to_a_private_group(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Objektiv', 100, 240000, '2024-01-15');
        $second = $this->createAsset($token, 'Blende', 100, 60000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Privat-Set', 30);

        foreach ([$first, $second] as $asset) {
            $this->assign($token, $groupId, $asset);
        }

        // D-130: die Mitgliedspläne laufen bis zum kumulierten Beleg der Nutzungseinlage
        // (240000 und 60000 ct bei 30 % = zehn Jahre). Der Jahreswechsel
        // erzeugt deshalb je Mitglied eine neue Zeile für 2027; die Gruppe
        // bekommt weiterhin genau ihren eigenen Beleg der Nutzungseinlage.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027])
            ->assertCreated()
            ->assertJsonPath('created', 2);

        // (240000/3 + 60000/3) × 30 % = 30000 ct im Zieljahr.
        $row = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2027)->firstOrFail();
        $this->assertNull($row->nutzungseinlage_beleg_no);
        $this->prepare(2027);
        $this->assertStringStartsWith('NE-2027-', (string) $row->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame(30000, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(30, (int) $row->usage_percent);
    }

    /**
     * Regression: ein späteres `sync()` ohne Zieljahr (hier über das
     * Gruppen-Update) darf den Jahreswechsel nicht zurückdrehen. Der Horizont
     * kommt deshalb auch aus dem Bestand der Gruppe.
     */
    public function test_a_later_group_sync_keeps_the_carried_over_target_year(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Objektiv', 100, 240000, '2024-01-15');
        $second = $this->createAsset($token, 'Blende', 100, 60000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Privat-Set', 30);

        foreach ([$first, $second] as $asset) {
            $this->assign($token, $groupId, $asset);
        }

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027])
            ->assertCreated()
            ->assertJsonPath('created', 2);
        $this->assertNull(EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2027)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->prepare(2027);
        $number = EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2027)->firstOrFail()->nutzungseinlage_beleg_no;

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Privat-Set (umbenannt)', 'business_share' => 30,
            ])
            ->assertOk();

        $years = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->pluck('year')->all();
        $this->assertSame([2024, 2025, 2026, 2027], $years);
        $row = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2027)->firstOrFail();
        $this->assertSame($number, $row->nutzungseinlage_beleg_no);
        $this->assertSame(30000, (int) $row->nutzungseinlage_beleg_cents);
    }

    public function test_group_share_overrides_member_share_and_scope(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gut', 100, 240000); // einzeln betrieblich
        $this->assertSame('business', $asset->fresh()->scope);

        $groupId = $this->createGroup($token, 'Privat-Gruppe', 30);
        $this->assign($token, $groupId, $asset);

        $this->assertSame('nutzungseinlage', $asset->fresh()->scope);
        $this->assertSame(30, (int) EaAssetGroup::findOrFail($groupId)->business_share);
    }

    public function test_group_share_drives_plan_and_booked_afa_for_a_member_with_a_different_share(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Set-Gut', 80, 240000, '2026-01-15');

        // Ohne Gruppe gilt der eigene Anteil: 80 % betrieblich / 20 % privat.
        $this->assertSame(20, (int) $asset->years()->first()->private_use_percent);
        $this->assertSame(16000, (int) $asset->years()->first()->private_use_cents);
        $this->assertSame(64000, (int) $asset->years()->first()->business_use_cents);

        $groupId = $this->createGroup($token, '60er-Set', 60);
        $this->assign($token, $groupId, $asset);

        // D-89: 60 % betrieblich / 40 % privat — nicht 80/20 des Guts.
        $fresh = $asset->fresh();
        $this->assertSame(80, (int) $fresh->business_share);
        $this->assertSame(60, $fresh->effectiveBusinessShare());
        $years = $fresh->years()->orderBy('year')->get();
        $this->assertCount(3, $years);
        foreach ($years as $year) {
            $this->assertSame(40, (int) $year->private_use_percent);
            $this->assertSame(
                (int) $year->depreciation_cents - (int) $year->private_use_cents,
                (int) $year->business_use_cents,
            );
        }
        $this->assertSame(32000, (int) $years[0]->private_use_cents);
        $this->assertSame(48000, (int) $years[0]->business_use_cents);
        $this->assertSame(32000, (int) $years[1]->private_use_cents);
        $this->assertSame(48000, (int) $years[1]->business_use_cents);
        $this->assertSame(32000, (int) $years[2]->private_use_cents);
        $this->assertSame(47999, (int) $years[2]->business_use_cents);

        // #396: auch das gruppierte Betriebsgut bucht seine AfA in der
        // Abschlussvorbereitung (sein Einzelplan trägt den Gruppenanteil).
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);
        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail();
        $this->assertSame(48000, (int) $entry->amount_cents);
        $this->assertSame(48000, (int) $entry->business_amount_cents);
    }

    public function test_ungrouped_asset_keeps_its_own_share_for_plan_and_booked_afa(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Einzel-Gut', 80, 240000, '2026-01-15');

        $this->assertSame(80, $asset->effectiveBusinessShare());
        $year = $asset->years()->first();
        $this->assertSame(20, (int) $year->private_use_percent);
        $this->assertSame(16000, (int) $year->private_use_cents);
        $this->assertSame(64000, (int) $year->business_use_cents);

        // #396: die Buchung entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);
        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail();
        $this->assertSame(64000, (int) $entry->amount_cents);
        $this->assertSame(64000, (int) $entry->business_amount_cents);
    }

    public function test_unassign_restores_the_members_share_for_open_years(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Löse-Gut', 80, 240000, '2026-01-15');
        $groupId = $this->createGroup($token, 'Set', 60);
        $this->assign($token, $groupId, $asset);

        $this->assertSame(40, (int) $asset->years()->first()->private_use_percent);
        $this->assertSame(32000, (int) $asset->years()->first()->private_use_cents);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}/assets/{$asset->id}")
            ->assertOk();

        $fresh = $asset->fresh();
        $this->assertNull($fresh->ea_asset_group_id);
        $this->assertSame(80, (int) $fresh->business_share);
        $this->assertSame(80, $fresh->effectiveBusinessShare());
        foreach ($fresh->years()->orderBy('year')->get() as $year) {
            $this->assertSame(20, (int) $year->private_use_percent);
        }
        $this->assertSame(16000, (int) $fresh->years()->first()->private_use_cents);
        $this->assertSame(64000, (int) $fresh->years()->first()->business_use_cents);

        // #396: die Buchung entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation',
            ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);
        $this->assertSame(
            64000,
            (int) EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail()->amount_cents,
        );
    }

    public function test_recalculation_leaves_a_booked_year_untouched(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Set', 60);
        $this->assign($token, $groupId, $asset);

        $booked = $asset->years()->orderBy('year')->first();
        $booked->forceFill([
            'status' => 'booked',
            'private_use_percent' => 40,
            'private_use_cents' => 32000,
            'business_use_cents' => 48000,
        ])->save();

        // Das Trennen ist mit gebuchtem Jahr gesperrt; der Guard der
        // Neuberechnung selbst wird hier direkt geprüft.
        $detached = $asset->fresh();
        $detached->forceFill(['ea_asset_group_id' => null])->save();
        $updated = $this->app->make(EaAssetCreationService::class)->recalculateUnbookedPlanShares($detached);

        $this->assertSame(2, $updated);
        $bookedRow = $detached->years()->where('year', 2024)->firstOrFail();
        $this->assertSame(40, (int) $bookedRow->private_use_percent);
        $this->assertSame(32000, (int) $bookedRow->private_use_cents);
        $this->assertSame(48000, (int) $bookedRow->business_use_cents);
        $open = $detached->years()->where('year', 2025)->firstOrFail();
        $this->assertSame(20, (int) $open->private_use_percent);
        $this->assertSame(16000, (int) $open->private_use_cents);
        $this->assertSame(64000, (int) $open->business_use_cents);
    }

    public function test_a_booked_asset_cannot_be_assigned(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 100, 240000);
        $asset->years()->first()->update(['status' => 'booked']);
        $groupId = $this->createGroup($token, 'Set', 60);

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
            ->assertUnprocessable();
        $this->assertNull($asset->fresh()->ea_asset_group_id);
    }

    public function test_changing_a_group_share_with_a_booked_member_replans_only_open_years(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $booked = $asset->years()->first();
        $booked->update(['status' => 'booked']);
        $bookedBefore = $booked->fresh()->toArray();
        $open = $asset->years()->where('id', '!=', $booked->id)->firstOrFail();
        $openBefore = $open->fresh()->toArray();

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Gesperrt', 'business_share' => 70,
            ])
            ->assertOk()
            ->assertJsonPath('group.business_share', 70);

        $this->assertSame(70, (int) EaAssetGroup::findOrFail($groupId)->business_share);
        $this->assertSame($bookedBefore, $booked->fresh()->toArray());
        $this->assertNotSame($openBefore, $open->fresh()->toArray());

        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->firstOrFail();
        $this->assertSame(60, $audit->payload['previous_business_share']);
        $this->assertSame(70, $audit->payload['business_share']);
        $this->assertContains(['year' => (int) now()->format('Y'), 'month' => 12], $audit->payload['affected_months']);
        $this->assertContains(['year' => (int) now()->format('Y'), 'month' => (int) now()->format('n')], $audit->payload['affected_months']);
    }

    public function test_unassigning_a_booked_member_is_refused(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $asset->years()->first()->update(['status' => 'booked']);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}/assets/{$asset->id}")
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
        $this->assertSame([$asset->id], $this->group($token, $groupId)['asset_ids']);
    }

    public function test_deleting_a_group_with_a_booked_member_is_refused(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $asset->years()->first()->update(['status' => 'booked']);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}")
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertNotNull(EaAssetGroup::find($groupId));
        $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
    }

    public function test_assigning_into_a_group_with_a_booked_member_is_refused(): void
    {
        $token = $this->tokenFor();
        $booked = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $booked);
        $booked->years()->first()->update(['status' => 'booked']);
        $new = $this->createAsset($token, 'Neu', 80, 60000);

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $new->id])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);
        $this->assertNull($new->fresh()->ea_asset_group_id);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Direkt', 'invoice_no' => 'G-Direkt', 'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15', 'cost_cents' => 60000,
            'useful_life_years' => 3, 'business_share' => 80, 'method' => 'linear',
            'ea_asset_group_id' => $groupId,
        ])->assertUnprocessable()->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);
        $this->assertSame([$booked->id], $this->group($token, $groupId)['asset_ids']);
    }

    public function test_an_unbooked_group_still_allows_share_changes_and_unassign(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Frei', 80, 240000);
        $groupId = $this->createGroup($token, 'Offen', 60);
        $this->assign($token, $groupId, $asset);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Offen', 'business_share' => 70,
            ])->assertOk();

        $this->assertSame(70, (int) EaAssetGroup::findOrFail($groupId)->business_share);
        // 240000 ct × 30 % privat = 72000 ct, neu berechnet aus dem Gruppenanteil.
        $this->assertSame(
            72000,
            (int) EaEntry::forCurrentBrand()->where('receipt_no', 'GR-'.$groupId)->firstOrFail()->amount_cents,
        );

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}/assets/{$asset->id}")
            ->assertOk();
        $this->assertNull($asset->fresh()->ea_asset_group_id);
    }

    public function test_changing_the_group_share_updates_every_members_scope_to_the_effective_share(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Erstes', 80, 240000);
        $second = $this->createAsset($token, 'Zweites', 80, 60000);
        $groupId = $this->createGroup($token, 'Grenz-Set', 60);
        $this->assign($token, $groupId, $first);
        $this->assign($token, $groupId, $second);
        $this->assertSame('business', $first->fresh()->scope);
        $this->assertSame('business', $second->fresh()->scope);

        // 60 % → 40 %: der Gruppenanteil fällt unter 50 %, beide Mitglieder
        // wechseln in das private Verzeichnis, obwohl ihr eigener Anteil 80 % ist.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Grenz-Set', 'business_share' => 40,
            ])->assertOk();

        foreach ([$first, $second] as $member) {
            $fresh = $member->fresh();
            $this->assertSame(40, $fresh->effectiveBusinessShare());
            $this->assertSame('nutzungseinlage', $fresh->scope);
            $this->assertSame($groupId, (int) $fresh->ea_asset_group_id);
        }

        // 40 % → 50 %: D-130 verschiebt die Grenze auf ≤ 50 %, beide
        // Mitglieder bleiben im privaten Verzeichnis.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Grenz-Set', 'business_share' => 50,
            ])->assertOk();

        $this->assertSame('nutzungseinlage', $first->fresh()->scope);
        $this->assertSame('nutzungseinlage', $second->fresh()->scope);
    }

    /** D-93: ein degressives Mitglied wird beim Wechsel ins private Verzeichnis automatisch linear. */
    public function test_a_degressive_member_becomes_linear_when_the_group_turns_private(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Degressiv', 100, 240000, '2024-01-15', 'degressive');
        $groupId = $this->createGroup($token, 'Wechsel-Privat', 60);
        $this->assign($token, $groupId, $asset);

        $this->assertSame('degressive', $asset->fresh()->method);
        $this->assertSame('degressive', $asset->years()->first()->method);

        $before = $asset->years()->orderBy('year')->get();
        $rowIdsBefore = $before->map(static fn (EaAssetYear $year): int => (int) $year->id)->all();
        $memberBelegNosBefore = $before->pluck('nutzungseinlage_beleg_no')->all();
        $group = EaAssetGroup::findOrFail($groupId);
        $groupBelegNosBefore = $group->years()->orderBy('year')->get()
            ->mapWithKeys(static fn (EaAssetGroupYear $year): array => [(int) $year->year => $year->nutzungseinlage_beleg_no])->all();

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Wechsel-Privat', 'business_share' => 40,
            ])->assertOk();

        $fresh = $asset->fresh();
        $this->assertSame('nutzungseinlage', $fresh->scope);
        $this->assertSame(40, $fresh->effectiveBusinessShare());
        $this->assertSame('linear', $fresh->method);

        // D-130: 240000 ct / 3 Jahre, Januarkauf, 80000 ct Jahres-AfA und
        // 40 % Betriebsanteil → 32000 ct Beleg der Nutzungseinlage je Jahr. Die kumulierten
        // Belege der Nutzungseinlage brauchen acht Jahre; die letzte Zeile ist gekappt
        // (16000 ct Beleg der Nutzungseinlage, 40000 ct AfA) und endet bei 0 ct. 60 % Privatanteil.
        $expected = [...array_fill(0, 7, 80000), 39999];
        $privateExpected = [...array_fill(0, 7, 48000), 23999];
        $years = $fresh->years()->orderBy('year')->get();
        $this->assertSame(range(2024, 2031), $years->pluck('year')->map(static fn (mixed $year): int => (int) $year)->all());
        $this->assertSame([208000, 176000, 144000, 112000, 80000, 48000, 16000, 0], $years->pluck('book_value_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
        foreach ($years as $index => $year) {
            $this->assertSame('linear', $year->method);
            $this->assertSame($expected[$index], (int) $year->depreciation_cents);
            $this->assertSame(60, (int) $year->private_use_percent);
            $this->assertSame($privateExpected[$index], (int) $year->private_use_cents);
            $this->assertSame($expected[$index] - $privateExpected[$index], (int) $year->business_use_cents);
            $this->assertNull($year->ea_entry_id);
        }

        // Bestehende Zeilen und ihre Nummer des Belegs der Nutzungseinlagen bleiben unverändert.
        // Die Gruppe war vorher betrieblich (60 %) und hatte daher noch keine
        // eigenen Belege der Nutzungseinlage; sie entstehen jetzt deterministisch je Jahr.
        // #464: only the first three pre-existing rows are in the consumed
        // linear plan; the longer pure-degressive tail is removed above.
        $this->assertSame(array_slice($rowIdsBefore, 0, 3), $years->take(3)->pluck('id')->map(static fn (mixed $id): int => (int) $id)->all());
        $this->assertSame(array_slice($memberBelegNosBefore, 0, 3), $years->take(3)->pluck('nutzungseinlage_beleg_no')->all());
        foreach ($years->skip(3) as $year) {
            $this->assertNull($year->nutzungseinlage_beleg_no);
        }
        $this->assertSame([], $groupBelegNosBefore);
        $groupBelegNosAfter = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->get()
            ->mapWithKeys(static fn (EaAssetGroupYear $year): array => [(int) $year->year => $year->nutzungseinlage_beleg_no])->all();
        // #384: ohne Vorbereitung bleiben alle Gruppenjahre unnummeriert.
        $this->assertSame([2024 => null, 2025 => null, 2026 => null], $groupBelegNosAfter);
        $this->prepare(2026);
        $this->assertStringStartsWith('NE-2026-', (string) EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2026)->firstOrFail()->nutzungseinlage_beleg_no);
        $this->assertNull(EaAssetGroup::findOrFail($groupId)
            ->years()->where('year', 2024)->firstOrFail()->nutzungseinlage_beleg_no);

        // Die private Gruppe dokumentiert die lineare AfA im Beleg der Nutzungseinlage.
        $group = EaAssetGroup::findOrFail($groupId);
        $this->assertCount(3, $group->years);
        foreach ($group->years->sortBy('year') as $year) {
            $this->assertSame(80000, (int) $year->theoretical_depreciation_cents);
            $this->assertSame(32000, (int) $year->nutzungseinlage_beleg_cents);
        }

        // D-136: auch mit gebuchtem Jahr ist die reine Anteilsänderung erlaubt.
        // Die gebuchte Zeile bleibt byte-identisch; nur der Anteil der Gruppe
        // wechselt und wird mit Dezember-Wirkung auditiert.
        $booked = $fresh->years()->orderBy('year')->first();
        $booked->forceFill(['status' => 'booked'])->save();
        $before = $booked->fresh()->toArray();
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Wechsel-Privat', 'business_share' => 30,
            ])
            ->assertOk();

        $after = $asset->fresh();
        $this->assertSame(30, $after->effectiveBusinessShare());
        $this->assertSame('linear', $after->method);
        $this->assertSame($before, $booked->fresh()->toArray());
        $this->assertSame(80000, (int) $booked->fresh()->depreciation_cents);
        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->latest('id')->firstOrFail();
        $this->assertSame(40, $audit->payload['previous_business_share']);
        $this->assertSame(30, $audit->payload['business_share']);
        $this->assertContains(['year' => 2024, 'month' => 12], $audit->payload['affected_months']);
    }

    /**
     * D-130: beim Julikauf läuft der Kostenverbrauch-Plan über die
     * Nutzungsdauer hinaus. `writePlan()` hängt die Folgezeilen an, ohne
     * vorhandene Zeilen, Belege der Nutzungseinlage oder Buchungen zu verschieben; die neuen
     * Zeilen tragen denselben Gruppenanteil wie ihre Geschwister (recalculate
     * läuft vor der Konvertierung, writePlan berechnet den Anteil selbst).
     */
    public function test_a_private_group_member_appends_the_consumed_plan_year_with_the_new_share(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Degressiv-Juli', 100, 240000, '2024-07-15', 'degressive');
        $groupId = $this->createGroup($token, 'Wechsel-Privat-Juli', 60);
        $this->assign($token, $groupId, $asset);

        $before = $asset->years()->orderBy('year')->get();
        $rowIdsBefore = $before->map(static fn (EaAssetYear $year): int => (int) $year->id)->all();
        $memberBelegNosBefore = $before->pluck('nutzungseinlage_beleg_no')->all();

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Wechsel-Privat-Juli', 'business_share' => 40,
            ])->assertOk();

        $fresh = $asset->fresh();
        $this->assertSame('nutzungseinlage', $fresh->scope);
        $this->assertSame('linear', $fresh->method);

        $years = $fresh->years()->orderBy('year')->get();
        $this->assertSame(range(2024, 2031), $years->pluck('year')->map(static fn (mixed $year): int => (int) $year)->all());
        $this->assertSame([40000, ...array_fill(0, 6, 80000), 80000], $years->pluck('depreciation_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
        $this->assertSame([224000, 192000, 160000, 128000, 96000, 64000, 32000, 0], $years->pluck('book_value_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());

        $privateExpected = [24000, ...array_fill(0, 6, 48000), 48000];
        $businessExpected = [16000, ...array_fill(0, 7, 32000)];
        foreach ($years as $index => $year) {
            $this->assertSame('linear', $year->method);
            $this->assertSame(60, (int) $year->private_use_percent);
            $this->assertSame($privateExpected[$index], (int) $year->private_use_cents);
            $this->assertSame($businessExpected[$index], (int) $year->business_use_cents);
            $this->assertNull($year->ea_entry_id);
        }

        // Die ersten drei Zeilen bleiben dieselben Datensätze; die weiteren
        // Zeilen des Verbrauchsplans wurden konvertiert oder ergänzt und
        // haben wie ihre Geschwister keinen eigenen Beleg der Nutzungseinlage.
        $this->assertSame(array_slice($rowIdsBefore, 0, 3), $years->take(3)->pluck('id')->map(static fn (mixed $id): int => (int) $id)->all());
        // #464: the eighth consumed year already existed in the longer
        // degressive tail and was converted in place.
        $this->assertSame($rowIdsBefore[7], (int) $years->last()->id);
        $this->assertSame(array_slice($memberBelegNosBefore, 0, 3), $years->take(3)->pluck('nutzungseinlage_beleg_no')->all());
        foreach ($years->skip(3) as $year) {
            $this->assertNull($year->nutzungseinlage_beleg_no);
        }
    }

    /**
     * D-93/#226: bleibt die Gruppe betrieblich, wird der degressive Plan
     * nicht umgestellt — auch nicht auf den Kostenverbrauch-Plan.
     */
    public function test_a_degressive_member_stays_degressive_when_the_group_remains_business(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Degressiv-Betrieb', 100, 240000, '2024-01-15', 'degressive');
        $groupId = $this->createGroup($token, 'Wechsel-Betrieb', 60);
        $this->assign($token, $groupId, $asset);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Wechsel-Betrieb', 'business_share' => 55,
            ])->assertOk();

        $fresh = $asset->fresh();
        $this->assertSame('business', $fresh->scope);
        $this->assertSame(55, $fresh->effectiveBusinessShare());
        $this->assertSame('degressive', $fresh->method);

        $years = $fresh->years()->orderBy('year')->get();
        // #464: the pure degressive plan no longer balloons in 2026; it runs
        // at 30 % of the remaining book value until 1 ct in 2056.
        $this->assertSame(range(2024, 2056), $years->pluck('year')->map(static fn (mixed $year): int => (int) $year)->all());
        $this->assertSame([72000, 50400, 35280], $years->take(3)->pluck('depreciation_cents')
            ->map(static fn (mixed $cents): int => (int) $cents)->all());
        foreach ($years as $year) {
            $this->assertSame('degressive', $year->method);
            $this->assertSame(45, (int) $year->private_use_percent);
        }
        $this->assertSame(1, (int) $years->last()->book_value_cents);
    }

    public function test_a_booked_member_allows_a_pure_share_change_but_still_refuses_a_name_change(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $this->assertSame('business', $asset->fresh()->scope);
        $booked = $asset->years()->first();
        $booked->update(['status' => 'booked']);
        $bookedBefore = $booked->fresh()->toArray();

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Gesperrt', 'business_share' => 30,
            ])
            ->assertOk();

        $this->assertSame(30, (int) EaAssetGroup::findOrFail($groupId)->business_share);
        $this->assertSame($bookedBefore, $booked->fresh()->toArray());
        $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);

        // Der Guard bleibt für jede andere Änderung an einer gebuchten Gruppe.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Gesperrt (neu)', 'business_share' => 30,
            ])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $group = EaAssetGroup::findOrFail($groupId);
        $this->assertSame('Gesperrt', (string) $group->name);
        $this->assertSame(30, (int) $group->business_share);
    }

    /**
     * #438: der Name ist immer editierbar — auch für ein Mitglied einer
     * gebuchten Gruppe, solange Mitgliedschaft und alle übrigen Felder
     * unverändert bleiben. Gruppe, Planzeilen und Buchungen bleiben
     * unverändert; der eigene Schreibpfad schreibt nur den Stamm.
     */
    public function test_a_booked_group_member_can_be_renamed_without_touching_group_plan_or_entries(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $asset->years()->first()->update(['status' => 'booked']);

        $groupBefore = EaAssetGroup::findOrFail($groupId)->toArray();
        $groupYearsBefore = EaAssetGroupYear::forCurrentBrand()
            ->where('ea_asset_group_id', $groupId)->orderBy('year')->get()->toArray();
        $assetYearsBefore = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->orderBy('year')->get()->toArray();
        $entriesBefore = EaEntry::forCurrentBrand()->get()->toArray();

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$asset->id}", [
                'name' => 'Umbenannt',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 80,
                'method' => 'linear',
            ])
            ->assertOk()
            ->assertJsonPath('asset.name', 'Umbenannt');

        $this->assertSame('Umbenannt', $asset->fresh()->name);
        $this->assertSame($groupId, (int) $asset->fresh()->ea_asset_group_id);
        $this->assertSame($groupBefore, EaAssetGroup::findOrFail($groupId)->toArray());
        $this->assertSame(
            $groupYearsBefore,
            EaAssetGroupYear::forCurrentBrand()
                ->where('ea_asset_group_id', $groupId)->orderBy('year')->get()->toArray(),
        );
        $this->assertSame(
            $assetYearsBefore,
            EaAssetYear::forCurrentBrand()
                ->where('ea_asset_id', $asset->id)->orderBy('year')->get()->toArray(),
        );
        $this->assertSame($entriesBefore, EaEntry::forCurrentBrand()->get()->toArray());
    }

    /** #438: Name plus Anteil bleibt auch im gebuchten Gruppenmitglied gesperrt. */
    public function test_a_booked_group_member_rejects_a_rename_combined_with_a_share_change(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gebucht', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $asset);
        $asset->years()->first()->update(['status' => 'booked']);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$asset->id}", [
                'name' => 'Umbenannt',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 70,
                'method' => 'linear',
            ])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame('Gebucht', $asset->fresh()->name);
        $this->assertSame(80, (int) $asset->fresh()->business_share);
    }

    /**
     * N1/D-89: ein ungebuchtes Mitglied darf eine über ein Geschwister-Gut
     * gebuchte Gruppe per Asset-PUT nicht verlassen — die Mitgliedschaft
     * bleibt unverändert.
     */
    public function test_an_unbooked_member_cannot_leave_a_booked_group_via_asset_put(): void
    {
        $token = $this->tokenFor();
        $sibling = $this->createAsset($token, 'Gebuchtes-Geschwister', 80, 240000);
        $member = $this->createAsset($token, 'Ungebuchtes-Mitglied', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $this->assign($token, $groupId, $sibling);
        $this->assign($token, $groupId, $member);
        $sibling->years()->first()->update(['status' => 'booked']);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$member->id}", [
                'name' => 'Ungebuchtes-Mitglied',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 80,
                'method' => 'linear',
                'ea_asset_group_id' => null,
            ])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame($groupId, (int) $member->fresh()->ea_asset_group_id);
    }

    /** N1/D-89: gebucht → offen ist ebenfalls ein gesperrter Austritt. */
    public function test_an_unbooked_member_cannot_move_from_a_booked_to_an_unbooked_group_via_asset_put(): void
    {
        $token = $this->tokenFor();
        $sibling = $this->createAsset($token, 'Gebuchtes-Geschwister', 80, 240000);
        $member = $this->createAsset($token, 'Ungebuchtes-Mitglied', 80, 240000);
        $groupId = $this->createGroup($token, 'Gesperrt', 60);
        $targetGroupId = $this->createGroup($token, 'Offen', 60);
        $this->assign($token, $groupId, $sibling);
        $this->assign($token, $groupId, $member);
        $sibling->years()->first()->update(['status' => 'booked']);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$member->id}", [
                'name' => 'Ungebuchtes-Mitglied',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 80,
                'method' => 'linear',
                'ea_asset_group_id' => $targetGroupId,
            ])
            ->assertUnprocessable()
            ->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);

        $this->assertSame($groupId, (int) $member->fresh()->ea_asset_group_id);
    }

    /** N1: der Wechsel zwischen zwei offenen Gruppen bleibt zulässig. */
    public function test_a_member_can_move_between_two_unbooked_groups_via_asset_put(): void
    {
        $token = $this->tokenFor();
        $member = $this->createAsset($token, 'Wander-Mitglied', 80, 240000);
        $oldGroupId = $this->createGroup($token, 'Alt-Offen', 60);
        $newGroupId = $this->createGroup($token, 'Neu-Offen', 60);
        $this->assign($token, $oldGroupId, $member);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$member->id}", [
                'name' => 'Wander-Mitglied',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 240000,
                'useful_life_years' => 3,
                'business_share' => 80,
                'method' => 'linear',
                'ea_asset_group_id' => $newGroupId,
            ])
            ->assertOk();

        $this->assertSame($newGroupId, (int) $member->fresh()->ea_asset_group_id);
    }

    public function test_a_business_group_share_change_keeps_booked_entries_and_audits_january(): void
    {
        $this->travelTo('2026-06-15 10:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'AV-Gut', 80, 240000);
        $groupId = $this->createGroup($token, 'AV-Gruppe', 60);
        $this->assign($token, $groupId, $asset);

        $booked = $asset->years()->first();
        $afA = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12, 'day' => 31,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA',
            'description' => 'Jahresabschluss AV-Gut', 'e1a_code' => '9130',
            'business_share' => 100, 'amount_cents' => 48000, 'business_amount_cents' => 48000,
            'receipt_no' => 'AV-'.$asset->id.'-2026',
        ]);
        $booked->forceFill(['ea_entry_id' => $afA->id, 'status' => 'booked'])->save();
        $entnahme = EaEntry::forCurrentBrand()
            ->where('receipt_no', 'GR-'.$groupId)->where('kind_type', 'Entnahme')->firstOrFail();
        $before = [$booked->fresh()->toArray(), $entnahme->fresh()->toArray()];

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'AV-Gruppe', 'business_share' => 70,
            ])
            ->assertOk();

        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->firstOrFail();
        $this->assertSame(60, $audit->payload['previous_business_share']);
        $this->assertSame(70, $audit->payload['business_share']);
        $this->assertSame(24000, (int) $audit->payload['amount_delta_cents']);
        $this->assertContains(['year' => 2027, 'month' => 1], $audit->payload['affected_months']);
        $this->assertContains(['year' => 2026, 'month' => 6], $audit->payload['affected_months']);
        $this->assertSame($before[0], $booked->fresh()->toArray());
        $this->assertSame($before[1], $entnahme->fresh()->toArray());
    }

    public function test_unassign_restores_the_individual_entnahme(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gut', 80, 240000);
        $groupId = $this->createGroup($token, 'Set', 60);
        $this->assign($token, $groupId, $asset);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}/assets/{$asset->id}")
            ->assertOk();

        $this->assertNull($asset->fresh()->ea_asset_group_id);
        $this->assertSame(1, EaEntry::forCurrentBrand()
            ->where('receipt_no', $asset->invoice_no)->where('kind_type', 'Entnahme')->count());
    }

    public function test_unassign_restores_individual_nutzungseinlage_belege_for_a_private_member(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Privat-Gut', 30, 240000, '2024-01-15');
        $groupId = $this->createGroup($token, 'Privat-Set', 30);
        $this->assign($token, $groupId, $asset);

        $this->assertSame(0, $asset->fresh()->years()->whereNotNull('nutzungseinlage_beleg_no')->count());

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/asset-groups/{$groupId}/assets/{$asset->id}")
            ->assertOk();

        $this->assertSame('nutzungseinlage', $asset->fresh()->scope);
        // D-130: 240000 ct / 3 Jahre / 30 % → 24000 ct Beleg der Nutzungseinlage je Jahr,
        // zehn Jahre bis die kumulierten Belege der Nutzungseinlage die Kosten erreichen.
        // #384: zehn Belege, aber ohne Nummer bis zur Vorbereitung.
        $this->assertSame(10, $asset->years()->whereNotNull('nutzungseinlage_beleg_created_at')->count());
        $this->assertSame(0, $asset->years()->whereNotNull('nutzungseinlage_beleg_no')->count());
        $this->assertSame(24000, (int) $asset->years()->first()->nutzungseinlage_beleg_cents);
    }

    public function test_duplicate_group_name_is_a_validation_error(): void
    {
        $token = $this->tokenFor();
        $this->createGroup($token, 'Doppelt', 60);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => 'Doppelt', 'business_share' => 60,
        ])->assertUnprocessable()->assertJsonValidationErrors('name');
    }

    public function test_foreign_brand_asset_cannot_be_assigned(): void
    {
        $token = $this->tokenFor();
        $foreign = EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremd', 'invoice_no' => 'G-Fremd', 'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15', 'cost_cents' => 240000,
            'useful_life_years' => 3, 'business_share' => 100,
            'scope' => 'business', 'method' => 'linear',
        ]);
        $groupId = $this->createGroup($token, 'Set', 60);

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $foreign->id])
            ->assertUnprocessable();
        $this->assertNull($foreign->fresh()->ea_asset_group_id);
    }

    public function test_switching_an_asset_between_groups_restores_individual_booking(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Wechsel', 80, 240000);
        $oldGroup = $this->createGroup($token, 'Alt', 60);
        $newGroup = $this->createGroup($token, 'Neu', 70);
        $this->assign($token, $oldGroup, $asset);

        // Regressionsfall: der Controller verwies auf ein nicht mehr
        // existierendes Property und lieferte hier einen 500-Fehler.
        $this->assign($token, $newGroup, $asset);

        $this->assertSame($newGroup, (int) $asset->fresh()->ea_asset_group_id);
        $this->assertSame([$asset->id], $this->group($token, $newGroup)['asset_ids']);
        $this->assertSame([], $this->group($token, $oldGroup)['asset_ids']);
        $entnahmen = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entnahmen);
        $this->assertSame('GR-'.$newGroup, $entnahmen->first()->receipt_no);
    }

    private function createAsset(
        string $token,
        string $name,
        int $share,
        int $cost,
        string $date = '2026-01-15',
        string $method = 'linear',
    ): EaAsset {
        $payload = [
            'name' => $name, 'invoice_no' => 'G-'.$name, 'supplier' => 'Lieferant',
            'purchase_date' => $date, 'cost_cents' => $cost,
            'useful_life_years' => 3, 'business_share' => $share, 'method' => $method,
        ];
        if ($method === 'degressive') {
            $payload['degressive_rate'] = 3000;
        }

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $payload);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
    }

    private function createGroup(string $token, string $name, int $share): int
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => $name, 'business_share' => $share,
        ]);
        $response->assertCreated();

        return (int) $response->json('group.id');
    }

    private function assign(string $token, int $groupId, EaAsset $asset): void
    {
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
            ->assertOk();
    }

    /**
     * @return array<string, mixed>
     */
    private function group(string $token, int $id): array
    {
        $groups = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/asset-groups')->assertOk()->json('groups');

        return collect($groups)->firstWhere('id', $id);
    }

    /** @return array<string, int> */
    private function prepare(int $year): array
    {
        return app(EaClosingPreparationService::class)->prepare($year);
    }
}
