<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Support\Share;
use App\Models\EaAssetYear;
use App\Models\EaEntry;

/** EUE-055/D-85: der private Beleg der Nutzungseinlage entsteht ohne Benutzeraktion. */
class EaAssetAutoNutzungseinlageBelegTest extends EaBookkeepingTestCase
{
    public function test_a_private_asset_gets_all_planned_nutzungseinlage_belege_at_creation(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Objektiv 35mm',
            'invoice_no' => 'OBJ-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'method' => 'linear',
        ]);
        $response->assertCreated();
        $id = (int) $response->json('asset.id');

        $years = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $id)->orderBy('year')->get();
        // D-130: 240000 ct / 3 Jahre = 80000 ct Jahres-AfA, davon 30 % =
        // 24000 ct Beleg der Nutzungseinlage — zehn Jahre bis die Belege der Nutzungseinlage die Kosten decken.
        $this->assertCount(10, $years);
        $this->assertSame(240000, (int) $years->sum('nutzungseinlage_beleg_cents'));

        foreach ($years as $year) {
            $this->assertNotNull($year->nutzungseinlage_beleg_created_at);
            // #384: der Beleg entsteht ohne Nummer; erst die Vorbereitung vergibt sie.
            $this->assertNull($year->nutzungseinlage_beleg_no);
            $this->assertSame(70, (int) $year->private_use_percent);
            $this->assertSame(30, (int) $year->usage_percent);
            $this->assertSame(
                Share::apply((int) $year->depreciation_cents, 30),
                (int) $year->nutzungseinlage_beleg_cents,
            );
        }

        // #82/D-133: ein privates Gut erzeugt keine Entnahme-Buchung; der Beleg
        // der Nutzungseinlage dokumentiert die fiktive AfA, bis die Jahresbuchung
        // den gekappten Betriebsanteil als Ausgabe bucht.
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAssetYear::forCurrentBrand()->where('status', 'booked')->count());
    }

    public function test_a_business_asset_gets_no_nutzungseinlage_beleg(): void
    {
        $token = $this->tokenFor();
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Betriebliches Gut',
            'invoice_no' => 'BG-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        $this->assertSame(0, EaAssetYear::forCurrentBrand()
            ->whereNotNull('nutzungseinlage_beleg_created_at')->count());
    }

    public function test_the_explicit_endpoint_reports_an_auto_created_nutzungseinlage_beleg_as_already_created(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Privates Gut',
            'invoice_no' => 'PG-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 25,
            'method' => 'linear',
        ]);
        $created->assertCreated();
        $id = (int) $created->json('asset.id');

        $row = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $id)->where('year', 2026)->firstOrFail();
        $createdAt = $row->nutzungseinlage_beleg_created_at?->toIso8601String();

        $response = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$id.'/book-depreciation',
            ['year' => 2026],
        );
        // D-133: der vorhandene Beleg bleibt, die Buchung entsteht zusätzlich.
        $response->assertCreated();
        $response->assertJsonPath('already_created', true);
        $response->assertJsonPath('already_booked', false);
        $response->assertJsonPath('entry.amount_cents', (int) $row->nutzungseinlage_beleg_cents);
        $response->assertJsonPath('nutzungseinlage_beleg.nutzungseinlage_beleg_cents', (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame($createdAt, $row->refresh()->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_carry_over_creates_a_private_nutzungseinlage_beleg_without_user_action(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Fortgeführtes Privatgut',
            'invoice_no' => 'FP-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'method' => 'linear',
        ]);
        $created->assertCreated();
        $id = (int) $created->json('asset.id');

        EaAssetYear::forCurrentBrand()->where('ea_asset_id', $id)->where('year', 2026)->delete();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2026])
            ->assertCreated();

        $row = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $id)->where('year', 2026)->firstOrFail();
        $this->assertNull($row->nutzungseinlage_beleg_no);
        $this->assertNotNull($row->nutzungseinlage_beleg_created_at);
        $this->assertSame(30, (int) $row->usage_percent);
        $this->assertSame(Share::apply((int) $row->depreciation_cents, 30), (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }
}
