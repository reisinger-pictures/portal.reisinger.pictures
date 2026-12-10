<?php

declare(strict_types=1);

namespace App\Models;

use App\Casts\AsBrand;
use Illuminate\Database\Eloquent\Model;

/**
 * RE-10 · Eine beim Erzeugen gedruckte manuelle Rechnungsnummer ist
 * je Marke genau einmal vergeben.
 *
 * Die Zeile entsteht in derselben Transaktion wie das PDF und trägt den
 * Hash der kanonisierten Anfrage: ein identischer Retry findet seine
 * eigene Reservierung wieder (kein Zählerverbrauch), jeder andere
 * Vorgang mit derselben Nummer wird mit 422 abgewiesen. Es gibt kein
 * Soft-Delete — eine verbrauchte Nummer wird nie wieder frei.
 */
class ManualInvoiceNumberReservation extends Model
{
    protected $fillable = [
        'brand', 'invoice_number', 'payload_hash', 'amount_cents', 'invoice_date',
    ];

    protected $casts = [
        'brand' => AsBrand::class,
        'amount_cents' => 'integer',
        'invoice_date' => 'date',
    ];
}
