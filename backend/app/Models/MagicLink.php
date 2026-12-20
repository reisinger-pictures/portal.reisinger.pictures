<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;

/**
 * One-time magic-link entry token (issue #487, V111).
 *
 * The row stores only the SHA-256 of the token; the plaintext exists solely
 * in the mailed link and in the browser that clicked it. `claim_key`
 * identifies the live claim of one `(email, purpose)` pair and is cleared on
 * consumption, so a used row never blocks a later issuance.
 */
class MagicLink extends Model
{
    use HasUuids;

    /**
     * The account resolved while consuming the token.
     *
     * Not a database column: the consume step already loaded and checked the
     * account under the row lock, and the caller needs the same instance to
     * open the session without a second, racy lookup.
     */
    public ?User $resolvedUser = null;

    protected $table = 'magic_links';

    protected $fillable = [
        'token_hash',
        'claim_key',
        'purpose',
        'email',
        'brand',
        'payload',
        'expires_at',
        'consumed_at',
        'consumed_by_session_hash',
    ];

    protected $casts = [
        'payload' => 'array',
        'expires_at' => 'datetime',
        'consumed_at' => 'datetime',
    ];

    public function isConsumed(): bool
    {
        return $this->consumed_at !== null;
    }

    public function isExpired(): bool
    {
        return $this->expires_at === null || $this->expires_at->lte(now());
    }
}
