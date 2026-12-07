<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * An owner-managed, revocable MCP credential (D-139).
 *
 * `token_hash` is a one-way hash of the secret and is never serialized: the
 * model is hidden by default, and every API payload is assembled explicitly.
 */
class McpAccessToken extends Model
{
    use HasFactory, HasUuids;

    protected $fillable = [
        'user_id', 'brand', 'name', 'token_hash', 'scopes', 'expires_at',
        'allowed_ip_ranges', 'usage_count', 'last_tool', 'last_used_ip',
    ];

    protected $hidden = ['token_hash'];

    protected $casts = [
        'scopes' => 'array',
        'allowed_ip_ranges' => 'array',
        'usage_count' => 'integer',
        'expires_at' => 'datetime',
        'last_used_at' => 'datetime',
        'revoked_at' => 'datetime',
    ];

    public function owner(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }

    /**
     * @param  Builder<self>  $query
     */
    public function scopeActive(Builder $query): void
    {
        $query->whereNull('revoked_at')
            ->where(static function (Builder $query): void {
                $query->whereNull('expires_at')->orWhere('expires_at', '>', now());
            });
    }

    public static function hashSecret(string $plain): string
    {
        return hash('sha256', $plain);
    }
}
