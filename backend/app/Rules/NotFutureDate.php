<?php

declare(strict_types=1);

namespace App\Rules;

use Closure;
use Illuminate\Contracts\Validation\ValidationRule;
use Illuminate\Support\Carbon;
use Throwable;

/**
 * Portal #404: Ein buchungsfähiges Geschäftsdatum (Buchung, Zahlung,
 * Rechnungs-/Belegdatum, Wareneingang, geleistete Stunde) darf nicht in der
 * Zukunft liegen. `heute` ist erlaubt, `heute + 1 Tag` nicht — maßgeblich
 * ist der heutige Tag in der Portal-Zeitzone (`config('app.timezone')`,
 * über `Carbon::today()`). Die Meldung ist für alle Schreibpfade identisch.
 *
 * Die Regel gilt nur für neue Schreibvorgänge: Bestandsdaten bleiben lesbar
 * und korrigierbar. Dafür erlauben `splitRule()`-Aufrufer mit gespeicherten
 * Datum (Update) ein unverändertes Datum ausdrücklich weiter.
 */
final class NotFutureDate implements ValidationRule
{
    public const MESSAGE = 'Das Datum darf nicht in der Zukunft liegen.';

    public const CALENDAR_MESSAGE = 'Der Tag liegt nicht im gewählten Monat.';

    /**
     * ISO- und lesbare Datumsangaben (`paid_date`, `date` der manuellen
     * Rechnung, Stundenbuch-`date`). Unlesbare Werte überlässt die Regel den
     * Formatregeln (`date`/`date_format`), statt doppelt zu fehlschlagen.
     */
    public function validate(string $attribute, mixed $value, Closure $fail): void
    {
        $date = self::parseDate($value);

        if ($date !== null && $date->greaterThan(self::today())) {
            $fail(self::MESSAGE);
        }
    }

    /**
     * Ob das Kalenderdatum Jahr/Monat/Tag in der Zukunft liegt. Ungültige
     * Kalendertage (z. B. 31. Februar) gelten nicht als Zukunft — Pfade, die
     * echte Kalendertage verlangen, melden sie über {@see splitCalendarRule()}.
     */
    public static function isFuture(int $year, int $month, int $day): bool
    {
        if (! checkdate($month, $day, $year)) {
            return false;
        }

        return Carbon::create($year, $month, $day)->startOfDay()->greaterThan(self::today());
    }

    /**
     * Closure-Regel für geteilte Datumsfelder (`year`/`month`/`day`), an das
     * `day`-Feld angehängt. `$dateParts` liefert die drei Rohwerte aus dem
     * Request; `$unchangedDate` ist das gespeicherte Datum eines Updates —
     * bleibt es unverändert, ist die Buchung weiter korrigierbar (#404).
     *
     * @param  callable(): array{0: mixed, 1: mixed, 2: mixed}  $dateParts
     * @param  array{0: int, 1: int, 2: int}|null  $unchangedDate
     */
    public static function splitRule(callable $dateParts, ?array $unchangedDate = null): Closure
    {
        return static function (string $attribute, mixed $value, Closure $fail) use ($dateParts, $unchangedDate): void {
            [$year, $month, $day] = $dateParts();

            if (! self::isIntegerValue($year) || ! self::isIntegerValue($month) || ! self::isIntegerValue($day)) {
                return;
            }

            $parts = [(int) $year, (int) $month, (int) $day];

            if ($unchangedDate !== null && $parts === $unchangedDate) {
                return;
            }

            if (self::isFuture($parts[0], $parts[1], $parts[2])) {
                $fail(self::MESSAGE);
            }
        };
    }

    /**
     * Closure-Regel für geteilte Datumsfelder (`year`/`month`/`day`), an das
     * `day`-Feld angehängt: der Tag muss ein echter Kalendertag des gewählten
     * Monats sein (z. B. kein 30. Februar). Werte, die keine ganze Zahl sind,
     * oder Monate/Tage außerhalb der Bereichsregeln überlässt die Regel
     * diesen; eine ungültige Kombination wird nie still als gültig gewertet.
     *
     * @param  callable(): array{0: mixed, 1: mixed, 2: mixed}  $dateParts
     */
    public static function splitCalendarRule(callable $dateParts): Closure
    {
        return static function (string $attribute, mixed $value, Closure $fail) use ($dateParts): void {
            [$year, $month, $day] = $dateParts();

            if (! self::isIntegerValue($year) || ! self::isIntegerValue($month) || ! self::isIntegerValue($day)) {
                return;
            }

            [$year, $month, $day] = [(int) $year, (int) $month, (int) $day];

            if ($year < 1 || $year > 32767 || $month < 1 || $month > 12 || $day < 1 || $day > 31) {
                return;
            }

            if (! checkdate($month, $day, $year)) {
                $fail(self::CALENDAR_MESSAGE);
            }
        };
    }

    private static function today(): Carbon
    {
        return Carbon::today(config('app.timezone'));
    }

    private static function parseDate(mixed $value): ?Carbon
    {
        if ($value instanceof Carbon) {
            return $value->copy()->startOfDay();
        }

        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        try {
            $parsed = Carbon::createFromFormat('!Y-m-d', trim($value));

            if ($parsed !== false) {
                return $parsed->startOfDay();
            }

            return Carbon::parse($value)->startOfDay();
        } catch (Throwable) {
            return null;
        }
    }

    private static function isIntegerValue(mixed $value): bool
    {
        return is_int($value) || (is_string($value) && preg_match('/\A-?\d+\z/', trim($value)) === 1);
    }
}
