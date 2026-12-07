<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * One audit row per owner reveal of an MCP access URL (D-139).
 *
 * Deliberately stores no secret, hash or URL — only the token and owner ids,
 * the trusted-proxy-resolved IP and the timestamp. A deleted token keeps its
 * audit trail through a nullable FK.
 */
class McpTokenReveal extends Model
{
    use HasUuids;

    public $timestamps = false;

    protected $fillable = ['token_id', 'user_id', 'ip_address', 'created_at'];

    protected $casts = [
        'created_at' => 'datetime',
    ];

    public function token(): BelongsTo
    {
        return $this->belongsTo(McpAccessToken::class, 'token_id');
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class, 'user_id');
    }
}
