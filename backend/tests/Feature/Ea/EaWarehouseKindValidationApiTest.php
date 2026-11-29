<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;

/**
 * D-109 (issue #131): die Ausgaben-Art ist Pflicht, sobald die Wareneingangs-
 * zeile einen eigenen betrieblichen Betrag trägt (WE-Beleg) oder keine
 * passende A-Buchung existiert. Nur die reine WEB-Dokumentation einer
 * vorhandenen A-Buchung darf ohne Art bleiben und erbt deren Betriebsanteil;
 * die Kennzahl bleibt immer 9100 (EUE-099).
 */
class EaWarehouseKindValidationApiTest extends EaBookkeepingTestCase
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
            'day' => 6,
            'description' => 'Druckerpapier',
            'supplier' => 'Bürobedarf GmbH',
            'amount_cents' => 1250,
            'receipt_no' => 'R-2026-0077',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function booking(array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Wareneinkäufe', 'category' => 'Wareneinkäufe',
            'business_share' => 60,
            'amount_cents' => 1250,
            'business_amount_cents' => 750,
            'description' => 'A-Buchung Druckerpapier',
            'receipt_no' => 'R-2026-0077',
        ], $overrides));
    }

    public function test_we_receipt_requires_a_kind_even_when_an_a_booking_exists(): void
    {
        $token = $this->tokenFor();
        $this->booking(['receipt_no' => 'WE-2026-0001']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload([
                'receipt_no' => 'WE-2026-0001',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind')
            ->assertJsonPath('errors.expense_kind.0', 'Bei Belegnummern mit WE ist die Ausgaben-Art erforderlich.');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    public function test_non_we_receipt_without_a_booking_requires_a_kind(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload(['receipt_no' => 'R-404']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind')
            ->assertJsonPath('errors.expense_kind.0', 'Ohne passende A-Buchung ist die Ausgaben-Art erforderlich.');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    public function test_documentation_line_without_a_kind_inherits_the_a_booking_share(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $created = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertCreated()
            ->json('entry');

        $this->assertNull($created['expense_kind']);
        // Keine stille 100-%-Annahme mehr: die A-Buchung trägt 60 %.
        $this->assertSame(60, $created['business_share']);
        $this->assertDatabaseHas('ea_warehouse_entries', [
            'id' => $created['id'],
            'expense_kind' => null,
            'business_share' => 60,
        ]);
    }

    public function test_explicit_kind_determines_the_share_not_the_linked_booking(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload([
                'expense_kind' => 'Klimaticket',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.expense_kind', 'Klimaticket')
            ->assertJsonPath('entry.business_share', 50);
    }

    public function test_other_periods_directions_and_brands_are_no_matching_booking(): void
    {
        $token = $this->tokenFor();

        $this->booking(['month' => 6]);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind');

        $this->booking(['year' => 2025]);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind');

        $this->booking(['direction' => 'income']);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind');

        $this->booking(['brand' => self::OTHER_BRAND]);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    public function test_undefined_kind_is_rejected_for_a_documentation_line(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload([
                'expense_kind' => 'Erfindungen',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind')
            ->assertJsonPath('errors.expense_kind.0', 'Die Ausgaben-Art ist nicht definiert.');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    public function test_inherited_share_cannot_be_set_by_the_client(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload(['business_share' => 100]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('business_share');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }
}
