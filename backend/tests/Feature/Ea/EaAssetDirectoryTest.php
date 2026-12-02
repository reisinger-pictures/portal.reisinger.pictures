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
        // D-130: 25 % von 240000 ct ist 20000 ct Eigenbeleg je Jahr — die
        // Nutzungseinlage läuft zwölf Jahre bis die Eigenbelege die Kosten decken.
        $this->assertSame(12, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $privateId)->where('scope', 'nutzungseinlage')->count());

        // Genau 50 % ist seit D-130 eine Nutzungseinlage; betrieblich ab 55 %.
        $business = $this->storeAsset($token, 55);
        $business->assertCreated();
        $business->assertJsonPath('asset.scope', 'business');
        $businessId = (int) $business->json('asset.id');

        foreach ($business->json('asset.years') as $year) {
            $this->assertSame('business', $year['scope']);
        }
        $this->assertSame(3, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $businessId)->where('scope', 'business')->count());
    }

    public function test_a_client_cannot_set_the_scope(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(80) + ['scope' => 'nutzungseinlage'])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('scope');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $this->payload(25) + ['scope' => 'business'])
            ->assertUnprocessable();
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
