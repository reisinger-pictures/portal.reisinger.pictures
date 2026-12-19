<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\AsBrand;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * One electronic withdrawal declaration per signer and contract (§ 13a FAGG).
 *
 * The withdrawal is effective on receipt. `status` only tracks the internal
 * processing, never the legal effect: no status change gates or undoes it.
 */
class ContractWithdrawalRequest extends Model
{
    use HasUuids;

    public const STATUS_RECEIVED = 'received';

    public const STATUS_IN_REVIEW = 'in_review';

    public const STATUS_SETTLED = 'settled';

    public const CHANNEL_ELECTRONIC = 'electronic';

    protected $fillable = [
        'brand', 'contract_id', 'contract_signer_id', 'channel',
        'consumer_name', 'consumer_email', 'contract_reference', 'statement_text',
        'status', 'received_at', 'ip_address', 'user_agent',
        'refund_amount_cents', 'refunded_at', 'settled_at', 'internal_note',
        'confirmation_sent_at', 'confirmation_queued_at', 'confirmation_attempts',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'received_at' => 'datetime',
        'refunded_at' => 'datetime',
        'settled_at' => 'datetime',
        'confirmation_sent_at' => 'datetime',
        'confirmation_queued_at' => 'datetime',
        'refund_amount_cents' => 'integer',
        'confirmation_attempts' => 'integer',
    ];

    public function contract(): BelongsTo
    {
        return $this->belongsTo(Contract::class);
    }

    public function signer(): BelongsTo
    {
        return $this->belongsTo(ContractSigner::class, 'contract_signer_id');
    }
}
