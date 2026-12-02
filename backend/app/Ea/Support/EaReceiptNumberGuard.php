<?php

declare(strict_types=1);

namespace App\Ea\Support;

use Closure;

/**
 * #211: `ANG-` ist der reservierte Kreis der serverseitig vergebenen
 * Anlagegut-Belegnummern. Manuell getippte Buchungs- und Reisebelegnummern
 * dürfen ihn nicht beanspruchen, sonst tragen Buchung und Anlagegut dieselbe
 * Nummer, ohne zusammenzugehören.
 */
final class EaReceiptNumberGuard
{
    public const PREFIX = 'ANG-';

    public const MESSAGE = 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.';

    /**
     * Laravel-Validierungsregel für ein optionales Freitextfeld.
     *
     * `$unchanged` ist der gespeicherte Wert desselben Feldes (beim Update).
     * Automatische Entnahme-Buchungen tragen die `ANG-`-Nummer ihres
     * Anlageguts als `receipt_no` und werden vom Bearbeiten-Dialog unverändert
     * zurückgesendet. Dieses Wiedervorlegen ist keine manuelle Neuvergabe und
     * bleibt erlaubt; jede Änderung auf eine andere `ANG-`-Nummer wird weiterhin
     * abgelehnt. Store und CSV-Import übergeben `null` und sperren jeden
     * `ANG-`-Wert ohne Ausnahme.
     *
     * @return Closure(string, mixed, Closure): void
     */
    public static function rule(?string $unchanged = null): Closure
    {
        return static function (string $attribute, mixed $value, Closure $fail) use ($unchanged): void {
            if (! is_string($value)) {
                return;
            }

            $submitted = trim($value);
            if ($unchanged !== null && $submitted === trim($unchanged)) {
                return;
            }

            if (str_starts_with(mb_strtoupper($submitted, 'UTF-8'), self::PREFIX)) {
                $fail(self::MESSAGE);
            }
        };
    }
}
