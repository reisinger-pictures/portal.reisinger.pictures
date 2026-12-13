<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\EaAssetCarryOver;
use App\Ea\Support\Share;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Support\BrandRegistry;

/**
 * D-130 (#287/#286): die Nutzungseinlage wird bis zum Verbrauch der
 * kumulierten Belege der Nutzungseinlage (0 ct Restbuchwert) fortgeschrieben; die
 * Nutzungsdauer bestimmt nur die Höhe der Jahres-AfA. Betriebliche Güter
 * behalten den festen Plan.
 */
class EaAssetNutzungseinlageFortsetzungTest extends EaBookkeepingTestCase
{
    public function test_private_asset_continues_beyond_useful_life_until_initial_cost_is_reached(): void
    {
        // 100000 ct / 2 Jahre / 30 %, Julikauf: 25000 (halbes Jahr) und 50000
        // sind gebucht; die kumulierten Belege der Nutzungseinlage betragen 22500 ct. Die
        // Jahresrate bleibt 50000 ct, der Beleg der Nutzungseinlage 15000 ct — es braucht
        // weitere fünf Jahre plus eine gekappte Schlusszeile (2500 ct).
        $asset = $this->asset('Privat-Fortlauf', 30, 2020, 2, '2020-07-15');
        $this->year($asset, 2020, 25000, 7500, 75000);
        $this->year($asset, 2021, 50000, 15000, 25000);

        $carryOver = new EaAssetCarryOver;
        foreach (range(2022, 2027) as $targetYear) {
            $this->assertSame(1, $carryOver->carryOver($targetYear, BrandRegistry::currentId()));
        }
        $this->assertSame(0, $carryOver->carryOver(2028, BrandRegistry::currentId()));

        $rows = $asset->years()->orderBy('year')->get();
        $this->assertSame(range(2020, 2027), $rows->pluck('year')->all());
        $this->assertSame(100000, (int) $rows->sum('nutzungseinlage_beleg_cents'));

        $row = $rows->where('year', 2022)->first();
        $this->assertSame(50000, (int) $row->depreciation_cents);
        $this->assertSame(15000, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(30, (int) $row->usage_percent);
        $this->assertSame(15000, (int) $row->business_use_cents);
        $this->assertSame(62500, (int) $row->book_value_cents);
        $this->assertSame('nutzungseinlage', $row->scope);
        $this->assertSame('linear', $row->method);
        // #384: 2022 ist kein Buchungsjahr und die Folgezeile entsteht
        // ohnehin ohne Nummer; der Beleg (Betrag/Zeitpunkt) wird geschrieben.
        $this->assertNull($row->nutzungseinlage_beleg_no);
        $this->assertNotNull($row->nutzungseinlage_beleg_created_at);

        $last = $rows->last();
        $this->assertSame(8332, (int) $last->depreciation_cents);
        $this->assertSame(2500, (int) $last->nutzungseinlage_beleg_cents);
        $this->assertSame(0, (int) $last->book_value_cents);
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
        // 100000 ct / 5 Jahre / 30 %, Julikauf: 10000, 20000 × 4 gebucht
        // (kumulierter Beleg der Nutzungseinlage 27000 ct). Die Jahresrate bleibt 20000 ct
        // und der Beleg der Nutzungseinlage 6000 ct — die Reihe läuft über die Nutzungsdauer
        // hinaus weiter, bis die Belege der Nutzungseinlage die Kosten erreicht haben.
        $asset = $this->asset('Langzeit', 30, 2020, 5, '2020-07-15');
        foreach ([
            [10000, 90000], [20000, 70000], [20000, 50000], [20000, 30000], [20000, 10000],
        ] as $index => [$depreciation, $book]) {
            $this->year($asset, 2020 + $index, $depreciation, Share::apply($depreciation, 30), $book);
        }

        $carryOver = new EaAssetCarryOver;
        $this->assertSame(1, $carryOver->carryOver(2025, BrandRegistry::currentId()));
        $row = $asset->years()->where('year', 2025)->firstOrFail();
        $this->assertSame(20000, (int) $row->depreciation_cents);
        $this->assertSame(67000, (int) $row->book_value_cents);
        $this->assertSame(6000, (int) $row->nutzungseinlage_beleg_cents);

        foreach (range(2026, 2037) as $targetYear) {
            $this->assertSame(1, $carryOver->carryOver($targetYear, BrandRegistry::currentId()));
        }
        $this->assertSame(0, $carryOver->carryOver(2038, BrandRegistry::currentId()));
        $this->assertSame(100000, (int) $asset->years()->sum('nutzungseinlage_beleg_cents'));
        $this->assertSame(0, (int) $asset->years()->reorder()->orderByDesc('year')->first()->book_value_cents);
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
        // Julikauf 2024, Nutzungsdauer 2, Anteil 5 %: 25000 und 50000 ct
        // gebucht (kumulierter Beleg der Nutzungseinlage 3750 ct). Die Jahresrate bleibt
        // 50000 ct, der Beleg der Nutzungseinlage 2500 ct — die Laufzeit ist dynamisch
        // `2 / 0,05` Jahre, also deutlich länger als die Nutzungsdauer.
        $asset = $this->asset('Kleinanteil', 5, 2024, 2, '2024-07-15');
        $this->year($asset, 2024, 25000, 1250, 75000);
        $this->year($asset, 2025, 50000, 2500, 25000);

        $carryOver = new EaAssetCarryOver;
        $this->assertSame(1, $carryOver->carryOver(2026, BrandRegistry::currentId()));
        $row = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame(50000, (int) $row->depreciation_cents);
        $this->assertSame(2500, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(5, (int) $row->usage_percent);
        $this->assertSame(93750, (int) $row->book_value_cents);

        // 38 weitere volle Jahre plus eine gekappte Schlusszeile (1250 ct).
        foreach (range(2027, 2064) as $targetYear) {
            $this->assertSame(1, $carryOver->carryOver($targetYear, BrandRegistry::currentId()));
        }
        $this->assertSame(0, $carryOver->carryOver(2065, BrandRegistry::currentId()));
        $this->assertSame(100000, (int) $asset->years()->sum('nutzungseinlage_beleg_cents'));
        $this->assertSame(0, (int) $asset->years()->reorder()->orderByDesc('year')->first()->book_value_cents);
    }

    /**
     * Regression: der Jahreswechsel rechnet das relative Jahr 1-basiert ab
     * Anschaffung. Bei einem Julikauf darf die zweite Zeile nicht erneut
     * halbiert werden (voller Plan: 10000/5000, dann 20000/10000).
     */
    public function test_carry_over_into_the_second_year_does_not_halve_again_after_a_july_purchase(): void
    {
        $asset = $this->asset('Juli-Zweijahr', 50, 2026, 5, '2026-07-15');
        $this->year($asset, 2026, 10000, 5000, 95000);

        $this->assertSame(1, (new EaAssetCarryOver)->carryOver(2027, BrandRegistry::currentId()));

        $row = $asset->years()->where('year', 2027)->firstOrFail();
        $this->assertSame(20000, (int) $row->depreciation_cents);
        $this->assertSame(20000, (int) $row->theoretical_depreciation_cents);
        $this->assertSame(10000, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(85000, (int) $row->book_value_cents);
        $this->assertSame(50, (int) $row->usage_percent);
    }

    /** Regression: der Wechsel ins Anschaffungsjahr legt die halbierte Jahr-1-Zeile an. */
    public function test_carry_over_into_the_purchase_year_creates_the_halved_first_row(): void
    {
        $asset = $this->asset('Juli-Anschaffungsjahr', 50, 2026, 5, '2026-07-15');

        $this->assertSame(1, (new EaAssetCarryOver)->carryOver(2026, BrandRegistry::currentId()));

        $row = $asset->years()->where('year', 2026)->firstOrFail();
        $this->assertSame(10000, (int) $row->depreciation_cents);
        $this->assertSame(10000, (int) $row->theoretical_depreciation_cents);
        $this->assertSame(5000, (int) $row->nutzungseinlage_beleg_cents);
        $this->assertSame(95000, (int) $row->book_value_cents);
        $this->assertSame(50, (int) $row->usage_percent);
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
            'scope' => $businessShare <= 50 ? 'nutzungseinlage' : 'business',
            'method' => 'linear',
        ]);
    }

    private function year(
        EaAsset $asset,
        int $year,
        int $depreciation,
        ?int $nutzungseinlageBeleg,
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

        if ($nutzungseinlageBeleg !== null) {
            // Bestandszeile im Alformat: #267 schreibt alte Nummern nicht um.
            $row->forceFill([
                'nutzungseinlage_beleg_no' => sprintf('EB-%d-%d', $asset->id, $year),
                'theoretical_depreciation_cents' => $depreciation,
                'usage_percent' => (int) $asset->business_share,
                'nutzungseinlage_beleg_cents' => $nutzungseinlageBeleg,
                'nutzungseinlage_beleg_created_at' => now(),
            ])->save();
        }

        return $row;
    }
}
