<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use Illuminate\Http\UploadedFile;

/**
 * EAR · Pflichtfelder einer Buchung (Portal #81).
 *
 * Jede Buchung trägt einen Buchungstag und eine Belegnummer; belegfreie
 * Buchungen sind nicht zulässig. Der CSV-Import läuft durch denselben
 * Validator und überspringt Zeilen ohne diese Werte mit einem Zeilenfehler.
 */
class EaEntryRequiredFieldsTest extends EaBookkeepingTestCase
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
            'amount_cents' => 1000,
            'receipt_no' => 'B-2026-1',
        ], $overrides);
    }

    /**
     * @return array<string, string>
     */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    public function test_an_entry_without_a_day_is_rejected(): void
    {
        $token = $this->tokenFor();
        $payload = $this->payload();
        unset($payload['day']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $payload)
            ->assertUnprocessable()
            ->assertJsonValidationErrors('day');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_an_entry_without_a_receipt_no_is_rejected(): void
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

    public function test_a_whitespace_only_receipt_no_is_rejected(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload(['receipt_no' => '   ']))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('receipt_no');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_an_entry_with_a_day_and_a_receipt_no_is_created(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload(['receipt_no' => '  B-2026-7  ']));

        $response->assertCreated()
            ->assertJsonPath('entry.day', 19)
            ->assertJsonPath('entry.receipt_no', 'B-2026-7')
            ->assertJsonPath('entry.business_amount_cents', 1000);

        $this->assertDatabaseHas('ea_entries', [
            'day' => 19,
            'receipt_no' => 'B-2026-7',
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
        ]);
    }

    /**
     * Portal #81, Entscheidungspunkt 3: eine kuratierte Buchungsart legt die
     * Richtung serverseitig fest. „Dienstleistung" ist eine Einnahmenart.
     */
    public function test_a_curated_income_kind_cannot_be_booked_as_an_expense(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
                'direction' => 'expense',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('direction');

        $this->assertDatabaseCount('ea_entries', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
                'direction' => 'income',
            ]))
            ->assertCreated()
            ->assertJsonPath('entry.kind_type', 'Dienstleistung')
            ->assertJsonPath('entry.direction', 'income');

        $this->assertDatabaseCount('ea_entries', 1);
    }

    public function test_a_curated_expense_kind_cannot_be_booked_as_an_income(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Software', 'category' => 'Software',
                'direction' => 'income',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('direction');
    }

    /**
     * D-107: Freitext-Arten aus Altdaten bleiben über CSV/Modell lesbar, sind
     * aber keine gültige Katalogkategorie für neue API-Schreibpfade.
     */
    public function test_an_unknown_free_text_kind_is_rejected_on_new_api_writes(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', $this->payload([
                'kind_type' => 'Freitext-XYZ', 'category' => 'Freitext-XYZ',
                'direction' => 'expense',
            ]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('kind_type');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_import_skips_a_row_without_a_receipt_no(): void
    {
        $token = $this->tokenFor();
        $csv = implode("\n", [
            'Datum;Art;Kategorie;Beschreibung;Betrag;Betriebsanteil;Belegnummer',
            '05.05.2026;Einnahme;Dienstleistung;Honorar;1.200,50;100;R-1',
            '06.05.2026;Ausgabe;Software;Abo;19,90;100;',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/entries/import', [
            'file' => UploadedFile::fake()->createWithContent('buchungen.csv', $csv),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertOk()
            ->assertJsonPath('created', 1)
            ->assertJsonPath('skipped', 1);

        $errors = $response->json('errors');
        $this->assertCount(1, $errors);
        $this->assertSame(3, $errors[0]['line']);
        $this->assertStringContainsString('receipt', mb_strtolower((string) $errors[0]['message']));

        $entries = EaEntry::forCurrentBrand()->get();
        $this->assertCount(1, $entries);
        $this->assertSame('R-1', $entries[0]->receipt_no);
        $this->assertSame(5, (int) $entries[0]->day);
    }
}
