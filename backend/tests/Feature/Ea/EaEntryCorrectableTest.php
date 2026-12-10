<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * EAR · `external_id` und `correctable` im Buchungs-Listing (Portal #88).
 *
 * Der Server leitet `correctable` aus der Buchungszeile ab: nur eine
 * übernommene Rechnung — `direction === 'income'` und `external_id` mit
 * Präfix `invoice:` (Altbestand) oder `invoice-preparation:` (#384) — ist
 * korrigierbar. Eine manuelle Einnahme mit gleichem Belegtext oder eine
 * Ausgabe ist es nicht.
 */
class EaEntryCorrectableTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     */
    private function entry(array $overrides = []): EaEntry
    {
        return EaEntry::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'direction' => 'income',
            'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
            'receipt_no' => 'R-1',
            'external_id' => null,
        ], $overrides));
    }

    private function listing(string $token): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/entries?year=2026')
            ->assertOk();
    }

    public function test_listing_exposes_external_id_and_derives_correctable_only_for_taken_over_invoices(): void
    {
        $token = $this->tokenFor();

        $takenOver = $this->entry(['receipt_no' => 'P-2026-0001', 'external_id' => 'invoice:P-2026-0001']);
        $manualIncome = $this->entry(['receipt_no' => 'R-2']);
        $expense = $this->entry([
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'e1a_code' => '9190',
            'receipt_no' => 'B-1',
        ]);
        // The prefix alone is not enough: an expense stays non-correctable.
        $expenseWithInvoiceId = $this->entry([
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'e1a_code' => '9190',
            'receipt_no' => 'B-2', 'external_id' => 'invoice:B-2',
        ]);

        /** @var array<string, array<string, mixed>> $entries */
        $entries = collect($this->listing($token)->json('entries'))->keyBy('receipt_no')->all();

        $this->assertSame('invoice:P-2026-0001', $entries[$takenOver->receipt_no]['external_id']);
        $this->assertTrue($entries[$takenOver->receipt_no]['correctable']);

        // Manual income: no source identity, no correction.
        $this->assertNull($entries[$manualIncome->receipt_no]['external_id']);
        $this->assertFalse($entries[$manualIncome->receipt_no]['correctable']);

        $this->assertFalse($entries[$expense->receipt_no]['correctable']);
        $this->assertSame('invoice:B-2', $entries[$expenseWithInvoiceId->receipt_no]['external_id']);
        $this->assertFalse($entries[$expenseWithInvoiceId->receipt_no]['correctable']);
    }

    /**
     * #384: eine bezahlte Rechnungsvorbereitung bucht mit stabiler
     * `invoice-preparation:<id>` statt `invoice:<nummer>` — sie ist eine
     * übernommene Rechnung und muss korrigierbar bleiben, sonst rendert
     * der Korrektur-Button für jede #384-Buchung nie.
     */
    public function test_a_paid_preparation_booking_is_correctable_since_384(): void
    {
        $token = $this->tokenFor();

        $preparationBooking = $this->entry([
            'receipt_no' => 'R-2026-001',
            'external_id' => 'invoice-preparation:42',
        ]);
        // The prefix alone is not enough: an expense stays non-correctable.
        $expenseWithPreparationId = $this->entry([
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software', 'e1a_code' => '9190',
            'receipt_no' => 'B-3', 'external_id' => 'invoice-preparation:43',
        ]);

        /** @var array<string, array<string, mixed>> $entries */
        $entries = collect($this->listing($token)->json('entries'))->keyBy('receipt_no')->all();

        $this->assertSame('invoice-preparation:42', $entries[$preparationBooking->receipt_no]['external_id']);
        $this->assertTrue($entries[$preparationBooking->receipt_no]['correctable']);
        $this->assertFalse($entries[$expenseWithPreparationId->receipt_no]['correctable']);
    }

    /** #393-LOW: ohne Belegnummer ist die Ursprungsbuchung nicht korrigierbar. */
    public function test_a_taken_over_invoice_without_a_receipt_number_is_not_correctable(): void
    {
        $token = $this->tokenFor();

        $numberless = $this->entry(['receipt_no' => null, 'external_id' => 'invoice-preparation:7']);
        $blank = $this->entry(['receipt_no' => '   ', 'external_id' => 'invoice:R-BLANK']);

        /** @var list<array<string, mixed>> $entries */
        $entries = $this->listing($token)->json('entries');
        $byId = collect($entries)->keyBy('id');

        $this->assertFalse($byId[$numberless->id]['correctable']);
        $this->assertFalse($byId[$blank->id]['correctable']);
    }

    public function test_the_listing_stays_scoped_to_the_current_brand(): void
    {
        $token = $this->tokenFor();

        $own = $this->entry(['receipt_no' => 'R-1', 'external_id' => 'invoice:R-1']);
        $this->entry([
            'brand' => self::OTHER_BRAND, 'receipt_no' => 'R-9', 'external_id' => 'invoice:R-9',
        ]);

        /** @var list<array<string, mixed>> $entries */
        $entries = $this->listing($token)->json('entries');

        $this->assertCount(1, $entries);
        $this->assertSame($own->id, $entries[0]['id']);
        $this->assertSame('invoice:R-1', $entries[0]['external_id']);
        $this->assertTrue($entries[0]['correctable']);
    }
}
