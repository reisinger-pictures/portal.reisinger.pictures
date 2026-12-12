<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use Illuminate\Support\Facades\DB;

/** D-85: idempotenter Jahreswechsel ohne Veränderung bestehender Zeilen. */
class EaAssetCarryOverTest extends EaBookkeepingTestCase
{
    public function test_carry_over_creates_only_missing_rows_and_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Fortgeführt', 100);
        $disposed = $this->asset('Veräußert', 100);
        $disposed->forceFill(['status' => 'disposed', 'disposed_on' => '2026-01-01'])->save();
        $foreign = $this->asset('Fremd', 100, self::OTHER_BRAND);

        foreach ([$asset, $disposed, $foreign] as $subject) {
            EaAssetYear::where('ea_asset_id', $subject->id)->where('year', 2026)->delete();
        }

        // Eine vorhandene Zeile trägt einen bewusst abweichenden Wert; sie
        // darf vom Carry-over nie überschrieben werden.
        EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2025)->update(['depreciation_cents' => 12345]);

        $first = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets/carry-over', ['year' => 2026]);
        $first->assertCreated();
        $first->assertJsonPath('created', 1);

        // 240000 ct / 3 = 80000 ct je Jahr; das dritte Jahr schreibt bis auf
        // 1 ct Erinnerungswert ab (EUE-049/EUE-050): 119999 ct, Rest 1 ct.
        $created = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertSame(2025, (int) $created->carry_over_from_year);
        $this->assertSame('business', $created->scope);
        $this->assertSame('planned', $created->status);
        $this->assertNull($created->ea_entry_id);
        $this->assertSame(79999, (int) $created->depreciation_cents);
        $this->assertSame(1, (int) $created->book_value_cents);
        $this->assertIsInt(DB::table('ea_asset_years')->where('id', $created->id)->value('depreciation_cents'));
        $this->assertIsInt(DB::table('ea_asset_years')->where('id', $created->id)->value('carry_over_from_year'));
        $this->assertNull(DB::table('ea_asset_years')->where('id', $created->id)->value('nutzungseinlage_beleg_cents'));

        $this->assertSame(12345, (int) DB::table('ea_asset_years')
            ->where('ea_asset_id', $asset->id)->where('year', 2025)->value('depreciation_cents'));
        $this->assertSame(0, EaAssetYear::where('ea_asset_id', $disposed->id)->where('year', 2026)->count());
        $this->assertSame(0, EaAssetYear::where('ea_asset_id', $foreign->id)->where('year', 2026)->count());

        $second = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets/carry-over', ['year' => 2026]);
        $second->assertOk();
        $second->assertJsonPath('created', 0);
        $this->assertSame(3, EaAssetYear::where('ea_asset_id', $asset->id)->count());
        $this->assertSame(2, EaAuditLog::where('action', 'carry_over')->count());
    }

    public function test_private_assets_are_carried_over_into_the_private_directory(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Privat', 25);
        EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->delete();

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets/carry-over', ['year' => 2026]);
        $response->assertCreated();
        $response->assertJsonPath('created', 1);

        $row = EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertSame('nutzungseinlage', $row->scope);
        $this->assertSame(75, (int) DB::table('ea_asset_years')->where('id', $row->id)->value('private_use_percent'));
    }

    /**
     * D-130: ohne Betriebsanteil gibt es keinen Beleg der Nutzungseinlage-Verbrauch. Der
     * Jahreswechsel folgt dem endlichen, ab Anschaffungsjahr indexierten
     * Festplan und legt jenseits der Nutzungsdauer keine Zeile an.
     */
    public function test_carry_over_with_a_zero_share_uses_the_finite_indexed_plan(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Null-Anteil', 0);
        EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->delete();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2026])
            ->assertCreated()
            ->assertJsonPath('created', 1);

        $row = EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
        $this->assertSame(79999, (int) $row->depreciation_cents);
        $this->assertSame(1, (int) $row->book_value_cents);
        $this->assertSame(0, (int) $row->nutzungseinlage_beleg_cents);
        // #383/#384: genau 0 % bleibt auch nach Carry-over und Vorbereitung ohne Nummer.
        $this->assertNull($row->nutzungseinlage_beleg_no);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027])
            ->assertOk()
            ->assertJsonPath('created', 0);
    }

    public function test_carry_over_after_a_switch_uses_the_last_saved_book_value(): void
    {
        $token = $this->tokenFor();
        $asset = EaAsset::create([
            'brand' => 'rp',
            'name' => 'Umgestellt',
            'invoice_no' => 'R-Umgestellt',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'degressive_rate' => 3000,
            'switched_to_linear_at' => now(),
        ]);

        // Gebuchtes Jahr: 30 % degressiv von 240000 = 72000, Restbuchwert 168000.
        // Nach dem Wechsel ist genau dieser gespeicherte Rest die Basis — nicht
        // der ursprüngliche Plan und nicht der degressive Folgesatz.
        EaAssetYear::create([
            'brand' => 'rp',
            'ea_asset_id' => $asset->id,
            'year' => 2026,
            'scope' => 'business',
            'method' => 'degressive',
            'depreciation_cents' => 72000,
            'book_value_cents' => 168000,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 72000,
            'status' => 'booked',
        ]);

        $first = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027]);
        $first->assertCreated()->assertJsonPath('created', 1);

        $row2027 = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2027)->firstOrFail();
        $this->assertSame(2026, (int) $row2027->carry_over_from_year);
        $this->assertSame('linear', $row2027->method);
        // 168000 ct auf zwei Restjahre: 84000 ct AfA, Rest 84000 ct.
        $this->assertSame(84000, (int) $row2027->depreciation_cents);
        $this->assertSame(84000, (int) $row2027->book_value_cents);

        // Der Jahreswechsel bleibt idempotent und überschreibt die Zeile nicht.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027])
            ->assertOk()
            ->assertJsonPath('created', 0);
        $this->assertSame(84000, (int) $row2027->fresh()->depreciation_cents);

        $second = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2028]);
        $second->assertCreated()->assertJsonPath('created', 1);

        $row2028 = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2028)->firstOrFail();
        $this->assertSame('linear', $row2028->method);
        $this->assertSame(2027, (int) $row2028->carry_over_from_year);
        // Letztes Nutzungsjahr: EUE-050 schreibt vom Vorjahresrest 84000 ct
        // bis auf den Erinnerungswert von 1 ct ab — 84000 - 1 = 83999 ct.
        // Nicht 167999 ct: das wäre der 2026er Rest von 168000 ct.
        $this->assertSame(83999, (int) $row2028->depreciation_cents);
        $this->assertSame(1, (int) $row2028->book_value_cents);
    }

    /** #464 redo HIGH1: switched July plan carries into its stub year (no nominal-year balloon/cutoff). */
    public function test_carry_over_after_a_switched_july_purchase_reaches_the_stub_year(): void
    {
        $token = $this->tokenFor();
        // July purchase, life 3, switched degressive -> 4 calendar years
        // (2026 half degressive, 2027/2028 linear, 2029 stub).
        $asset = EaAsset::create([
            'brand' => 'rp',
            'name' => 'Umgestellt Juli',
            'invoice_no' => 'R-Umgestellt-Juli',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-07-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'degressive_rate' => 3000,
            'switched_to_linear_at' => now(),
        ]);
        EaAssetYear::create([
            'brand' => 'rp',
            'ea_asset_id' => $asset->id,
            'year' => 2026,
            'scope' => 'business',
            'method' => 'degressive',
            'depreciation_cents' => 36000,
            'book_value_cents' => 204000,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 36000,
            'status' => 'booked',
        ]);
        EaAssetYear::create([
            'brand' => 'rp',
            'ea_asset_id' => $asset->id,
            'year' => 2027,
            'scope' => 'business',
            'method' => 'linear',
            'depreciation_cents' => 68000,
            'book_value_cents' => 136000,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 68000,
            'status' => 'planned',
        ]);

        // 2028: calendar remainder from 2027 book 136000 over 2 years = 68000
        // (nominal math would balloon to 135999 in the last nominal year).
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2028])
            ->assertCreated()->assertJsonPath('created', 1);
        $row2028 = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2028)->firstOrFail();
        $this->assertSame(68000, (int) $row2028->depreciation_cents);
        $this->assertSame(68000, (int) $row2028->book_value_cents);

        // 2029 is the stub year: nominal remainingYears would be 0 and skip it.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2029])
            ->assertCreated()->assertJsonPath('created', 1);
        $row2029 = EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2029)->firstOrFail();
        $this->assertSame(67999, (int) $row2029->depreciation_cents);
        $this->assertSame(1, (int) $row2029->book_value_cents);
    }

    public function test_carry_over_after_a_switch_stops_at_a_gap_in_the_previous_year(): void
    {
        $token = $this->tokenFor();
        $asset = $this->switchedAssetWithYear(2026, 168000);

        // 2027 fehlt: die Reihe hat keine Fortsetzung, auch wenn ein älterer
        // Restbuchwert in 2026 gespeichert ist.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2028])
            ->assertOk()
            ->assertJsonPath('created', 0);

        $this->assertSame(1, EaAssetYear::where('ea_asset_id', $asset->id)->count());
        $this->assertSame(0, EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2028)->count());
    }

    public function test_carry_over_after_a_switch_stops_at_the_end_of_the_useful_life(): void
    {
        $token = $this->tokenFor();
        $asset = $this->switchedAssetWithYear(2028, 1);

        // Anschaffung 2026, Nutzungsdauer 3 Jahre → für 2029 bleiben 0 Jahre.
        // Die Vorgängerzeile 2028 existiert; die Restnutzungsdauer ist der
        // Prüfstein und darf weder eine Zeile noch eine Exception erzeugen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2029])
            ->assertOk()
            ->assertJsonPath('created', 0);

        $this->assertSame(1, EaAssetYear::where('ea_asset_id', $asset->id)->count());
        $this->assertSame(0, EaAssetYear::where('ea_asset_id', $asset->id)->where('year', 2029)->count());
    }

    public function test_carry_over_accepts_a_booking_year_without_a_pinned_basis(): void
    {
        $token = $this->tokenFor();
        $asset = $this->asset('Fortgeführt', 100, usefulLife: 5);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2027]);
        $response->assertCreated();
        $response->assertJsonPath('created', 1);

        // 240000 ct / 5 Jahre = 48000 ct je Jahr; 2027 hat keinen Regelplan
        // mehr in `PINNED`, ist aber buchbar (EaYear::accepts()).
        $row = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->where('year', 2027)->firstOrFail();
        $this->assertSame(2026, (int) $row->carry_over_from_year);
        $this->assertSame('planned', $row->status);
        $this->assertSame(48000, (int) $row->depreciation_cents);
        $this->assertSame(48000, (int) $row->book_value_cents);
    }

    public function test_a_year_before_the_first_rule_year_is_rejected(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets/carry-over', ['year' => 2023])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');
    }

    private function switchedAssetWithYear(int $year, int $bookValueCents): EaAsset
    {
        $asset = EaAsset::create([
            'brand' => 'rp',
            'name' => 'Umgestellt '.$year,
            'invoice_no' => 'R-Umgestellt-'.$year,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
            'degressive_rate' => 3000,
            'switched_to_linear_at' => now(),
        ]);

        EaAssetYear::create([
            'brand' => 'rp',
            'ea_asset_id' => $asset->id,
            'year' => $year,
            'scope' => 'business',
            'method' => 'degressive',
            'depreciation_cents' => 72000,
            'book_value_cents' => $bookValueCents,
            'private_use_percent' => 0,
            'private_use_cents' => 0,
            'business_use_cents' => 72000,
            'status' => 'booked',
        ]);

        return $asset;
    }

    private function asset(string $name, int $share, string $brand = 'rp', int $usefulLife = 3): EaAsset
    {
        $asset = EaAsset::create([
            'brand' => $brand,
            'name' => $name,
            'invoice_no' => 'R-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => $usefulLife,
            'business_share' => $share,
            'scope' => $share <= 50 ? 'nutzungseinlage' : 'business',
            'method' => 'linear',
        ]);

        $annual = intdiv(240000, $usefulLife);

        foreach ([2024, 2025, 2026] as $year) {
            EaAssetYear::create([
                'brand' => $brand,
                'ea_asset_id' => $asset->id,
                'year' => $year,
                'scope' => $asset->scope,
                'method' => 'linear',
                'depreciation_cents' => $annual,
                'book_value_cents' => 240000 - ($year - 2024) * $annual,
                'private_use_percent' => 100 - $share,
                'private_use_cents' => 0,
                'business_use_cents' => $annual,
                'status' => 'planned',
            ]);
        }

        return $asset;
    }
}
