<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\AsBrand;
use App\Models\Concerns\SoftDeletable;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * EAR · Vorbereitete, noch unbezahlte Rechnung (Portal #87).
 *
 * Die Vorbereitung ist nur ein Vormerkposten: sie hat keine `ea_entries`-Zeile
 * und ist damit buchhalterisch unwirksam. Erst `paid_at` markiert die Zahlung
 * und übernimmt den Betrag als Einnahme. Geld ist ausschließlich in ganzen
 * Cent gespeichert.
 */
class EaInvoicePreparation extends Model
{
    use SoftDeletable;

    protected $fillable = [
        'brand', 'invoice_number', 'year', 'month', 'day', 'amount_cents',
        'document_id', 'paid_at', 'note',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'year' => 'integer',
        'month' => 'integer',
        'day' => 'integer',
        'amount_cents' => 'integer',
        'document_id' => 'integer',
        'paid_at' => 'datetime',
    ];

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
