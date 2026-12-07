<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\AsBrand;
use App\Models\Concerns\SoftDeletable;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * A pre-filled business action awaiting human execution.
 *
 * The payload is the action's input (an order, a gallery, an org, a contract),
 * not an email. This model never sends anything: a human opens the
 * confirmation URL and performs the action in the real domain UI.
 */
class ActionDraft extends Model
{
    use HasUuids, SoftDeletable;

    public const ACTION_QUOTE = 'quote';

    public const ACTION_INVITE = 'invite';

    public const ACTION_GALLERY_MAIL = 'gallery_mail';

    public const ACTION_COLLECTIVE_INVOICE = 'collective_invoice';

    public const ACTION_CONTRACT_CLOSE = 'contract_close';

    /** @var list<string> */
    public const ACTIONS = [
        self::ACTION_QUOTE,
        self::ACTION_INVITE,
        self::ACTION_GALLERY_MAIL,
        self::ACTION_COLLECTIVE_INVOICE,
        self::ACTION_CONTRACT_CLOSE,
    ];

    public const STATUS_DRAFT = 'draft';

    public const STATUS_SENT = 'sent';

    public const STATUS_PUBLISHED = 'published';

    public const STATUS_CANCELLED = 'cancelled';

    /** @var list<string> */
    public const STATUSES = [
        self::STATUS_DRAFT,
        self::STATUS_SENT,
        self::STATUS_PUBLISHED,
        self::STATUS_CANCELLED,
    ];

    protected $fillable = [
        'brand',
        'action',
        'payload',
        'status',
        'summary',
        'created_by',
        'sent_by',
        'sent_at',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'payload' => 'array',
        'sent_at' => 'datetime',
    ];

    /**
     * @param  Builder<self>  $query
     */
    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }

    public function sender(): BelongsTo
    {
        return $this->belongsTo(User::class, 'sent_by');
    }

    public function isDraft(): bool
    {
        return $this->status === self::STATUS_DRAFT;
    }
}
