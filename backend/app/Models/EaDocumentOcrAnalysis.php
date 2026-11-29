<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

/**
 * EAR · gespeicherte OCR-Analyse eines Belegs (Portal #183).
 *
 * Genau eine Zeile je Brand und Beleg. `status` ist der Ausgang der Prüfung
 * (`ok|deviation|unclear|unsupported`), `reason_code` der typisierte Grund
 * eines nicht durchführbaren Laufs. Alle Beträge sind ganze Cent.
 *
 * `external_receipt_no` ist ausschließlich ein Hinweis aus dem Belegtext: die
 * eigene `receipt_no` bleibt die einzige Zuordnungsnummer (#180/#174).
 */
class EaDocumentOcrAnalysis extends Model
{
    public const STATUS_OK = 'ok';

    public const STATUS_DEVIATION = 'deviation';

    public const STATUS_UNCLEAR = 'unclear';

    public const STATUS_UNSUPPORTED = 'unsupported';

    protected $fillable = [
        'brand', 'ea_document_id', 'draft_kind', 'status', 'reason_code', 'reason',
        'text', 'external_receipt_no', 'document_date', 'amount_cents',
        'expected_amount_cents', 'expected_date', 'candidates', 'checked_at',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'ea_document_id' => 'integer',
        'amount_cents' => 'integer',
        'expected_amount_cents' => 'integer',
        'document_date' => 'date',
        'expected_date' => 'date',
        'candidates' => 'array',
        'checked_at' => 'datetime',
    ];

    public function document(): BelongsTo
    {
        return $this->belongsTo(EaDocument::class, 'ea_document_id');
    }

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
