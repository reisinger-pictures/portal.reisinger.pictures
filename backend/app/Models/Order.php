<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\ActorIdentity;
use App\Support\ModelStatusGuard;
use App\Support\PersistedMoney;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;

class Order extends Model
{
    use HasFactory, HasUuids;

    public const UPDATED_AT = null;

    /**
     * The current order workflow states.
     *
     * Persisted rows may still carry a legacy value that is no longer part of
     * this list; such a row must not fail unrelated saves (see
     * {@see ModelStatusGuard::assertTransitionAllowed()}).
     *
     * @var array<int, string>
     */
    public const ALLOWED_STATUSES = [
        'pending',
        'invoice_created',
        'pending_payment',
        'paid',
        'overdue',
        'cancelled',
        'disputed',
        'refunded',
        'delivery_note',
        'archived_in_collective',
    ];

    protected $attributes = [
        'payment_failure_count' => 0,
    ];

    protected $fillable = [
        'user_id',
        'guest_id',
        'status',
        'brand',
        'total_amount',
        'refunded_amount_cents',
        'coupon_id',
        'coupon_discount_cents',
        'is_quote_request',
        'ip_address',
        'checkout_idempotency_key',
        'checkout_fingerprint',
        'payment_failure_count',
        'last_payment_failure_at',
        'last_payment_decline_code',
        'quote_status',
        'withdrawal_waived',
        'withdrawal_consent_at',
        'workflow_project_id',
    ];

    protected $casts = [
        'guest_id' => 'string',
        'total_amount' => 'integer',
        'refunded_amount_cents' => 'integer',
        'coupon_discount_cents' => 'integer',
        'payment_failure_count' => 'integer',
        'last_payment_failure_at' => 'datetime',
        'is_quote_request' => 'boolean',
        'withdrawal_waived' => 'boolean',
        'withdrawal_consent_at' => 'datetime',
        'brand' => AsBrand::class,
    ];

    public function coupon()
    {
        return $this->belongsTo(Coupon::class);
    }

    /**
     * The linked commercial board project (PB-15): a `workflow_items` row
     * with its project track set. Null when the order is not linked to a
     * board process; a soft-deleted project resolves to null here while
     * `workflow_project_id` keeps pointing at the trashed row.
     */
    public function workflowProject(): BelongsTo
    {
        return $this->belongsTo(WorkflowItem::class, 'workflow_project_id');
    }

    /**
     * The single owner predicate for customer-facing order queries.
     *
     * A null users.id is never used as a wildcard: registered actors match
     * user_id only, transient guests match guest_id only, and legacy
     * both-null rows match neither.
     */
    public function scopeOwnedBy(Builder $query, ?User $actor): Builder
    {
        return ActorIdentity::scopeOrders($query, $actor);
    }

    protected static function booted()
    {
        static::saving(function ($order) {
            ActorIdentity::assertOrderOwnerInvariant($order->user_id, $order->guest_id);
            // Strict on every save, insert or update. orders.total_amount is
            // declared NOT NULL with default 0 (V004), so a persisted row can
            // never carry NULL and there is no legacy shape to tolerate here;
            // assertNonNegativeCentsIfPresent() would only weaken this guard
            // for a state the schema cannot produce.
            PersistedMoney::assertNonNegativeCents($order->total_amount, 'orders.total_amount');
            // A refunded amount is money that came back out; it can never be
            // negative. `refunded_amount_cents` is NOT NULL with default 0
            // (V049), exactly like `total_amount`, so there is no nullable
            // legacy shape to tolerate here either.
            PersistedMoney::assertNonNegativeCents(
                $order->refunded_amount_cents ?? 0,
                'orders.refunded_amount_cents',
            );
            // Nullable legacy columns may stay null, but a present value must
            // never be negative or exceed the persisted money ceiling.
            PersistedMoney::assertFitsCents($order->coupon_discount_cents, 'orders.coupon_discount_cents');

            // Transition guard: a persisted legacy status must not break saves
            // that do not touch the status column (e.g. payment-failure
            // bookkeeping or the withdrawal consent snapshot).
            ModelStatusGuard::assertTransitionAllowed(
                $order,
                'status',
                self::ALLOWED_STATUSES,
                'Bestellstatus',
            );
        });
    }

    public function user()
    {
        return $this->belongsTo(User::class);
    }

    public function invoiceSnapshot()
    {
        return $this->hasOne(InvoiceSnapshot::class);
    }

    public function downloadLogs(): HasMany
    {
        return $this->hasMany(DownloadLog::class);
    }

    /**
     * The append-only Mollie payment attempt ledger for this order.
     */
    public function molliePaymentAttempts(): HasMany
    {
        return $this->hasMany(MolliePaymentAttempt::class);
    }
}
