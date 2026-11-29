<?php

namespace App\Models;

use App\Casts\AsBrand;
use App\Support\BrandRegistry;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

/**
 * EAR · Stundenbuch; Zeit ist ausschließlich ganze Minuten.
 *
 * D-116: `started_at` ist die fachliche Quelle (Datum und Uhrzeit). `year`,
 * `month` und `day` bleiben als daraus abgeleitete, kompatible Spalten
 * erhalten; der Schreibpfad setzt alle vier gemeinsam.
 */
class EaHour extends Model
{
    protected $fillable = [
        'brand', 'year', 'month', 'day', 'started_at', 'minutes', 'project', 'description',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'year' => 'integer',
        'month' => 'integer',
        'day' => 'integer',
        'started_at' => 'datetime',
        'minutes' => 'integer',
    ];

    public function scopeForCurrentBrand(Builder $query): Builder
    {
        return $query->where($query->getQuery()->from.'.brand', BrandRegistry::currentId());
    }
}
