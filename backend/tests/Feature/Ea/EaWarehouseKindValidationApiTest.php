<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;

/**
 * D-121 (issue #131): **jede** Wareneingangszeile braucht eine Ausgaben-Art;
 * der schnelle Flow „nur Betrag und Belegnummer" ist entfallen. Die frühere
 * Ausnahme für die reine WEB-Dokumentation einer vorhandenen A-Buchung
 * (D-109) ist abgelöst: es gibt weder eine Anteils-Erbschaft noch einen
 * `linked_entry`-Fallback. Die Kennzahl bleibt immer 9100 (EUE-099).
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

    public function test_every_warehouse_row_requires_an_expense_kind(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind')
            ->assertJsonPath('errors.expense_kind.0', 'Die Ausgaben-Art ist erforderlich.');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    public function test_a_we_receipt_requires_an_expense_kind_even_when_a_booking_exists(): void
    {
        $token = $this->tokenFor();
        $this->booking(['receipt_no' => 'WE-2026-0001']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload([
                'receipt_no' => 'WE-2026-0001',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind')
            ->assertJsonPath('errors.expense_kind.0', 'Die Ausgaben-Art ist erforderlich.');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    /** D-121: die A-Buchung verleiht der WEB-Zeile keine Ausnahme mehr. */
    public function test_a_documentation_line_without_a_kind_is_rejected_even_with_a_booking(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload())
            ->assertUnprocessable()
            ->assertJsonValidationErrors('expense_kind');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }

    /** D-121: der Anteil kommt aus der Katalogart, nie aus der A-Buchung. */
    public function test_the_catalogue_kind_determines_the_share_not_the_booking(): void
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

        // Auch für eine passende A-Buchung in einem anderen Zeitraum oder
        // Brand bleibt die Art Pflicht.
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

    public function test_undefined_kind_is_rejected(): void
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

    public function test_the_share_cannot_be_set_by_the_client(): void
    {
        $token = $this->tokenFor();
        $this->booking();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/warehouse', $this->payload([
                'expense_kind' => 'Klimaticket',
                'business_share' => 100,
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('business_share');

        $this->assertDatabaseCount('ea_warehouse_entries', 0);
    }
}
