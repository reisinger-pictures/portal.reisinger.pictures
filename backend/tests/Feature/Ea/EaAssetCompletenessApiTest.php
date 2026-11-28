<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Reference\EaYear;
use App\Models\EaAsset;

/**
 * #121/D-104: unvollständige oder unplausible Anlagen werden nicht gespeichert.
 *
 * Ein explizit gesetztes `category` muss auf eine AfA-Kennzahl aus EUE-053
 * abbildbar sein; ein Kaufdatum im Zukunftsjahr ist ein Fehler (EUE-058).
 * Eine fehlende Kategorie bleibt zulässig und wird durch den Vorschlag aus
 * `EaAssetCreationService::suggestedCategory()` ergänzt.
 */
class EaAssetCompletenessApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Laptop Studio',
            'invoice_no' => 'AV-121',
            'supplier' => 'Lieferant',
            'purchase_date' => '2024-01-15',
            'cost_cents' => 30000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'method' => 'linear',
        ], $overrides);
    }

    public function test_an_explicit_category_without_an_afa_code_is_rejected(): void
    {
        $token = $this->tokenFor();

        // "Software" ist eine Ausgaben-Art, aber mit 9190 keine AfA-Kennzahl.
        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->payload(['category' => 'Software']));

        $response->assertUnprocessable()
            ->assertJsonPath('errors.category.0', 'Die Kategorie ist keiner AfA-Kennzahl zugeordnet. Bitte eine Kategorie aus dem AfA-Katalog wählen.');

        $this->assertStringContainsString('AfA-Kennzahl', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_assets', 0);
    }

    public function test_a_future_purchase_year_is_rejected(): void
    {
        $token = $this->tokenFor();
        $future = EaYear::currentOrLast() + 1;

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->payload(['purchase_date' => $future.'-03-01']));

        $response->assertUnprocessable()
            ->assertJsonPath('errors.purchase_date.0', 'Das Kaufdatum darf nicht in einem Jahr nach dem aktuellen Buchungsjahr liegen.');

        $this->assertStringContainsString('Buchungsjahr', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_assets', 0);
    }

    public function test_a_missing_category_keeps_the_suggested_afa_category(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->payload());

        $response->assertCreated();
        $asset = $response->json('asset');

        $this->assertSame('Laptop 40% privat', $asset['category']);
        $this->assertNotContains('EUE-053', array_column($asset['warnings'], 'code'));
        $this->assertDatabaseCount('ea_assets', 1);
    }

    /** #138: E1B-Kategorien sind eine zulässige alternative Klassifikation. */
    public function test_e1b_categories_are_accepted_without_an_afa_warning(): void
    {
        $token = $this->tokenFor();

        foreach ([
            'E1B 9135 - Werbungskosten Vermietung',
            'E1B 9500 - Werbungskosten Vermietung',
            'Vermietung Ausgaben', // Katalogzeile mit E1B 9530
        ] as $index => $category) {
            $response = $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/assets', $this->payload([
                    'name' => 'Vermietung '.$index,
                    'invoice_no' => 'AV-E1B-'.$index,
                    'category' => $category,
                ]))
                ->assertCreated()
                ->assertJsonPath('asset.category', $category);

            $this->assertNotContains('EUE-053', array_column($response->json('asset.warnings') ?? [], 'code'));
        }

        $this->assertDatabaseCount('ea_assets', 3);

        // E1A-Regeln bleiben unverändert: ein unbekannter Code wird abgelehnt.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->payload([
                'name' => 'Unbekannt', 'invoice_no' => 'AV-9999', 'category' => '9999',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('category');

        $this->assertDatabaseCount('ea_assets', 3);
    }

    public function test_a_past_purchase_date_and_a_valid_category_stay_accepted_unchanged(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/assets', $this->payload(['category' => 'Laptop 40% privat']));

        $response->assertCreated();

        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
        $this->assertSame('2024-01-15', $asset->purchase_date?->toDateString());
        $this->assertSame('Laptop 40% privat', $asset->category);
    }
}
