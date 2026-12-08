<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * Verification metadata for one uploaded contract identity document.
 *
 * The image itself lives encrypted on the private `local` disk. The storage
 * path is deliberately hidden: no API response or serialization may expose it.
 * There is no birthdate, raw OCR text or image data in this table.
 */
class ContractIdentityDocument extends Model
{
    use HasFactory;

    protected $fillable = [
        'brand',
        'contract_id',
        'contract_signer_id',
        'storage_path',
        'mime_type',
        'size_bytes',
        'sha256',
        'status',
        'reason',
        'name_matches',
        'birthdate_valid',
        'age_ok',
        'source',
        'source_customer_id',
        'checked_at',
        'invalidated_at',
        'invalidated_by',
        'invalidated_reason',
    ];

    protected $casts = [
        'name_matches' => 'boolean',
        'birthdate_valid' => 'boolean',
        'age_ok' => 'boolean',
        'checked_at' => 'datetime',
        'invalidated_at' => 'datetime',
    ];

    /** @var list<string> */
    protected $hidden = [
        'storage_path',
    ];

    public function contract(): BelongsTo
    {
        return $this->belongsTo(Contract::class);
    }

    public function signer(): BelongsTo
    {
        return $this->belongsTo(ContractSigner::class, 'contract_signer_id');
    }

    public function invalidatedBy(): BelongsTo
    {
        return $this->belongsTo(User::class, 'invalidated_by');
    }
}
