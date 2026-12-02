<?php

namespace App\Models;

use App\Casts\AsBrand;
use Illuminate\Database\Eloquent\Model;

/**
 * EA · Zählerstand eines Nummernkreises je Marke, Kreis und Jahr.
 *
 * Ein Kreis ist ein kurzer, stabiler Schlüssel (z. B. `eb`). Der Zähler wird
 * nur über `EaNumberSequenceService` verändert; bestehende Nummern der internen
 * Ausgaben und der Belege der Nutzungseinlage werden nicht aus ihm abgeleitet
 * oder umgeschrieben.
 */
class EaNumberSequence extends Model
{
    protected $fillable = [
        'brand', 'circle', 'year', 'current_value',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'circle' => 'string',
        'year' => 'integer',
        'current_value' => 'integer',
    ];
}
