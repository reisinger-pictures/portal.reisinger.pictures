<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use DateTimeInterface;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * EAR · Audit-Eintrag für Schreibzugriffe auf Buchhaltungsdaten.
 *
 * Der Payload enthält nur fachliche Felder (IDs, Beträge, Aktionen) — keine
 * Dateiinhalte, keine Secrets und keine Tokens.
 */
class EaAuditLog extends Model
{
    protected $fillable = ['brand', 'user_id', 'action', 'subject_type', 'subject_id', 'payload'];

    protected $casts = [
        'brand' => AsBrand::class,
        'payload' => 'array',
        'subject_id' => 'integer',
    ];

    // V090: `created_at` ist die Vergleichsgröße der Berichtigung. Ohne
    // Mikrosekunden im Schreibformat kürzt Eloquent jeden Audit-Zeitstempel
    // auf ganze Sekunden, auch wenn die Spalte `timestamp(6)` zulässt.
    protected $dateFormat = 'Y-m-d H:i:s.u';

    /** Die API liefert Audit-Zeiten weiterhin sekundengenau als ISO-8601. */
    protected function serializeDate(DateTimeInterface $date): string
    {
        return parent::serializeDate(Carbon::instance($date)->startOfSecond());
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
