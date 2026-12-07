<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Contracts\Encryption\DecryptException;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * An owner-managed, revocable MCP credential (D-139).
 *
 * `token_hash` is the ONLY authentication lookup and is never serialized. The
 * reversible `secret_encrypted` exists solely so the owner can re-copy the URL;
 * on reveal the decrypted value is re-hashed and checked against `token_hash`
 * before it is returned (fail closed on legacy rows, key loss or corruption).
 */
class McpAccessToken extends Model
{
    use HasFactory, HasUuids;

    protected $fillable = [
        'user_id', 'brand', 'name', 'token_hash', 'secret_encrypted', 'scopes', 'expires_at',
        'allowed_ip_ranges', 'usage_count', 'last_tool', 'last_used_ip',
    ];

    protected $hidden = ['token_hash', 'secret_encrypted'];

    protected $casts = [
        'secret_encrypted' => 'encrypted',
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

    /**
     * The only path that returns the secret after creation. A legacy row (no
     * ciphertext), a corrupt ciphertext, an unreadable key or a ciphertext that
     * does not match the stored hash all fail closed with null. No exception
     * message is surfaced and no secret material is logged.
     */
    public function revealableSecret(): ?string
    {
        $raw = $this->getRawOriginal('secret_encrypted');
        if (! is_string($raw) || $raw === '') {
            return null;
        }

        try {
            $plain = $this->secret_encrypted;
        } catch (DecryptException) {
            return null;
        }

        if (! is_string($plain) || $plain === '' || ! hash_equals((string) $this->token_hash, self::hashSecret($plain))) {
            return null;
        }

        return $plain;
    }
}
