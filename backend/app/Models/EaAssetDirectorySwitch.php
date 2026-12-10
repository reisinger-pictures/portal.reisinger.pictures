<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * EAR · struktureller Verzeichniswechsel eines Anlageguts (#384, V104).
 *
 * Der Wechsel selbst schreibt nur diesen Datensatz (plus die fachliche
 * Umstellung am Stamm). Belegnummer, PDF und Dokument entstehen erst in
 * der Abschlussvorbereitung des Wechseljahrs — aus dieser gespeicherten
 * Zeile, damit der Beleg reproduzierbar bleibt.
 */
class EaAssetDirectorySwitch extends Model
{
    protected $fillable = [
        'brand', 'name', 'ea_asset_id', 'old_scope', 'new_scope', 'business_share',
        'reason', 'switched_at', 'ea_document_id', 'receipt_no',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'ea_asset_id' => 'integer',
        'business_share' => 'integer',
        'switched_at' => 'datetime',
        'ea_document_id' => 'integer',
    ];

    public function asset(): BelongsTo
    {
        return $this->belongsTo(EaAsset::class, 'ea_asset_id');
    }

    public function document(): BelongsTo
    {
        return $this->belongsTo(EaDocument::class, 'ea_document_id');
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
