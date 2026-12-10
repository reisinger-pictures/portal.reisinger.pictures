<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaNumberSequence;
use Illuminate\Database\QueryException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;

/**
 * EA · gemeinsame, race-sichere Nummernkreise (#267, #265).
 *
 * Ein Zähler ist eindeutig je `(brand, circle, year)`. Den historischen Kreis `eb`
 * teilten sich Belege der Nutzungseinlage und interne Ausgaben; neue Belege
 * nutzen `ne` und `ia`. `r` zählt die manuell vorbereiteten Rechnungen. Die
 * Nummer wird beim Anlegen vergeben (`next`), nie aus einer Bestandsnummer neu
 * berechnet. `peek()` liest nur, ohne eine Lücke zu erzeugen.
 *
 * Der optionale Floor gilt nur für eine noch nicht vorhandene Zeile: er setzt
 * den Startwert aus dem Altbestand (z. B. `R-2026-347`), ohne alte Nummern
 * umzuschreiben. `raiseTo()` zieht einen bereits vergebenen Wert nach, damit
 * eine Vorschau keine belegte Nummer erneut anbietet.
 */
final class EaNumberSequenceService
{
    /**
     * Nächste Nummer, ohne den Zähler zu verändern.
     *
     * Reine Lese-Operation: es entsteht keine Lücke, wenn der Aufrufer die
     * Nummer verwirft. Ohne vorhandene Zeile ist der Stand `$floor` (Default
     * 0), also die `$floor + 1`.
     */
    public function peek(string $brand, string $circle, int $year, int $floor = 0): int
    {
        $current = EaNumberSequence::where('brand', $brand)
            ->where('circle', $circle)
            ->where('year', $year)
            ->value('current_value');

        if ($current === null) {
            return $floor + 1;
        }

        return (int) $current + 1;
    }

    /**
     * Nächste Nummer reservieren und den Zähler race-sicher erhöhen.
     *
     * Spiegelung von `InvoiceSequence::getNextInvoiceNumber`: `insertOrIgnore`
     * toleriert den konkurrierenden Insert derselben Zeile, `lockForUpdate`
     * serialisiert danach alle Erhöhungen. Deadlock/Lock-Timeout werden als
     * 503 gemeldet, statt einen Duplicate-Key-Fehler nach außen zu geben.
     */
    public function next(string $brand, string $circle, int $year, int $floor = 0): int
    {
        return DB::transaction(function () use ($brand, $circle, $year, $floor): int {
            $sequence = $this->lockedSequence($brand, $circle, $year, $floor);

            $sequence->current_value = (int) $sequence->current_value + 1;
            $sequence->save();

            return (int) $sequence->current_value;
        });
    }

    /**
     * Zähler auf mindestens `$value` anheben, ohne eine Nummer zu verbrauchen.
     *
     * Wird eine bereits vergebene Nummer gespeichert, darf die nächste Vorschau
     * sie nicht erneut liefern. Ein kleinerer oder fehlender Stand wird auf
     * `$value` gesetzt; ein höherer Stand bleibt unangetastet.
     */
    public function raiseTo(string $brand, string $circle, int $year, int $value): void
    {
        if ($value <= 0) {
            return;
        }

        DB::transaction(function () use ($brand, $circle, $year, $value): void {
            $sequence = $this->lockedSequence($brand, $circle, $year, $value);

            if ((int) $sequence->current_value < $value) {
                $sequence->current_value = $value;
                $sequence->save();
            }
        });
    }

    /**
     * RE-10: kanonische manuelle Rechnungsnummer `R-<Jahr>-<Ziffern>` zerlegen.
     *
     * Nur diese Form gehört zum `r`-Kreis; jede andere (z. B. eine freie
     * eigene Nummer) liefert `null` und wird nicht über den Zähler geführt.
     * Die Ziffernfolge ist auf 9 Stellen begrenzt (vgl. den Floor in
     * `EaInvoicePreparationService`), damit ein Cast nie überläuft.
     *
     * @return array{year: int, value: int}|null
     */
    public static function parseManualInvoiceNumber(string $invoiceNumber): ?array
    {
        if (! preg_match('/\AR-(\d{4})-(\d{1,9})\z/', $invoiceNumber, $matches)) {
            return null;
        }

        return ['year' => (int) $matches[1], 'value' => (int) $matches[2]];
    }

    /**
     * RE-10: eine gedruckte `R-`-Nummer verbindlich machen.
     *
     * Hebt den Kreis `r` auf den Zahlenwert der Nummer an (`raiseTo`) und
     * sperrt dabei die Zählerzeile: Aufrufer, die diese Reservierung in
     * ihrer eigenen Transaktion ausführen, serialisieren damit gegen die
     * Abschlussvorbereitung (`next()` desselben Kreises) und gegen jede
     * zweite Erzeugung derselben Nummer. Danach kann `peek()` die
     * gedruckte Nummer nie wieder vorschlagen. Freie Nummern außerhalb
     * des `R-`-Formats sind hier ein No-Op — ihre Eindeutigkeit trägt
     * allein die Reservierungszeile des Aufrufers.
     */
    public function reserveManualInvoiceNumber(string $brand, string $invoiceNumber): void
    {
        $parsed = self::parseManualInvoiceNumber($invoiceNumber);

        if ($parsed === null) {
            return;
        }

        $this->raiseTo($brand, 'r', $parsed['year'], $parsed['value']);
    }

    /** Nullgefüllte Nummer; größere Werte wachsen über die Stellenzahl hinaus. */
    public static function format(int $number, int $digits = 3): string
    {
        return sprintf('%0'.$digits.'d', $number);
    }

    /** Zeile mit dem Startwert anlegen (Race toleriert) und exklusiv sperren. */
    private function lockedSequence(string $brand, string $circle, int $year, int $initial): EaNumberSequence
    {
        try {
            EaNumberSequence::insertOrIgnore([
                'brand' => $brand,
                'circle' => $circle,
                'year' => $year,
                'current_value' => $initial,
            ]);

            return EaNumberSequence::where('brand', $brand)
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
    }
}
