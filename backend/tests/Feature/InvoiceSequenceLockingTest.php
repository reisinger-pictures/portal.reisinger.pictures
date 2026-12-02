<?php

namespace Tests\Feature;

use App\Models\InvoiceSequence;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class InvoiceSequenceLockingTest extends TestCase
{
    use RefreshDatabase;

    public function test_sequence_generates_correct_format_and_increments()
    {
        // Flow W: Generierung und Formatprüfung
        $num1 = InvoiceSequence::getNextInvoiceNumber('P-');
        $num2 = InvoiceSequence::getNextInvoiceNumber('P-');
        $numL = InvoiceSequence::getNextInvoiceNumber('L-');
        $num3 = InvoiceSequence::getNextInvoiceNumber('P-');

        $year = (int) date('Y');

        $this->assertEquals(sprintf('P-%04d-0001', $year), $num1);
        $this->assertEquals(sprintf('P-%04d-0002', $year), $num2);

        // Issue #266: der Lieferschein-Kreis zählt unabhängig vom Rechnungskreis.
        $this->assertEquals(sprintf('L-%04d-0001', $year), $numL);
        $this->assertEquals(sprintf('P-%04d-0003', $year), $num3);
    }
}
