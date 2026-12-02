<?php

namespace Tests\Feature;

use App\Models\InvoiceSequence;
use App\Models\InvoiceSnapshot;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * Issue #266: Rechnung (`P-`) und Lieferschein (`L-`) sind getrennte
 * Nummernkreise. Ein Lieferschein darf keine steuerliche Rechnungsnummer
 * verbrauchen.
 */
class InvoiceSequencePrefixIsolationTest extends TestCase
{
    use RefreshDatabase;

    protected function tearDown(): void
    {
        Carbon::setTestNow();

        parent::tearDown();
    }

    public function test_a_delivery_note_number_does_not_consume_a_fiscal_invoice_number(): void
    {
        $year = (int) date('Y');

        $firstInvoice = InvoiceSequence::getNextInvoiceNumber('P-');
        $deliveryNote = InvoiceSequence::getNextInvoiceNumber('L-');
        $secondInvoice = InvoiceSequence::getNextInvoiceNumber('P-');

        $this->assertSame(sprintf('P-%04d-0001', $year), $firstInvoice);
        $this->assertSame(sprintf('L-%04d-0001', $year), $deliveryNote);
        $this->assertSame(sprintf('P-%04d-0002', $year), $secondInvoice);
    }

    public function test_the_sequences_are_separate_per_year(): void
    {
        Carbon::setTestNow('2026-12-31 12:00:00');

        $this->assertSame('P-2026-0001', InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame('L-2026-0001', InvoiceSequence::getNextInvoiceNumber('L-'));

        Carbon::setTestNow('2027-01-01 00:05:00');

        $this->assertSame('P-2027-0001', InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame('L-2027-0001', InvoiceSequence::getNextInvoiceNumber('L-'));

        Carbon::setTestNow('2026-12-31 23:00:00');

        $this->assertSame('P-2026-0002', InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame('L-2026-0002', InvoiceSequence::getNextInvoiceNumber('L-'));
    }

    public function test_an_existing_number_seeds_its_own_circle_without_rewriting_it(): void
    {
        $year = (int) date('Y');

        InvoiceSnapshot::factory()->create(['invoice_number' => sprintf('P-%04d-0007', $year)]);
        InvoiceSnapshot::factory()->create(['invoice_number' => sprintf('L-%04d-0002', $year)]);

        $this->assertSame(sprintf('P-%04d-0008', $year), InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame(sprintf('L-%04d-0003', $year), InvoiceSequence::getNextInvoiceNumber('L-'));

        $this->assertDatabaseHas('invoice_snapshots', ['invoice_number' => sprintf('P-%04d-0007', $year)]);
        $this->assertDatabaseHas('invoice_snapshots', ['invoice_number' => sprintf('L-%04d-0002', $year)]);
    }

    public function test_the_legacy_year_counter_is_raised_for_a_code_rollback(): void
    {
        $year = (int) date('Y');

        $this->assertSame(sprintf('P-%04d-0001', $year), InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame(sprintf('L-%04d-0001', $year), InvoiceSequence::getNextInvoiceNumber('L-'));

        // Die alte Fassung würde ab diesem Wert weiterzählen und keine der
        // bereits vergebenen Nummern doppelt ausgeben.
        $this->assertSame(1, (int) DB::table('invoice_sequences')->where('year', $year)->value('current_value'));
    }

    public function test_a_higher_legacy_counter_is_never_lowered(): void
    {
        $year = (int) date('Y');
        DB::table('invoice_sequences')->insert(['year' => $year, 'current_value' => 10]);

        $this->assertSame(sprintf('P-%04d-0001', $year), InvoiceSequence::getNextInvoiceNumber('P-'));
        $this->assertSame(sprintf('L-%04d-0001', $year), InvoiceSequence::getNextInvoiceNumber('L-'));

        $this->assertSame(10, (int) DB::table('invoice_sequences')->where('year', $year)->value('current_value'));
    }
}
