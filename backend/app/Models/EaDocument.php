<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use DateTimeInterface;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Database\Eloquent\Relations\HasOne;

/**
 * EAR · Belegmetadaten. Die Datei liegt ausschließlich im privaten Storage;
 * der Pfad des Ursprungsbelegs wird nie ausgeliefert. Der Pfad der signierten
 * Fassung ist ein Metadatum des API-Vertrags, keine öffentliche URL.
 *
 * `signed_*` beschreibt die extern signierte Fassung. Deren Inhaltsbindung ist
 * eine Content-Identity-Prüfung (gleiche Ursprungsbytes), keine QES.
 *
 * Portal #59/D-90: `total_cents` ist der optionale Belegbetrag in ganzen Cent;
 * die Positionen sind angereicherte Zeilen der bestehenden Pivot
 * `ea_asset_documents` (keine neue Haupttabelle).
 */
class EaDocument extends Model
{
    protected $fillable = [
        'brand', 'year', 'month', 'receipt_no', 'original_name', 'storage_path',
        'mime_type', 'size_bytes', 'total_cents', 'sha256', 'status',
        'signed_storage_path', 'signed_sha256', 'signed_mime_type',
        'signed_size_bytes', 'signed_at',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'year' => 'integer',
        'month' => 'integer',
        'size_bytes' => 'integer',
        'total_cents' => 'integer',
        'signed_size_bytes' => 'integer',
        'signed_at' => 'datetime',
    ];

    // V090: `signed_at` ist die Grenze der Berichtigung; das Schreibformat
    // bewahrt die Mikrosekunden der signierten Fassung. Die JSON-Ausgabe bleibt
    // sekundengenau, damit bestehende API-Verbraucher den Wert nicht neu lesen.
    protected $dateFormat = 'Y-m-d H:i:s.u';

    protected function serializeDate(DateTimeInterface $date): string
    {
        return parent::serializeDate(Carbon::instance($date)->startOfSecond());
    }

    /**
     * Die Pivot-Zeilen selbst: eine Position ist genau eine dieser Zeilen.
     */
    public function assetDocuments(): HasMany
    {
        return $this->hasMany(EaAssetDocument::class, 'ea_document_id');
    }

    /** Alias für die positionsrelevante Sicht auf die Pivot. */
    public function positions(): HasMany
    {
        return $this->assetDocuments();
    }

    /**
     * Portal #183: genau eine gespeicherte OCR-Analyse je Beleg; die erneute
     * Prüfung schreibt dieselbe Zeile fort.
     */
    public function ocrAnalysis(): HasOne
    {
        return $this->hasOne(EaDocumentOcrAnalysis::class, 'ea_document_id');
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
