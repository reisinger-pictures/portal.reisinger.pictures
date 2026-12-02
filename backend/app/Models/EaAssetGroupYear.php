<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * EAR · privater Beleg der Nutzungseinlage einer Anlagegruppe je Jahr (Portal #57).
 *
 * Die Gruppe ist eine eigene Abrechnungseinheit: statt eines Belegs der Nutzungseinlage je
 * Mitglied entsteht genau eine Dokumentation pro Gruppe und Jahr. Der Betrag
 * bleibt in ganzen Cent; es gibt keine Journalbuchung und keine Gewinnminderung.
 */
class EaAssetGroupYear extends Model
{
    protected $fillable = [
        'brand', 'ea_asset_group_id', 'year', 'depreciation_cents',
        'book_value_cents', 'nutzungseinlage_beleg_no', 'theoretical_depreciation_cents',
        'usage_percent', 'nutzungseinlage_beleg_cents', 'nutzungseinlage_beleg_created_at', 'status',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'year' => 'integer',
        'depreciation_cents' => 'integer',
        'book_value_cents' => 'integer',
        'theoretical_depreciation_cents' => 'integer',
        'usage_percent' => 'integer',
        'nutzungseinlage_beleg_cents' => 'integer',
        'nutzungseinlage_beleg_created_at' => 'datetime',
    ];

    public function group(): BelongsTo
    {
        return $this->belongsTo(EaAssetGroup::class, 'ea_asset_group_id');
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
