<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaClosingPreparationService;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Schema;

/**
 * D-133 (#302): die Jahresabschlussbuchung der Nutzungseinlage.
 *
 * Der Beleg bleibt zusätzlich bestehen; gebucht wird der gekappte Betriebsanteil
 * (`nutzungseinlage_beleg_cents`) am 31.12., für Einzelgüter und für private
 * Gruppen je Gruppe und Jahr. Alles ist idempotent und whole-cent.
 */
class EaNutzungseinlageDepreciationBookingTest extends EaBookkeepingTestCase
{
    public function test_an_individual_nutzungseinlage_books_the_capped_share_at_year_end_and_keeps_the_beleg(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'NE-Einzelgut', 10, 100000);
        $plan = $this->planRow($asset, 2026);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        // #384: die Buchung trägt die Nummer erst nach der Vorbereitung.
        $this->assertSame(1, $this->prepare(2026)['ne']);
        $belegNo = (string) $plan->fresh()->nutzungseinlage_beleg_no;
        $belegCreatedAt = $plan->nutzungseinlage_beleg_created_at?->toIso8601String();

        $first = $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($asset), ['year' => 2026]);
        $first->assertCreated()
            ->assertJsonPath('already_booked', false)
            ->assertJsonPath('entry.amount_cents', 2000)
            ->assertJsonPath('entry.business_amount_cents', 2000)
            ->assertJsonPath('entry.kind_type', 'AfA')
            ->assertJsonPath('entry.category', 'AfA')
            ->assertJsonPath('entry.e1a_code', '9130')
            ->assertJsonPath('entry.receipt_no', $belegNo)
            ->assertJsonPath('entry.month', 12)
            ->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_no', $belegNo);

        $entry = EaEntry::forCurrentBrand()->findOrFail((int) $first->json('entry.id'));
        $this->assertSame(2000, (int) $entry->amount_cents);
        $this->assertSame(2026, (int) $entry->year);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);
        $this->assertSame('expense', $entry->direction);
        $this->assertSame(100, (int) $entry->business_share);
        $this->assertStringContainsString('Nutzungseinlage', (string) $entry->description);
        $this->assertStringContainsString($belegNo, (string) $entry->note);

        $fresh = $this->planRow($asset, 2026);
        $this->assertSame((int) $entry->id, (int) $fresh->ea_entry_id);
        $this->assertNotNull($fresh->booked_at);
        $this->assertSame('booked', $fresh->status);
        // Der Beleg bleibt byte-identisch bestehen.
        $this->assertSame($belegNo, (string) $fresh->nutzungseinlage_beleg_no);
        $this->assertSame(2000, (int) $fresh->nutzungseinlage_beleg_cents);
        $this->assertSame($belegCreatedAt, $fresh->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
        $audit = EaAuditLog::where('action', 'booked_depreciation')->firstOrFail();
        $this->assertSame(12, $audit->payload['month']);
        $this->assertSame([['year' => 2026, 'month' => 12]], $audit->payload['affected_months']);
        $this->assertSame(2000, (int) $audit->payload['amount_cents']);
        $this->assertSame($belegNo, $audit->payload['receipt_no']);

        $second = $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($asset), ['year' => 2026]);
        $second->assertOk()
            ->assertJsonPath('already_booked', true)
            ->assertJsonPath('entry.id', $entry->id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    public function test_zero_percent_has_no_booking_and_keeps_the_beleg(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'NE-Null-Prozent', 0, 100000);
        $plan = $this->planRow($asset, 2026);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertSame(0, $this->prepare(2026)['ne']);
        $belegNo = $plan->fresh()->nutzungseinlage_beleg_no;
        $this->assertNull($belegNo);
        $createdAt = $plan->fresh()->nutzungseinlage_beleg_created_at?->toIso8601String();

        $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($asset), ['year' => 2026])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Für dieses Jahr ist keine betriebliche Abschreibung vorhanden.');

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::where('action', 'booked_depreciation')->count());
        $fresh = $this->planRow($asset, 2026);
        $this->assertNull($fresh->ea_entry_id);
        $this->assertNull($fresh->booked_at);
        $this->assertSame('planned', $fresh->status);
        $this->assertNull($fresh->nutzungseinlage_beleg_no);
        $this->assertSame(0, (int) $fresh->nutzungseinlage_beleg_cents);
        $this->assertSame($createdAt, $fresh->nutzungseinlage_beleg_created_at?->toIso8601String());
    }

    /**
     * #396 (Option (b)): die betriebliche 31.12.-AfA entsteht ausschließlich
     * in der Abschlussvorbereitung; der manuelle Endpunkt lehnt sie mit
     * deutscher 422 ab — diese Ablehnung ist in
     * EaAssetDepreciationBookingTest::test_a_manual_business_booking_is_rejected_before_and_after_the_preparation
     * vollständig abgedeckt, hier nur für dieses 50-%-Betriebsgut als
     * Vorbedingung der Vorbereitung festgehalten.
     */
    public function test_a_business_asset_books_its_afa_only_via_the_closing_preparation(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Betriebsgut-Regression', 50, 100000, '2026-01-01', 'business');

        $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($asset), ['year' => 2026])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Die betriebliche AfA wird ausschließlich in der Abschlussvorbereitung gebucht. Ein manueller Buchungsweg besteht nicht.');
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());

        $this->assertSame(1, $this->prepare(2026)['afa']);

        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->firstOrFail();
        $this->assertSame(10000, (int) $entry->amount_cents);
        $this->assertSame(10000, (int) $entry->business_amount_cents);
        $this->assertSame('AV-'.$asset->id.'-2026', $entry->receipt_no);
        $this->assertSame(2026, (int) $entry->year);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);

        $plan = $this->planRow($asset, 2026);
        $this->assertSame((int) $entry->id, (int) $plan->ea_entry_id);
        $this->assertSame('booked', $plan->status);
        $this->assertNull($plan->nutzungseinlage_beleg_no);
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());

        // Zweite Vorbereitung: kein Duplikat, kein zweiter Audit-Eintrag.
        $this->assertSame(0, $this->prepare(2026)['afa']);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());
        $this->assertSame((int) $entry->id, (int) $this->planRow($asset, 2026)->ea_entry_id);
    }

    public function test_a_group_member_books_exactly_one_group_entry_and_locks_the_group(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Gruppenmitglied-1', 10, 100000);
        $second = $this->createAsset($token, 'Gruppenmitglied-2', 10, 100000);
        $groupId = $this->createGroup($token, 'NE-Gruppe', 10);
        $this->assign($token, $groupId, $first);
        $this->assign($token, $groupId, $second);

        $group = EaAssetGroup::forCurrentBrand()->findOrFail($groupId);
        $groupRow = $group->years()->where('year', 2026)->firstOrFail();
        $this->assertNull($groupRow->nutzungseinlage_beleg_no);
        $this->assertSame(1, $this->prepare(2026)['ne_group']);
        $belegNo = (string) $groupRow->fresh()->nutzungseinlage_beleg_no;
        // Zwei Mitglieder × (100000 ct / 5) × 10 % = 4000 ct je Gruppenjahr.
        $this->assertSame(4000, (int) $groupRow->nutzungseinlage_beleg_cents);

        $firstBooking = $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($first), ['year' => 2026]);
        $firstBooking->assertCreated()
            ->assertJsonPath('entry.amount_cents', 4000)
            ->assertJsonPath('entry.receipt_no', $belegNo)
            ->assertJsonPath('entry.month', 12)
            ->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_no', $belegNo);
        $entryId = (int) $firstBooking->json('entry.id');

        $groupRow->refresh();
        $this->assertSame($entryId, (int) $groupRow->ea_entry_id);
        $this->assertNotNull($groupRow->booked_at);
        $this->assertSame('booked', $groupRow->status);
        $this->assertSame($entryId, (int) $groupRow->entry->id);
        $this->assertNull($this->planRow($first, 2026)->ea_entry_id);
        $this->assertNull($this->planRow($second, 2026)->ea_entry_id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $audit = EaAuditLog::where('action', 'booked_depreciation')->firstOrFail();
        $this->assertSame('ea_asset_group', $audit->subject_type);
        $this->assertSame($groupId, (int) $audit->subject_id);
        $this->assertSame($entryId, $audit->payload['entry_id']);
        $this->assertSame(12, $audit->payload['month']);
        $this->assertSame([['year' => 2026, 'month' => 12]], $audit->payload['affected_months']);
        $this->assertSame(4000, (int) $audit->payload['amount_cents']);
        $this->assertSame($belegNo, $audit->payload['receipt_no']);

        $secondBooking = $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($second), ['year' => 2026]);
        $secondBooking->assertOk()
            ->assertJsonPath('already_booked', true)
            ->assertJsonPath('entry.id', $entryId);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'booked_depreciation')->count());

        $this->assertTrue(app(EaAssetGroupService::class)->hasBookedYear($group->refresh()));
        $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/asset-groups/'.$groupId, [
            'name' => 'NE-Gruppe (geändert)', 'business_share' => 15,
        ])->assertUnprocessable()->assertJsonPath('error', EaAssetGroupService::BOOKED_GROUP_MESSAGE);
        $this->assertSame(10, (int) $group->refresh()->business_share);
    }

    public function test_a_group_member_without_a_group_year_is_rejected(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'NE-Gruppenjahr fehlt', 10, 100000);
        $groupId = $this->createGroup($token, 'NE-Gruppe ohne Jahr', 10);
        $this->assign($token, $groupId, $asset);
        EaAssetGroup::findOrFail($groupId)->years()->where('year', 2027)->delete();

        $this->withHeaders($this->bearer($token))->postJson($this->bookUrl($asset), ['year' => 2027])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Für dieses Jahr ist keine betriebliche Abschreibung vorhanden.');
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_the_command_books_the_elapsed_year_for_an_asset_and_a_group_idempotently(): void
    {
        $this->travelTo('2026-08-15 12:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Kommando-Einzelgut', 10, 100000, '2025-01-01');
        $groupAsset = $this->createAsset($token, 'Kommando-Gruppenmitglied', 10, 100000, '2025-01-01');
        $groupId = $this->createGroup($token, 'Kommando-Gruppe', 10);
        $this->assign($token, $groupId, $groupAsset);
        $groupRow = EaAssetGroup::findOrFail($groupId)->years()->where('year', 2025)->firstOrFail();
        $this->assertNull($groupRow->nutzungseinlage_beleg_no);

        $this->artisan('ea:book-nutzungseinlagen')->assertExitCode(0);

        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->get();
        $this->assertCount(2, $entries);
        $this->assertSame([2000, 2000], $entries->pluck('amount_cents')->map(static fn (mixed $cents): int => (int) $cents)->all());
        foreach ($entries as $entry) {
            // #384: 2025 ist kein Buchungsjahr und wird nicht vorbereitet.
            $this->assertNull($entry->receipt_no);
        }
        $this->assertNotNull($this->planRow($asset, 2025)->ea_entry_id);
        $this->assertNotNull($groupRow->fresh()->ea_entry_id);
        $this->assertNull($this->planRow($asset, 2026)->ea_entry_id);

        $this->artisan('ea:book-nutzungseinlagen')->assertExitCode(0);
        $this->assertSame(2, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(2, EaAuditLog::where('action', 'booked_depreciation')->count());
    }

    public function test_the_command_books_the_current_year_on_new_years_eve_only(): void
    {
        $this->travelTo('2026-12-31 23:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Silvester-Gut', 10, 100000);

        $this->artisan('ea:book-nutzungseinlagen')->assertExitCode(0);

        $this->assertNotNull($this->planRow($asset, 2026)->ea_entry_id);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
    }

    public function test_a_dry_run_writes_nothing_and_a_closed_december_no_longer_blocks_the_booking(): void
    {
        $this->travelTo('2026-08-15 12:00:00');
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Trockenlauf-Gut', 10, 100000, '2025-01-01');

        $this->artisan('ea:book-nutzungseinlagen', ['--year' => 2025, '--dry-run' => true])
            ->expectsOutputToContain('Trockenlauf-Gut')
            ->assertExitCode(0);
        $this->assertSame(0, EaEntry::count());
        $this->assertNull($this->planRow($asset, 2025)->ea_entry_id);

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2025,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // D-136: der abgeschlossene Dezember wird nicht mehr übersprungen.
        // Die Buchung kommt zustande und trägt die Dezember-Wirkung im Audit;
        // ohne signierten Nachweis gibt es noch kein Dirty-Flag.
        $this->artisan('ea:book-nutzungseinlagen', ['--year' => 2025])
            ->expectsOutputToContain('1 gebucht')
            ->assertExitCode(0);
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
        $this->assertNotNull($this->planRow($asset, 2025)->ea_entry_id);
        $bookingAudit = EaAuditLog::where('action', 'booked_depreciation')->firstOrFail();
        $this->assertSame([['year' => 2025, 'month' => 12]], $bookingAudit->payload['affected_months']);
    }

    public function test_the_group_booking_columns_exist_and_accept_model_writes(): void
    {
        $this->assertTrue(Schema::hasColumn('ea_asset_group_years', 'ea_entry_id'));
        $this->assertTrue(Schema::hasColumn('ea_asset_group_years', 'booked_at'));

        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Spalten-Gut', 10, 100000);
        $groupId = $this->createGroup($token, 'Spalten-Gruppe', 10);
        $this->assign($token, $groupId, $asset);

        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'day' => 31,
            'direction' => 'expense',
            'kind_type' => 'AfA',
            'category' => 'AfA',
            'description' => 'Jahresabschluss Spalten-Gruppe (Nutzungseinlage)',
            'e1a_code' => '9130',
            'business_share' => 100,
            'amount_cents' => 2000,
            'business_amount_cents' => 2000,
            'receipt_no' => 'NE-2026-001',
        ]);
        $row = EaAssetGroupYear::where('ea_asset_group_id', $groupId)->where('year', 2026)->firstOrFail();
        $row->forceFill(['ea_entry_id' => $entry->id, 'booked_at' => now(), 'status' => 'booked'])->save();

        $this->assertSame($entry->id, (int) $row->fresh()->ea_entry_id);
        $this->assertSame($entry->id, (int) $row->fresh()->entry->id);
        $this->assertNotNull($row->fresh()->booked_at);
    }

    public function test_group_audit_carries_old_and_new_share_months_delta_and_receipt(): void
    {
        $token = $this->tokenFor();
        $groupId = $this->createGroup($token, 'Anteile-Gruppe', 25);
        $asset = $this->createAsset($token, 'Anteile-Gut', 10, 100000);
        $this->assign($token, $groupId, $asset);

        $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/asset-groups/'.$groupId, [
            'name' => 'Anteile-Gruppe (geändert)', 'business_share' => 75,
        ])->assertOk();

        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->firstOrFail();
        $payload = $audit->payload;
        $this->assertSame(25, $payload['previous_business_share']);
        $this->assertSame(75, $payload['business_share']);
        $this->assertSame(75, $payload['new_business_share']);
        $this->assertSame(50000, (int) $payload['amount_delta_cents']);
        $this->assertSame('GR-'.$groupId, $payload['receipt_no']);
        $this->assertSame((int) now()->format('Y'), $payload['change_year']);
        $this->assertSame((int) now()->format('n'), $payload['change_month']);
        $this->assertStringContainsString('Betriebsanteil von 25 % auf 75 %', (string) $payload['description']);

        $year = (int) now()->format('Y');
        $this->assertContains(['year' => $year, 'month' => 12], $payload['affected_months']);
        $this->assertContains(['year' => $year + 1, 'month' => 1], $payload['affected_months']);
        $this->assertContains(['year' => $year, 'month' => (int) now()->format('n')], $payload['affected_months']);
    }

    private function createAsset(
        string $token,
        string $name,
        int $share,
        int $cost,
        string $date = '2026-01-01',
        string $scope = 'nutzungseinlage',
    ): EaAsset {
        $payload = [
            'name' => $name,
            'invoice_no' => 'D-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => $date,
            'cost_cents' => $cost,
            'useful_life_years' => 5,
            'business_share' => $share,
            'scope' => $scope,
            'method' => 'linear',
        ];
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
            ->postJson('/api/management/ea/asset-groups/'.$groupId.'/assets', ['asset_id' => $asset->id])
            ->assertOk();
    }

    private function bookUrl(EaAsset $asset): string
    {
        return '/api/management/ea/assets/'.$asset->id.'/book-depreciation';
    }

    private function planRow(EaAsset $asset, int $year): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('year', $year)
            ->firstOrFail();
    }

    /** @return array<string, int> */
    private function prepare(int $year): array
    {
        return app(EaClosingPreparationService::class)->prepare($year);
    }
}
