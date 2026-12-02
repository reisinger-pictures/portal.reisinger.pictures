<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaNumberSequence;
use Illuminate\Database\QueryException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;

/**
 * EA · gemeinsame, race-sichere Nummernkreise (#267).
 *
 * Ein Zähler ist eindeutig je `(brand, circle, year)`. Der Kreis `eb` wird von
 * beiden Eigenbeleg-Arten geteilt; andere Kreise haben ihren eigenen Zähler.
 * Die Nummer wird beim Anlegen vergeben (`next`), nie aus einer Bestandsnummer
 * neu berechnet. `peek()` liest nur, ohne eine Lücke zu erzeugen.
 */
final class EaNumberSequenceService
{
    /**
     * Nächste Nummer, ohne den Zähler zu verändern.
     *
     * Reine Lese-Operation: es entsteht keine Lücke, wenn der Aufrufer die
     * Nummer verwirft. Ohne vorhandene Zeile ist der Stand 0, also die 1.
     */
    public function peek(string $brand, string $circle, int $year): int
    {
        $current = EaNumberSequence::where('brand', $brand)
            ->where('circle', $circle)
            ->where('year', $year)
            ->value('current_value');

        return (int) ($current ?? 0) + 1;
    }

    /**
     * Nächste Nummer reservieren und den Zähler race-sicher erhöhen.
     *
     * Spiegelung von `InvoiceSequence::getNextInvoiceNumber`: `insertOrIgnore`
     * toleriert den konkurrierenden Insert derselben Zeile, `lockForUpdate`
     * serialisiert danach alle Erhöhungen. Deadlock/Lock-Timeout werden als
     * 503 gemeldet, statt einen Duplicate-Key-Fehler nach außen zu geben.
     */
    public function next(string $brand, string $circle, int $year): int
    {
        return DB::transaction(function () use ($brand, $circle, $year): int {
            try {
                EaNumberSequence::insertOrIgnore([
                    'brand' => $brand,
                    'circle' => $circle,
                    'year' => $year,
                    'current_value' => 0,
                ]);
                $sequence = EaNumberSequence::where('brand', $brand)
                    ->where('circle', $circle)
                    ->where('year', $year)
                    ->lockForUpdate()
                    ->firstOrFail();
            } catch (QueryException $exception) {
                if (str_contains($exception->getMessage(), 'Deadlock')
                    || str_contains($exception->getMessage(), 'lock wait timeout')) {
                    throw new HttpResponseException(
                        response()->json(['error' => 'Server ist derzeit überlastet. Bitte versuche es in einigen Sekunden erneut.'], 503)
                    );
                }
                throw $exception;
            }

            $sequence->current_value = (int) $sequence->current_value + 1;
            $sequence->save();

            return (int) $sequence->current_value;
        });
    }

    /** Nullgefüllte Nummer; größere Werte wachsen über die Stellenzahl hinaus. */
    public static function format(int $number, int $digits = 3): string
    {
        return sprintf('%0'.$digits.'d', $number);
    }
}
