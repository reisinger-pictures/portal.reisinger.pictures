<?php

declare(strict_types=1);

namespace App\Models;

use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/**
 * One audit row per MCP tool call, including denied calls (D-139, §8).
 *
 * Never carries the secret, raw arguments, emails or file contents. The IP is
 * the trusted-proxy-resolved source address (D-50) and is shown only in
 * aggregates to super admins.
 */
class McpToolCall extends Model
{
    public const STATUS_OK = 'ok';

    public const STATUS_DENIED = 'denied';

    public const STATUS_ERROR = 'error';

    use HasUuids;

    public $timestamps = false;

    protected $fillable = [
        'token_id', 'user_id', 'brand', 'tool', 'permission', 'status',
        'ip_address', 'user_agent', 'created_at',
    ];

    protected $casts = [
        'created_at' => 'datetime',
    ];

    /**
     * Restrict an audit query to the active brand.
     *
     * A null brand is deliberately NOT treated as "all brands": legacy rows
     * cannot be attributed to the current host, and including them would expose
     * foreign-brand calls to a super admin of another brand. Such rows stay
     * out of every aggregate until they are explicitly backfilled.
     *
     * @param  Builder<self>  $query
     */
    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }

    public function token()
    {
        return $this->belongsTo(McpAccessToken::class, 'token_id');
    }

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id');
    }
}
