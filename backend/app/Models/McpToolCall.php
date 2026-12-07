<?php

declare(strict_types=1);

namespace App\Models;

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

    public function token()
    {
        return $this->belongsTo(McpAccessToken::class, 'token_id');
    }

    public function user()
    {
        return $this->belongsTo(User::class, 'user_id');
    }
}
