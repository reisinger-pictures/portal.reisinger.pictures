<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetYear;
use Illuminate\Testing\TestResponse;

/** D-85: getrennte Verzeichnisse, serverseitige Einordnung, Markengrenze. */
class EaAssetDirectoryTest extends EaBookkeepingTestCase
{
    public function test_scope_is_derived_from_the_business_share_and_inherited_by_the_plan(): void
    {
        $token = $this->tokenFor();

        $private = $this->storeAsset($token, 25);
        $private->assertCreated();
        $private->assertJsonPath('asset.scope', 'nutzungseinlage');
        $privateId = (int) $private->json('asset.id');

        foreach ($private->json('asset.years') as $year) {
            $this->assertSame('nutzungseinlage', $year['scope']);
        }
        // D-130: 25 % von 240000 ct ist 20000 ct Beleg der Nutzungseinlage je Jahr — die
        // Nutzungseinlage läuft zwölf Jahre bis die Belege der Nutzungseinlage die Kosten decken.
        $this->assertSame(12, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $privateId)->where('scope', 'nutzungseinlage')->count());

        // D-131/#289: unter 50 % nur privat, über 50 % nur betrieblich;
        // genau 50 % darf in beiden Verzeichnissen liegen.
        $business = $this->storeAsset($token, 55);
        $business->assertCreated();
        $business->assertJsonPath('asset.scope', 'business');
        $businessId = (int) $business->json('asset.id');

        foreach ($business->json('asset.years') as $year) {
            $this->assertSame('business', $year['scope']);
        }
        $this->assertSame(3, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $businessId)->where('scope', 'business')->count());
    }

    public function test_a_client_can_only_choose_the_scope_at_exactly_50_percent(): void
    {
        $token = $this->tokenFor();

        // D-131/#289: 50 % ist die einzige freie Wahl.
        foreach (['business', 'nutzungseinlage'] as $scope) {
            $this->withHeaders($this->bearer($token))->postJson(
                '/api/management/ea/assets',
                $this->payload(50) + ['scope' => $scope],
            )->assertCreated()->assertJsonPath('asset.scope', $scope);
        }

        // Jeder andere Anteil leitet den Verzeichniswert aus dem Anteil ab;
        // ein widersprüchlicher Wert ist eine deutsche 422.
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(80) + ['scope' => 'nutzungseinlage'])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(25) + ['scope' => 'business'])
            ->assertUnprocessable();

        // Ungültige Werte bleiben bereits auf Validierungsebene abgelehnt.
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(50) + ['scope' => 'unknown'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('scope');
    }

    /**
     * #443: ein explizit mitgesendeter Verzeichniswert muss zum abgeleiteten
     * Wert passen; ohne Angabe wird er aus dem Anteil abgeleitet.
     */
    public function test_create_rejects_a_scope_that_differs_from_the_derived_scope(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(30) + ['scope' => 'business'])
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(30) + ['scope' => 'nutzungseinlage'])
            ->assertCreated()
            ->assertJsonPath('asset.scope', 'nutzungseinlage');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(30))
            ->assertCreated()
            ->assertJsonPath('asset.scope', 'nutzungseinlage');
    }

    public function test_the_index_filters_by_scope_and_stays_brand_scoped(): void
    {
        $token = $this->tokenFor();
        $this->storeAsset($token, 25)->assertCreated();
        $this->storeAsset($token, 75)->assertCreated();

        EaAsset::create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdes Gut',
            'invoice_no' => 'F-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 25,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);

        $all = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $all->assertOk();
        $this->assertCount(2, $all->json('assets'));

        $private = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets?scope=nutzungseinlage');
        $private->assertOk();
        $this->assertCount(1, $private->json('assets'));
        $this->assertSame('privat', $private->json('assets.0.name'));
        $this->assertSame('nutzungseinlage', $private->json('assets.0.scope'));

        $business = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets?scope=business');
        $business->assertOk();
        $this->assertCount(1, $business->json('assets'));
        $this->assertSame('betrieblich', $business->json('assets.0.name'));

        $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets?scope=unknown')->assertUnprocessable();
    }

    public function test_a_private_asset_uses_linear_depreciation_but_cannot_use_degressive(): void
    {
        $token = $this->tokenFor();

        $linear = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(25));
        $linear->assertCreated();
        $linear->assertJsonPath('asset.scope', 'nutzungseinlage');
        $linear->assertJsonPath('asset.method', 'linear');

        $degressive = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets',
            array_merge($this->payload(25), ['method' => 'degressiv', 'degressive_rate' => 3000]),
        );
        $degressive->assertUnprocessable();

        $this->assertSame(1, EaAsset::forCurrentBrand()->count());
    }

    /**
     * @return array<string, mixed>
     */
    private function payload(int $share): array
    {
        return [
            'name' => $share < 50 ? 'privat' : 'betrieblich',
            'invoice_no' => 'R-'.$share,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'method' => 'linear',
        ];
    }

    private function storeAsset(string $token, int $share): TestResponse
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload($share));
        $response->assertCreated();

        return $response;
    }
}
