<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\BelongsToMany;
use Illuminate\Database\Eloquent\Relations\HasMany;

/**
 * EAR · Anlagegut (EUE-049 … EUE-061, DEG-001 … DEG-015).
 *
 * Kosten in ganzen Cent, Nutzungsdauer in Jahren, Betriebsanteil als ganze
 * Prozentzahl (0–100, 5-%-Schritte) und der Verzeichniswert `scope`: über 50 %
 * `business`, unter 50 % `nutzungseinlage`, bei genau 50 % einer von beiden
 * (D-131/#289; der Client übermittelt ihn nur an der 50-%-Grenze). Altzeilen
 * ohne Scope werden aus dem Anteil abgeleitet (D-130). Die Methode ist linear oder degressiv;
 * ein Wechsel zur linearen AfA wird als Jahresplan (`ea_asset_years`)
 * festgehalten und ist nur einmal zulässig.
 *
 * D-128 (#151): `asset_kind` unterscheidet bewegliche Güter (`movable`, der
 * Default und damit der Altbestand), Gebäude (`building`, linear mit 2,5 %
 * oder 1,5 % pro Jahr) und Grund und Boden (`land`, ohne Nutzungsdauer,
 * Kennzahl und AfA-Plan).
 */
class EaAsset extends Model
{
    public const KIND_MOVABLE = 'movable';

    public const KIND_BUILDING = 'building';

    public const KIND_LAND = 'land';

    /** D-128: die beiden gesetzlichen Gebäudesätze in Basispunkten. */
    public const BUILDING_RATES_PER_10000 = [150, 250];

    protected $fillable = [
        'brand', 'name', 'invoice_no', 'supplier_invoice_no', 'supplier', 'purchase_date', 'cost_cents',
        'asset_kind', 'building_rate_per_10000',
        'useful_life_years', 'business_share', 'scope', 'ea_asset_group_id', 'method', 'degressive_rate',
        'category', 'is_nutzungseinlage', 'switched_to_linear_at',
        'switch_reason', 'status', 'disposed_on', 'disposal_proceeds_cents', 'notes',
        'is_used', 'is_immaterial', 'immaterial_exception', 'special_depreciation',
        'is_electric_vehicle',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'purchase_date' => 'date',
        'disposed_on' => 'date',
        'cost_cents' => 'integer',
        'asset_kind' => 'string',
        'building_rate_per_10000' => 'integer',
        'useful_life_years' => 'integer',
        'business_share' => 'integer',
        'scope' => 'string',
        'ea_asset_group_id' => 'integer',
        'degressive_rate' => 'integer',
        'is_nutzungseinlage' => 'boolean',
        'switched_to_linear_at' => 'datetime',
        'disposal_proceeds_cents' => 'integer',
        'is_used' => 'boolean',
        'is_immaterial' => 'boolean',
        'special_depreciation' => 'boolean',
        'is_electric_vehicle' => 'boolean',
    ];

    public function years(): HasMany
    {
        return $this->hasMany(EaAssetYear::class)->orderBy('year');
    }

    /**
     * #465: die eine PHP-Definition „gebuchtes Jahr" — Status `booked`
     * oder Buchungsverknüpfung (`ea_entry_id`). Kandidatenprüfung,
     * Snapshot und Guard des Anlagegut-Updates teilen sie sich; die
     * Gruppen-Semantik (`EaAssetGroupService`) bleibt unberührt.
     */
    public function bookedYears(): HasMany
    {
        return $this->years()->where(static function ($query): void {
            $query->where('status', 'booked')->orWhereNotNull('ea_entry_id');
        });
    }

    /**
     * Portal #57: die Abrechnungsgruppe; `null` bedeutet Einzelabrechnung.
     */
    public function group(): BelongsTo
    {
        return $this->belongsTo(EaAssetGroup::class, 'ea_asset_group_id');
    }

    /**
     * D-89: der Gruppenanteil überschreibt den des Guts für Scope und alle
     * Berechnungen; der eigene Anteil bleibt als Information erhalten. Die
     * Gruppenzuordnung wird dabei auf die aktuelle Marke eingeschränkt.
     */
    public function effectiveBusinessShare(): int
    {
        if ($this->ea_asset_group_id === null) {
            return (int) $this->business_share;
        }

        $group = EaAssetGroup::forCurrentBrand()->find($this->ea_asset_group_id);

        return $group === null ? (int) $this->business_share : (int) $group->business_share;
    }

    /**
     * D-131/#289: der gespeicherte Verzeichniswert ist bei genau 50 %
     * maßgeblich, auch wenn der Anteil allein eine Nutzungseinlage ergäbe.
     * Eine Altzeile ohne Scope wird aus dem effektiven Anteil abgeleitet
     * (≤ 50 % → `nutzungseinlage`). Gruppenmitglieder tragen den vom
     * Gruppenanteil abgeleiteten Wert (D-89).
     */
    public function resolvedScope(): string
    {
        if ($this->scope === 'business' || $this->scope === 'nutzungseinlage') {
            return $this->scope;
        }

        return $this->effectiveBusinessShare() <= 50 ? 'nutzungseinlage' : 'business';
    }

    public function isNutzungseinlage(): bool
    {
        return $this->resolvedScope() === 'nutzungseinlage';
    }

    /**
     * #384/V104: strukturelle Verzeichniswechsel dieses Guts; Nummer und
     * Beleg entstehen erst in der Abschlussvorbereitung.
     */
    public function directorySwitches(): HasMany
    {
        return $this->hasMany(EaAssetDirectorySwitch::class, 'ea_asset_id')->orderBy('id');
    }

    /**
     * Belege gehören zum stabilen Stamm, nicht zum Jahresplan (D-85).
     */
    public function assetDocuments(): BelongsToMany
    {
        return $this->belongsToMany(
            EaDocument::class,
            'ea_asset_documents',
            'ea_asset_id',
            'ea_document_id',
        )->withPivot('brand')->withTimestamps();
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
