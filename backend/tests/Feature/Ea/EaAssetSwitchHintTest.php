<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;

/** DEG-013: nicht blockierende Wechsel-Erinnerung an saves Anlagegut. */
class EaAssetSwitchHintTest extends EaBookkeepingTestCase
{
    public function test_a_degressive_asset_carries_a_server_derived_switch_hint(): void
    {
        $token = $this->tokenFor();
        $this->createAsset('Degressiv', 'degressive');
        $this->createAsset('Linear', 'linear');

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $response->assertOk();

        $degressive = collect($response->json('assets'))->firstWhere('name', 'Degressiv');
        $linear = collect($response->json('assets'))->firstWhere('name', 'Linear');

        // 240.000 ct / 3 Jahre, 30 % degressiv, Anschaffung Januar 2026:
        // empfohlenes Wechseljahr 2 = 2027. #464 deliberately updates the
        // advantage pin from 336,00 € to 823,19 €: switching at year 2 gives
        // 84.000 + 83.999 ct over the switched plan, while pure degressive
        // gives 50.400 + 35.280 ct in those years and no longer balloons
        // with the whole residual in year 3.
        $this->assertSame([
            'year' => 2027,
            'linear_cents' => 84000,
            'degressive_cents' => 50400,
            'advantage_cents' => 82319,
        ], $degressive['switch_hint']);
        $this->assertNull($linear['switch_hint']);
    }

    public function test_the_hint_never_blocks_a_booked_year_and_disappears_after_the_switch(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset('Degressiv', 'degressive');

        $before = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $this->assertNotNull(collect($before->json('assets'))->firstWhere('id', $asset->id)['switch_hint']);

        // #396: gebucht wird das erste Jahr über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $switch = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset->id.'/switch-to-linear',
            ['year' => 2027, 'reason' => 'Lineare AfA ist dauerhaft günstiger.'],
        );
        $switch->assertOk();
        $this->assertNull($switch->json('asset.switch_hint'));

        $after = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $this->assertNull(collect($after->json('assets'))->firstWhere('id', $asset->id)['switch_hint']);
    }

    private function createAsset(string $name, string $method): EaAsset
    {
        $payload = [
            'name' => $name,
            'invoice_no' => 'R-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => $method,
        ];

        if ($method === 'degressive') {
            $payload['degressive_rate'] = 3000;
        }

        $response = $this->withHeaders($this->bearer($this->tokenFor()))->postJson('/api/management/ea/assets', $payload);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail($response->json('asset.id'));
    }
}
