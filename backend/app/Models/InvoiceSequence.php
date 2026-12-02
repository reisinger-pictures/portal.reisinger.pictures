<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Query\Builder;
use Illuminate\Database\QueryException;
use Illuminate\Http\Exceptions\HttpResponseException;
use Illuminate\Support\Facades\DB;

class InvoiceSequence extends Model
{
    public $timestamps = false;

    protected $primaryKey = 'year';

    public $incrementing = false;

    protected $keyType = 'int';

    protected $fillable = [
        'year',
        'current_value',
    ];

    /**
     * Issue #266: Rechnung (`P-`) und Lieferschein (`L-`) zählen getrennt.
     *
     * Der Zähler liegt in `invoice_number_sequences` unter `(prefix, year)`.
     * Beim ersten Zugriff wird er aus der höchsten bereits vergebenen Nummer
     * desselben Kreises und Jahres abgeleitet (`invoice_snapshots`), damit keine
     * Bestandsnummer doppelt vergeben wird. Die alte Tabelle `invoice_sequences`
     * bleibt als Rollback-Pfad erhalten und wird nur noch nach oben gespiegelt.
     */
    public static function getNextInvoiceNumber(string $prefix = 'P-'): string
    {
        return DB::transaction(function () use ($prefix) {
            $year = (int) now()->year;

            try {
                if (! self::newSequence()->where('prefix', $prefix)->where('year', $year)->exists()) {
                    // Race-safe first insert: `INSERT IGNORE` tolerates the
                    // concurrent insert of the same (prefix, year) primary key
                    // instead of raising a duplicate-key 500. The following
                    // lockForUpdate() then serialises all concurrent
                    // increments on the now-guaranteed row.
                    self::newSequence()->insertOrIgnore([
                        'prefix' => $prefix,
                        'year' => $year,
                        'current_value' => self::highestIssuedNumber($prefix, $year),
                    ]);
                }

                $sequence = self::newSequence()
                    ->where('prefix', $prefix)
                    ->where('year', $year)
                    ->lockForUpdate()
                    ->firstOrFail();

                $currentValue = (int) $sequence->current_value + 1;

                self::newSequence()
                    ->where('prefix', $prefix)
                    ->where('year', $year)
                    ->update(['current_value' => $currentValue]);

                self::mirrorLegacyCounter($year, $currentValue);
            } catch (QueryException $e) {
                if (str_contains($e->getMessage(), 'Deadlock') || str_contains($e->getMessage(), 'lock wait timeout')) {
                    throw new HttpResponseException(
                        response()->json(['error' => 'Server ist derzeit überlastet. Bitte versuche es in einigen Sekunden erneut.'], 503)
                    );
                }
                throw $e;
            }

            return sprintf('%s%04d-%04d', $prefix, $year, $currentValue);
        });
    }

    private static function newSequence(): Builder
    {
        return DB::table('invoice_number_sequences');
    }

    /**
     * Höchster numerischer Anteil einer bereits vergebenen Nummer des Kreises
     * und Jahres; 0, wenn der Kreis in diesem Jahr noch keine Nummer hat.
     */
    private static function highestIssuedNumber(string $prefix, int $year): int
    {
        $numbers = DB::table('invoice_snapshots')
            ->where('invoice_number', 'like', $prefix.$year.'-%')
            ->pluck('invoice_number');

        $highest = 0;
        foreach ($numbers as $number) {
            $suffix = substr((string) $number, (int) strrpos((string) $number, '-') + 1);
            if ($suffix !== '' && ctype_digit($suffix)) {
                $highest = max($highest, (int) $suffix);
            }
        }

        return $highest;
    }

    /**
     * Hält den alten Jahreszähler auf dem höchsten vergebenen Wert, damit eine
     * zurückgerollte Code-Fassung keine Nummer doppelt ausgibt.
     */
    private static function mirrorLegacyCounter(int $year, int $value): void
    {
        // Nur beim ersten Schreiben des Jahres anlegen: ein `insertOrIgnore`,
        // das auf eine bestehende Zeile trifft, hält auf InnoDB eine
        // Shared-Lock auf dem Duplikat, die mit dem folgenden Update zum
        // Deadlock werden kann. Das bedingte Update hebt den Wert monoton und
        // deckt auch den Fall ab, dass ein paralleler Kreis zuerst eingefügt
        // hat.
        if (! DB::table('invoice_sequences')->where('year', $year)->exists()) {
            DB::table('invoice_sequences')->insertOrIgnore([
                'year' => $year,
                'current_value' => $value,
            ]);
        }

        DB::table('invoice_sequences')
            ->where('year', $year)
            ->where('current_value', '<', $value)
            ->update(['current_value' => $value]);
    }
}
