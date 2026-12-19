<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Link between a local account and an external IdP identity (OIDC).
 *
 * The identity is `(issuer, subject)`, never an e-mail address: addresses can
 * change at the IdP and must not become a linking key (issue #478).
 */
class ExternalIdentity extends Model
{
    protected $fillable = [
        'user_id',
        'issuer',
        'subject',
        'linked_at',
    ];

    protected $casts = [
        'linked_at' => 'datetime',
    ];

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }
}
