<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/** EAR · gespeicherte Reisezeile; Geld ausschließlich ganze Cent. */
class EaTravelTrip extends Model
{
    protected $fillable = [
        'brand', 'year', 'month', 'receipt_no', 'vehicle', 'kilometres',
        'start_km', 'end_km', 'passengers', 'country', 'purpose', 'e1a_code',
        'days', 'nights', 'business_days', 'business_nights', 'day_plan', 'night_plan',
        'meals', 'with_receipts', 'business_share',
        'kilometre_cents', 'day_cents', 'night_cents', 'total_cents',
        'business_cents', 'night_business_cents', 'note',
        'actual_drive_cents', 'actual_night_cents',
        // Issue #305: optionale, ausdrücklich gesetzte Belegdatei; niemals die
        // Belegnummer der Reise und niemals die OCR-Rechnungsnummer des Belegs.
        'document_id',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'year' => 'integer',
        'month' => 'integer',
        'vehicle' => 'string',
        'kilometres' => 'integer',
        'start_km' => 'integer',
        'end_km' => 'integer',
        'passengers' => 'integer',
        'country' => 'string',
        'days' => 'integer',
        'nights' => 'integer',
        'business_days' => 'integer',
        'business_nights' => 'integer',
        'day_plan' => 'array',
        'night_plan' => 'array',
        'meals' => 'integer',
        'with_receipts' => 'boolean',
        'business_share' => 'integer',
        'kilometre_cents' => 'integer',
        'day_cents' => 'integer',
        'night_cents' => 'integer',
        'total_cents' => 'integer',
        'business_cents' => 'integer',
        'night_business_cents' => 'integer',
        'actual_drive_cents' => 'integer',
        'actual_night_cents' => 'integer',
        'document_id' => 'integer',
    ];

    /**
     * Issue #305: die verknüpfte Belegdatei. Die Relation ist brand-scoped,
     * damit ein fremder Datensatz auch bei inkonsistenten Alt-Daten keinen
     * Dateinamen in die Antwort trägt.
     */
    public function document(): BelongsTo
    {
        return $this->belongsTo(EaDocument::class, 'document_id')
            ->where('ea_documents.brand', BrandRegistry::currentId());
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
