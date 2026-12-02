<?php

namespace Tests\Feature;

use App\Models\InvoiceSequence;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Tests\TestCase;

/**
 * P0-B10 (MEDIUM) — the first insert of the yearly invoice sequence must be
 * race-safe (no duplicate-key 500 when two requests create the row together).
 *
 * These sequential tests do not reproduce the full concurrent race. They cover
 * the create path and the tolerated duplicate-key path (`insertOrIgnore` on an
 * already-existing row), which is the outcome the losing transaction sees.
 */
class InvoiceSequenceRaceTest extends TestCase
{
    use RefreshDatabase;

    public function test_first_call_creates_the_sequence_row_and_returns_first_number(): void
    {
        $year = (int) date('Y');
        $this->assertDatabaseMissing('invoice_number_sequences', ['prefix' => 'P-', 'year' => $year]);

        $number = InvoiceSequence::getNextInvoiceNumber('P-');

        $this->assertSame(sprintf('P-%04d-0001', $year), $number);
        $this->assertDatabaseHas('invoice_number_sequences', [
            'prefix' => 'P-',
            'year' => $year,
            'current_value' => 1,
        ]);
        $this->assertDatabaseHas('invoice_sequences', ['year' => $year, 'current_value' => 1]);
    }

    public function test_existing_sequence_row_is_tolerated_and_incremented(): void
    {
        $year = (int) date('Y');
        DB::table('invoice_number_sequences')->insert(['prefix' => 'L-', 'year' => $year, 'current_value' => 5]);

        // insertOrIgnore() must not raise a duplicate-key error on the existing PK.
        $number = InvoiceSequence::getNextInvoiceNumber('L-');

        $this->assertSame(sprintf('L-%04d-0006', $year), $number);
        $this->assertSame(6, (int) DB::table('invoice_number_sequences')
            ->where('prefix', 'L-')
            ->where('year', $year)
            ->value('current_value'));
        $this->assertSame(1, DB::table('invoice_number_sequences')->where('year', $year)->count());
    }
}
