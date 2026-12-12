<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use Illuminate\Support\Facades\DB;

/**
 * D-128 (#151): Wirtschaftsgutarten.
 *
 * Bewegliche Güter behalten Teilwert/9130/Nutzungsdauer (und GWG) unverändert.
 * Gebäude werden linear mit 2,5 % oder 1,5 % pro Jahr abgeschrieben; der Satz
 * ist die Rechengrundlage, nicht ein abgeleitetes Nutzungsjahr. Grund und Boden
 * hat weder Kennzahl noch Nutzungsdauer noch AfA-Plan — die Entnahme bei
 * Anschaffung bleibt wie bei den anderen Gütern.
 */
class EaAssetKindApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     */
    private function createAsset(string $token, array $overrides = []): array
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', array_merge([
            'name' => 'Testgut',
            'invoice_no' => 'AK-1',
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

    public function test_a_movable_asset_keeps_the_existing_linear_plan(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token);

        $this->assertSame('movable', $asset['asset_kind']);
        $this->assertNull($asset['building_rate_per_10000']);
        $this->assertSame(10, $asset['useful_life_years']);
        $this->assertCount(10, $asset['years']);
        $this->assertSame(20000, $asset['years'][0]['depreciation_cents']);
    }

    public function test_a_building_at_two_and_a_half_percent_uses_the_rate_not_the_useful_life(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Bürogebäude',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
            // Die Angabe bleibt als Stammdatum erhalten, ist aber nicht die
            // Rechengrundlage.
            'useful_life_years' => 50,
            'cost_cents' => 12000000,
        ]);

        $this->assertSame('building', $asset['asset_kind']);
        $this->assertSame(250, $asset['building_rate_per_10000']);
        $this->assertCount(40, $asset['years']);

        // 12.000.000 × 2,5 % = 300.000 Cent pro Jahr; das letzte Jahr schreibt
        // den Rest bis auf den Erinnerungswert von 1 Cent ab.
        $years = collect($asset['years'])->keyBy('year');
        $this->assertSame(300000, $years[2026]['depreciation_cents']);
        $this->assertSame(299999, $years[2065]['depreciation_cents']);
        $this->assertSame(1, $years[2065]['book_value_cents']);
        $this->assertSame('linear', $years[2065]['method']);
    }

    public function test_a_building_at_one_and_a_half_percent_halves_the_first_year_from_july(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Wohngebäude',
            'asset_kind' => 'building',
            'building_rate_per_10000' => 150,
            'purchase_date' => '2026-08-15',
            'cost_cents' => 12000000,
        ]);

        // #464: the July half-year gets its own stub year (2093) instead of
        // ballooning to 209.999 ct in the nominal 67th rate year (2092).
        $this->assertCount(68, $asset['years']);

        $years = collect($asset['years'])->keyBy('year');
        // 12.000.000 × 1,5 % = 180.000 Cent; Anschaffung ab Juli = halber Satz.
        $this->assertSame(90000, $years[2026]['depreciation_cents']);
        $this->assertSame(180000, $years[2027]['depreciation_cents']);
        $this->assertSame(180000, $years[2092]['depreciation_cents']);
        $this->assertSame(30000, $years[2092]['book_value_cents']);
        $this->assertSame(29999, $years[2093]['depreciation_cents']);
        $this->assertSame(1, $years[2093]['book_value_cents']);
    }

    public function test_a_building_requires_one_of_the_two_rates_and_stays_linear(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Gebäude ohne Satz',
            'invoice_no' => 'AK-2',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 40,
            'business_share' => 100,
            'method' => 'linear',
            'asset_kind' => 'building',
        ])->assertStatus(422)->assertJsonValidationErrors('building_rate_per_10000');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Gebäude degressiv',
            'invoice_no' => 'AK-3',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 40,
            'business_share' => 100,
            'method' => 'degressive',
            'degressive_rate' => 2000,
            'asset_kind' => 'building',
            'building_rate_per_10000' => 250,
        ])->assertStatus(422)->assertJsonValidationErrors('method');
    }

    public function test_land_has_no_category_no_useful_life_and_no_plan(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Grundstück',
            'asset_kind' => 'land',
            // Der Sonderfall lehnt die beiden Felder nicht ab, er verwirft sie.
            'useful_life_years' => 10,
            'category' => 'Laptop',
            'cost_cents' => 5000000,
        ]);

        $this->assertSame('land', $asset['asset_kind']);
        $this->assertNull($asset['useful_life_years']);
        $this->assertNull($asset['building_rate_per_10000']);
        $this->assertNull($asset['category']);
        $this->assertSame([], $asset['years']);
        $this->assertSame('linear', $asset['method']);

        $this->assertSame(0, DB::table('ea_asset_years')->where('ea_asset_id', $asset['id'])->count());
        // Kein AfA-Plan heißt auch: kein Beleg der Nutzungseinlage, keine AfA-Buchung.
        $this->assertSame(0, DB::table('ea_asset_years')->where('ea_asset_id', $asset['id'])->count());
        $this->assertSame(0, DB::table('ea_entries')
            ->where('external_id', 'entnahme:'.$asset['id'].':-:2026')->count());

        // Der Hinweis auf fehlende Vorjahres-AfA entsteht für Grund und Boden
        // nicht, weil es dort keinen Plan gibt.
        $codes = array_column($asset['warnings'] ?? [], 'code');
        $this->assertNotContains('EUE-056', $codes);
        $this->assertNotContains('EUE-057', $codes);
    }

    public function test_land_keeps_the_acquisition_entnahme_for_a_private_share(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Grundstück gemischt',
            'asset_kind' => 'land',
            'business_share' => 60,
            'cost_cents' => 5000000,
        ]);

        $this->assertSame([], $asset['years']);

        // #384: die Entnahme entsteht ohne Nummer (das mitgelieferte `AK-1`
        // wird verworfen und hängt am stabilen `external_id` des Guts).
        $entry = DB::table('ea_entries')
            ->where('external_id', 'entnahme:'.$asset['id'].':-:2026')
            ->where('kind_type', 'Entnahme')
            ->first();
        $this->assertNotNull($entry);
        $this->assertNull($entry->receipt_no);
        // 5.000.000 × 40 % privat = 2.000.000 Cent.
        $this->assertSame(2000000, (int) $entry->amount_cents);
    }

    public function test_land_ignores_a_later_partial_update_without_an_asset_kind(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, [
            'name' => 'Grundstück Alt',
            'asset_kind' => 'land',
            'cost_cents' => 5000000,
        ]);

        // Ein älterer Client (z. B. die Anteilsänderung im Panel) sendet keine
        // Wirtschaftsgutart. Das bestehende Gut bleibt Grund und Boden.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/assets/{$asset['id']}", [
                'name' => 'Grundstück Alt',
                'invoice_no' => 'AK-1',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 5000000,
                'useful_life_years' => 10,
                'business_share' => 70,
                'method' => 'linear',
                'category' => 'Laptop',
                'is_nutzungseinlage' => false,
            ])
            ->assertOk();

        $updated = EaAsset::forCurrentBrand()->findOrFail($asset['id']);
        $this->assertSame(EaAsset::KIND_LAND, $updated->asset_kind);
        $this->assertNull($updated->useful_life_years);
        $this->assertNull($updated->category);
        $this->assertSame(0, $updated->years()->count());
    }

    public function test_an_unknown_asset_kind_is_rejected(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Fahrzeug',
            'invoice_no' => 'AK-4',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 10,
            'business_share' => 100,
            'method' => 'linear',
            'asset_kind' => 'vehicle',
        ])->assertStatus(422)->assertJsonValidationErrors('asset_kind');
    }
}
