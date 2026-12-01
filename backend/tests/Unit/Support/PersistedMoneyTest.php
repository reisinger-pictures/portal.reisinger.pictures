<?php

namespace Tests\Unit\Support;

use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Support\PersistedMoney;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use InvalidArgumentException;
use PHPUnit\Framework\Attributes\Group;
use Tests\TestCase;

class PersistedMoneyTest extends TestCase
{
    use RefreshDatabase;

    public function test_shared_ceiling_allows_the_boundary_for_both_persisted_money_models(): void
    {
        $boundary = PersistedMoney::MAX_CENTS;
        $order = Order::create([
            'status' => 'pending',
            'total_amount' => $boundary,
        ]);
        $snapshot = InvoiceSnapshot::create([
            'order_id' => $order->id,
            'invoice_number' => 'BOUNDARY-1',
            'customer_details' => [],
            'total_net' => $boundary,
            'total_gross' => $boundary,
        ]);

        $this->assertSame($boundary, $order->fresh()->total_amount);
        $this->assertSame($boundary, $snapshot->fresh()->total_net);
        $this->assertSame($boundary, $snapshot->fresh()->total_gross);
    }

    public function test_order_overflow_is_rejected_before_insert(): void
    {
        try {
            Order::create([
                'status' => 'pending',
                'total_amount' => PersistedMoney::MAX_CENTS + 1,
            ]);
            $this->fail('Expected the persisted order ceiling guard to reject the write.');
        } catch (InvalidArgumentException) {
            $this->assertDatabaseCount('orders', 0);
        }
    }

    #[Group('smoke')]
    public function test_negative_and_null_order_totals_are_rejected_before_insert(): void
    {
        foreach ([-1, null] as $value) {
            try {
                Order::create([
                    'status' => 'pending',
                    'total_amount' => $value,
                ]);
                $this->fail('Expected the non-negative order total guard to reject the insert.');
            } catch (InvalidArgumentException) {
                // expected
            }
        }

        $this->assertDatabaseCount('orders', 0);
    }

    /**
     * FINAL-7 was investigated and does not apply: orders.total_amount is
     * declared NOT NULL with default 0 (V004), so a persisted order can never
     * carry NULL and the saving guard has no legacy shape to tolerate. This
     * test pins that schema contract so a future "make it nullable" change
     * cannot silently weaken the money guard without noticing.
     */
    public function test_order_total_is_not_nullable_in_the_schema(): void
    {
        $this->assertTrue(Schema::hasColumn('orders', 'total_amount'));

        $column = collect(DB::getSchemaBuilder()->getColumns('orders'))
            ->firstWhere('name', 'total_amount');

        $this->assertNotNull($column, 'orders.total_amount column metadata is missing.');
        $this->assertFalse(
            (bool) $column['nullable'],
            'orders.total_amount must stay NOT NULL; the Order::saving guard relies on it.',
        );
    }

    public function test_negative_coupon_discount_and_refunded_amount_are_rejected_before_insert(): void
    {
        try {
            Order::create([
                'status' => 'pending',
                'total_amount' => 100,
                'coupon_discount_cents' => -1,
            ]);
            $this->fail('Expected the coupon discount guard to reject a negative value.');
        } catch (InvalidArgumentException) {
            // expected
        }

        try {
            Order::create([
                'status' => 'pending',
                'total_amount' => 100,
                'refunded_amount_cents' => -1,
            ]);
            $this->fail('Expected the refunded amount guard to reject a negative value.');
        } catch (InvalidArgumentException) {
            // expected
        }

        $this->assertDatabaseCount('orders', 0);
    }

    public function test_over_ceiling_coupon_discount_is_rejected_before_insert(): void
    {
        try {
            Order::create([
                'status' => 'pending',
                'total_amount' => 100,
                'coupon_discount_cents' => PersistedMoney::MAX_CENTS + 1,
            ]);
            $this->fail('Expected the coupon discount ceiling guard to reject the write.');
        } catch (InvalidArgumentException) {
            $this->assertDatabaseCount('orders', 0);
        }
    }

    public function test_invoice_snapshot_overflow_is_rejected_before_insert(): void
    {
        $order = Order::create([
            'status' => 'pending',
            'total_amount' => 1,
        ]);

        try {
            InvoiceSnapshot::create([
                'order_id' => $order->id,
                'invoice_number' => 'OVERFLOW-1',
                'customer_details' => [],
                'total_net' => PersistedMoney::MAX_CENTS + 1,
                'total_gross' => 1,
            ]);
            $this->fail('Expected the persisted snapshot ceiling guard to reject the write.');
        } catch (InvalidArgumentException) {
            $this->assertDatabaseCount('invoice_snapshots', 0);
            $this->assertDatabaseHas('orders', ['id' => $order->id]);
        }
    }

    public function test_format_euro_cents_renders_german_euros_without_a_float_division(): void
    {
        $this->assertSame('38,85 €', PersistedMoney::formatEuroCents(3885));
        $this->assertSame('12.345,67 €', PersistedMoney::formatEuroCents(1234567));
        $this->assertSame('0,00 €', PersistedMoney::formatEuroCents(0));
        $this->assertSame('0,01 €', PersistedMoney::formatEuroCents(1));
        $this->assertSame('-12,34 €', PersistedMoney::formatEuroCents(-1234));
        $this->assertSame('21.474.836,47 €', PersistedMoney::formatEuroCents(PersistedMoney::MAX_CENTS));
    }

    public function test_negative_invoice_snapshot_totals_are_rejected_before_insert(): void
    {
        $order = Order::create([
            'status' => 'pending',
            'total_amount' => 1,
        ]);

        try {
            InvoiceSnapshot::create([
                'order_id' => $order->id,
                'invoice_number' => 'NEGATIVE-1',
                'customer_details' => [],
                'total_net' => -1,
                'total_gross' => 1,
            ]);
            $this->fail('Expected the persisted snapshot guard to reject a negative total.');
        } catch (InvalidArgumentException) {
            $this->assertDatabaseCount('invoice_snapshots', 0);
        }
    }
}
