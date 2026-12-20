<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Server-side opaque browser session (issue #486).
 *
 * The browser only ever holds the random cookie value; this row is keyed by
 * its SHA-256 hash. `abilities` stores the transported `tp1:` transient claims
 * (transport, never authority) and every claim is revalidated per request
 * (D-39/D-44). Roles are never stored here (D-78): they stay live DB queries.
 */
class BrowserSession extends Model
{
    protected $table = 'browser_sessions';

    protected $primaryKey = 'id_hash';

    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = [
        'id_hash',
        'user_id',
        'guest_id',
        'brand',
        'auth_level',
        'abilities',
        'last_seen_at',
        'idle_expires_at',
        'absolute_expires_at',
        'revoked_at',
    ];

    protected $casts = [
        'abilities' => 'array',
        'last_seen_at' => 'datetime',
        'idle_expires_at' => 'datetime',
        'absolute_expires_at' => 'datetime',
        'revoked_at' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
