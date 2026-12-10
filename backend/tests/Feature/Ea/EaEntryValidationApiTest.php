<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\E1Statement;
use App\Models\EaEntry;
use App\Models\Setting;
use App\Services\Ea\EaKindService;
use App\Support\BrandRegistry;

/**
 * D-107/D-119: die Kategorie ist der Name der gewählten Einnahmen-/Ausgabenart
 * aus dem Katalog und **Pflicht** — kein Freitext. Die API lehnt fehlende oder
 * abweichende Kategorien, Freitexte, fehlende Beschreibungen und unbekannte
 * USt-Arten mit einem deutschen Feldfehler ab; Kategorie und Kennzahl werden
 * aus derselben Katalogzeile abgeleitet.
 */
class EaEntryValidationApiTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'year' => 2026,
            'month' => 5,
            'day' => 19,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 100,
            'amount_cents' => 1990,
            'receipt_no' => 'B-2026-VALID',
        ], $overrides);
    }

    public function test_an_undefined_kind_type_is_rejected_with_a_german_field_error(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Freitext-XYZ', 'category' => 'Freitext-XYZ',
                'receipt_no' => 'B-2026-UNKNOWN',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('kind_type');

        $this->assertStringContainsString('keine definierte Einnahmen- oder Ausgabenart', (string) $response->json('errors.kind_type.0'));
        $this->assertDatabaseCount('ea_entries', 0);
    }

    /** D-119: die Kategorie ist Pflicht und muss der Katalogname sein. */
    public function test_a_missing_category_is_rejected(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['category']);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $payload)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('category');

        $this->assertStringContainsString('Kategorie', (string) $response->json('errors.category.0'));
        $this->assertDatabaseCount('ea_entries', 0);
    }

    /** D-119: ein abweichender Wert bleibt 422, auch wenn er ein Katalogname ist. */
    public function test_a_deviating_category_is_rejected(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'category' => 'Büro',
                'receipt_no' => 'B-2026-DEVIATING',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('category');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_a_missing_description_is_rejected(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['description']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $payload)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('description');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_an_unknown_vat_kind_is_rejected_and_a_catalogue_vat_kind_is_accepted(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload(['vat_kind' => 'Unbekannt']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('vat_kind');

        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'vat_kind' => 'IG-Erwerb 20 %',
                'receipt_no' => 'B-2026-VAT',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.vat_kind', 'IG-Erwerb 20 %');
    }

    /** Die Katalogliste ist Brand-scope; eine fremde Zeile ist keine gültige Art. */
    public function test_the_catalogue_is_brand_scoped(): void
    {
        Setting::create([
            'key' => EaKindService::SETTING_KEY,
            'brand' => self::OTHER_BRAND,
            'value' => json_encode([
                'expense' => [['type' => 'Kamera S', 'e1a' => null, 'share_percent' => null]],
                'income' => [],
            ], JSON_THROW_ON_ERROR),
        ]);
        app(EaKindService::class)->save([
            'expense' => [['type' => 'Kamera R', 'e1a' => null, 'share_percent' => null]],
            'income' => [],
        ]);

        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Kamera S', 'category' => 'Kamera S',
                'receipt_no' => 'B-2026-FOREIGN-KIND',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('kind_type');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Kamera R', 'category' => 'Kamera R',
                'receipt_no' => 'B-2026-OWN-KIND',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.category', 'Kamera R');

        $this->assertDatabaseCount('ea_entries', 1);
    }

    /** Legacy-Namen werden eindeutig auf den kanonischen Katalognamen aufgelöst. */
    public function test_a_legacy_alias_is_saved_as_the_canonical_category(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                // D-119: die Kategorie ist der kanonische Katalogname; der
                // Alias bleibt als `kind_type` auflösbar.
                'kind_type' => 'Laptop 40% privat', 'category' => 'Laptop',
                'description' => 'Anschaffung Laptop',
                'business_share' => 60,
                'receipt_no' => 'B-2026-ALIAS',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.kind_type', 'Laptop')
            ->assertJsonPath('entry.category', 'Laptop')
            ->assertJsonPath('entry.e1a_code', '9130');
    }

    /** Das E1B-Präfix überlebt die Buchungsableitung und landet in e1b.9460. */
    public function test_a_rental_kind_is_booked_into_e1b_not_e1a(): void
    {
        app(EaKindService::class)->save([
            'expense' => [['type' => 'Dienstleistung', 'e1a' => '9230', 'share_percent' => null]],
            'income' => [
                ['type' => 'Mieteinnahmen', 'e1a' => 'E1B 9460 - Mieteinnahmen', 'share_percent' => null],
                ['type' => 'Honorare', 'e1a' => '9040', 'share_percent' => null],
            ],
        ]);

        $token = $this->tokenFor();

        $rental = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'direction' => 'income',
                'kind_type' => 'Mieteinnahmen', 'category' => 'Mieteinnahmen',
                'description' => 'Mieteinnahmen Mai',
                'receipt_no' => 'B-2026-E1B',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.e1a_code', 'E1B 9460');

        $ordinary = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'direction' => 'income',
                'kind_type' => 'Honorare', 'category' => 'Honorare',
                'description' => 'Honorar Mai',
                'receipt_no' => 'B-2026-E1A',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.e1a_code', '9040');

        $statement = E1Statement::byCode([
            [
                'kind' => 'income', 'business_share' => 100,
                'amount_cents' => 1990, 'business_amount_cents' => 1990,
                'e1a_code' => $rental->json('entry.e1a_code'),
            ],
            [
                'kind' => 'income', 'business_share' => 100,
                'amount_cents' => 1990, 'business_amount_cents' => 1990,
                'e1a_code' => $ordinary->json('entry.e1a_code'),
            ],
        ]);

        $this->assertSame(1990, $statement[E1Statement::GROUP_E1B]['9460']['income_cents'] ?? null);
        $this->assertSame(0, $statement[E1Statement::GROUP_E1B]['9460']['expense_cents'] ?? null);
        $this->assertArrayNotHasKey('9460', $statement[E1Statement::GROUP_E1A]);
        $this->assertArrayNotHasKey('9040', $statement[E1Statement::GROUP_E1B]);
        $this->assertSame(1990, $statement[E1Statement::GROUP_E1A]['9040']['income_cents'] ?? null);
        $this->assertSame(0, $statement[E1Statement::GROUP_E1A]['9040']['expense_cents'] ?? null);
    }

    /**
     * D-115: eine Art in beiden Listen ist nicht mehr grundsätzlich
     * mehrdeutig. Die gesendete Richtung wählt die Katalogzeile; ohne
     * Richtung bleibt sie bewusst unauflösbar (fail-closed).
     */
    public function test_a_kind_listed_in_both_directions_uses_the_explicit_direction(): void
    {
        app(EaKindService::class)->save([
            'expense' => [['type' => 'Material', 'e1a' => null, 'share_percent' => null]],
            'income' => [['type' => 'Material', 'e1a' => null, 'share_percent' => null]],
        ]);

        $token = $this->tokenFor();

        foreach (['expense', 'income'] as $direction) {
            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/entries', $this->payload([
                    'kind_type' => 'Material', 'category' => 'Material',
                    'direction' => $direction,
                    'receipt_no' => 'B-2026-DUAL-'.$direction,
                ]))
                ->assertCreated()
                ->assertJsonPath('entry.kind_type', 'Material')
                ->assertJsonPath('entry.direction', $direction);
        }

        $this->assertDatabaseCount('ea_entries', 2);
    }

    /**
     * #393-HIGH1: eine Buchung ohne gespeicherte Nummer (vor der
     * Abschlussvorbereitung) bleibt bearbeitbar, ohne eine erfundene
     * Nummer zu schreiben; ein nachträglich eingetragener Wert wird wie
     * bisher übernommen.
     *
     * @param  array<string, mixed>  $overrides
     */
    private function storedEntry(?string $receiptNo, array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 19,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'business_share' => 100,
            'amount_cents' => 1990,
            'business_amount_cents' => 1990,
            'receipt_no' => $receiptNo,
        ], $overrides));
    }

    public function test_an_entry_without_a_stored_receipt_number_stays_editable_without_one(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntry(null);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->payload(['receipt_no' => null]))
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', null);
        $this->assertNull($entry->fresh()->receipt_no);

        $payload = $this->payload();
        unset($payload['receipt_no']);
        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $payload)
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', null);
        $this->assertNull($entry->fresh()->receipt_no);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->payload(['receipt_no' => 'B-NEW-1']))
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', 'B-NEW-1');
    }

    /** #393-HIGH1: mit gespeicherter Nummer bleibt Leer/null ein 422. */
    public function test_an_entry_with_a_stored_receipt_number_cannot_be_blanked(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntry('B-STORED-1');

        foreach ([null, '', '   '] as $blank) {
            $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/entries/'.$entry->id, $this->payload(['receipt_no' => $blank]))
                ->assertUnprocessable()
                ->assertJsonValidationErrors('receipt_no');
        }

        $this->assertSame('B-STORED-1', $entry->fresh()->receipt_no);
    }

    /** #393-HIGH1: die manuelle Anlage bleibt ohne Nummer ein 422. */
    public function test_creating_an_entry_still_requires_a_receipt_number(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['receipt_no']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $payload)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('receipt_no');
        $this->assertDatabaseCount('ea_entries', 0);
    }
}
