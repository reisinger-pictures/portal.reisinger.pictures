<?php

declare(strict_types=1);

namespace App\Models;

use Illuminate\Database\Eloquent\Model;

/**
 * Per-(brand, year) allocator state for human contract numbers.
 *
 * The table has a composite primary key; allocation always addresses the row
 * by both columns, so no single-key model lookups are used.
 */
class ContractNumberSequence extends Model
{
    protected $table = 'contract_number_sequences';

    public $incrementing = false;

    protected $keyType = 'string';

    protected $fillable = [
        'brand',
        'year',
        'current_value',
    ];
}
