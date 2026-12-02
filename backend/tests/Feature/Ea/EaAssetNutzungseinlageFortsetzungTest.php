<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\EaAssetCarryOver;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Support\BrandRegistry;

/**
 * #226/Option A: die Nutzungseinlage wird bis zum Kostenverbrauch (1 ct
 * Restbuchwert) fortgeschrieben; die Nutzungsdauer bestimmt nur die Höhe der
 * Jahres-AfA. Betriebliche Güter behalten den festen Plan.
 */
class EaAssetNutzungseinlageFortsetzungTest extends EaBookkeepingTestCase
{
    public function test_private_asset_continues_beyond_useful_life_until_initial_cost_is_reached(): void
    {
        // 100000 ct / 2 Jahre, Julikauf: 25000 (halbes Jahr), 50000, dann
        // 24999 ct bis auf 1 ct. Das dritte Jahr liegt jenseits der
        // Nutzungsdauer und entsteht trotzdem.
        $asset = $this->asset('Privat-Fortlauf', 30, 2020, 2, '2020-07-15');
        $this->year($asset, 2020, 25000, 7500, 75000);
        $this->year($asset, 2021, 50000, 15000, 25000);

        $this->assertSame(1, (new EaAssetCarryOver)->carryOver(2022, BrandRegistry::currentId()));
        $this->assertSame(0, (new EaAssetCarryOver)->carryOver(2023, BrandRegistry::currentId()));

        $rows = $asset->years()->orderBy('year')->get();
        $this->assertSame([2020, 2021, 2022], $rows->pluck('year')->all());
        $this->assertSame(30000, (int) $rows->sum('eigenbeleg_cents'));

        $row = $rows->where('year', 2022)->first();
        $this->assertSame(24999, (int) $row->depreciation_cents);
        $this->assertSame(7500, (int) $row->eigenbeleg_cents);
        $this->assertSame(30, (int) $row->usage_percent);
        $this->assertSame(7500, (int) $row->business_use_cents);
        $this->assertSame(1, (int) $row->book_value_cents);
        $this->assertSame('nutzungseinlage', $row->scope);
        $this->assertSame('linear', $row->method);
        $this->assertSame(sprintf('EB-%d-001', $row->year), $row->eigenbeleg_no);
    }

    public function test_business_asset_stops_at_the_end_of_its_useful_life(): void
    {
        $asset = $this->asset('Betrieb-Fest', 100, 2024, 2);
        $this->year($asset, 2024, 50000, null);
        $this->year($asset, 2025, 50000, null);

        // Der Zielaufruf liegt außerhalb des API-Fensters, die Domäne selbst
        // darf ihn prüfen: betriebliche Güter bekommen keine Fortführung.
        $this->assertSame(0, (new EaAssetCarryOver)->carryOver(2026, BrandRegistry::currentId()));
        $this->assertSame(2, $asset->years()->count());
    }

    public function test_continuation_keeps_the_residual_book_value_for_a_long_life_asset(): void
    {
        // 100000 ct / 5 Jahre, Julikauf: 10000, 20000 × 4 und als sechstes
        // (über die Nutzungsdauer hinaus, 2025) 9999 ct bis auf 1 ct Rest.
        $asset = $this->asset('Langzeit', 30, 2020, 5, '2020-07-15');
        foreach ([
            [10000, 90000], [20000, 70000], [20000, 50000], [20000, 30000], [20000, 10000],
        ] as $index => [$depreciation, $book]) {
            $this->year($asset, 2020 + $index, $depreciation, Share::apply($depreciation, 30), $book);
        }

        $this->assertSame(1, (new EaAssetCarryOver)->carryOver(2025, BrandRegistry::currentId()));
        $row = $asset->years()->where('year', 2025)->firstOrFail();
        $this->assertSame(9999, (int) $row->depreciation_cents);
        $this->assertSame(1, (int) $row->book_value_cents);
        $this->assertSame(3000, (int) $row->eigenbeleg_cents);
        $this->assertSame(0, (new EaAssetCarryOver)->carryOver(2026, BrandRegistry::currentId()));
    }

    public function test_a_disposed_private_asset_is_not_continued(): void
    {
        $asset = $this->asset('Privat-Veräußert', 30, 2020, 2);
        $this->year($asset, 2020, 50000, 15000);
        $this->year($asset, 2021, 50000, 15000);
        $asset->forceFill(['status' => 'disposed', 'disposed_on' => '2022-06-01'])->save();

        $this->assertSame(0, (new EaAssetCarryOver)->carryOver(2022, BrandRegistry::currentId()));
        $this->assertSame(2, $asset->years()->count());
    }

    public function test_continuation_uses_the_business_share_even_for_a_very_small_share(): void
    {
        // Julikauf 2024, Nutzungsdauer 2: 25000, 50000 und im dritten Jahr
        // 24999 ct. Nur dieses dritte Jahr liegt jenseits der Nutzungsdauer.
        $asset = $this->asset('Kleinanteil', 5, 2024, 2, '2024-07-15');
        $this->year($asset, 2024, 25000, 1250, 75000);
        $this->year($asset, 2025, 50000, 2500, 25000);

        $this->assertSame(1, (new EaAssetCarryOver)->carryOver(2026, BrandRegistry::currentId()));
        $row = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame(24999, (int) $row->depreciation_cents);
        $this->assertSame(1250, (int) $row->eigenbeleg_cents);
        $this->assertSame(5, (int) $row->usage_percent);
        $this->assertSame(1, (int) $row->book_value_cents);
    }

    private function asset(
        string $name,
        int $businessShare,
        int $purchaseYear,
        int $life,
        ?string $purchaseDate = null,
    ): EaAsset {
        return EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => $name,
            'invoice_no' => 'PF-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => $purchaseDate ?? $purchaseYear.'-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => $life,
            'business_share' => $businessShare,
            'scope' => $businessShare < 50 ? 'nutzungseinlage' : 'business',
            'method' => 'linear',
        ]);
    }

    private function year(
        EaAsset $asset,
        int $year,
        int $depreciation,
        ?int $eigenbeleg,
        ?int $bookValueCents = null,
    ): EaAssetYear {
        $privatePercent = 100 - (int) $asset->business_share;
        $privateCents = Share::apply($depreciation, $privatePercent);

        $row = EaAssetYear::create([
            'brand' => $asset->brand,
            'ea_asset_id' => $asset->id,
            'year' => $year,
            'scope' => $asset->scope,
            'method' => 'linear',
            'depreciation_cents' => $depreciation,
            'book_value_cents' => $bookValueCents ?? 100000 - ($depreciation * ($year - (int) $asset->purchase_date->format('Y') + 1)),
            'private_use_percent' => $privatePercent,
            'private_use_cents' => $privateCents,
            'business_use_cents' => $depreciation - $privateCents,
            'status' => 'planned',
        ]);

        if ($eigenbeleg !== null) {
            // Bestandszeile im Alformat: #267 schreibt alte Nummern nicht um.
            $row->forceFill([
                'eigenbeleg_no' => sprintf('EB-%d-%d', $asset->id, $year),
                'theoretical_depreciation_cents' => $depreciation,
                'usage_percent' => (int) $asset->business_share,
                'eigenbeleg_cents' => $eigenbeleg,
                'eigenbeleg_created_at' => now(),
            ])->save();
        }

        return $row;
    }
}
