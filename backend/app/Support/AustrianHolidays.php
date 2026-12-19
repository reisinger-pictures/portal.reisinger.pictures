<?php

declare(strict_types=1);

namespace App\Support;

use Carbon\CarbonImmutable;

/**
 * Austrian public holidays per the Feiertagsruhegesetz (BGBl. 163/1957).
 *
 * Exactly the thirteen days the RIS note on § 903 ABGB names: nine fixed
 * dates plus the four Easter-derived days. No regional or bank holidays are
 * added — a period must never be shortened by an invented holiday.
 */
final class AustrianHolidays
{
    /** @var list<string> */
    private const FIXED = [
        '01-01',
        '01-06',
        '05-01',
        '08-15',
        '10-26',
        '11-01',
        '12-08',
        '12-25',
        '12-26',
    ];

    public function isHoliday(CarbonImmutable $date): bool
    {
        $local = $date->setTimezone('Europe/Vienna');

        if (in_array($local->format('m-d'), self::FIXED, true)) {
            return true;
        }

        $easter = $this->easterSunday((int) $local->format('Y'));
        $target = $local->format('Y-m-d');

        // Ostermontag, Christi Himmelfahrt, Pfingstmontag, Fronleichnam.
        foreach ([1, 39, 50, 60] as $offset) {
            if ($easter->addDays($offset)->format('Y-m-d') === $target) {
                return true;
            }
        }

        return false;
    }

    /**
     * Gregorian Easter Sunday (anonymous Gregorian computus / Meeus–Jones–Butcher).
     */
    public function easterSunday(int $year): CarbonImmutable
    {
        $a = $year % 19;
        $b = intdiv($year, 100);
        $c = $year % 100;
        $d = intdiv($b, 4);
        $e = $b % 4;
        $f = intdiv($b + 8, 25);
        $g = intdiv($b - $f + 1, 3);
        $h = (19 * $a + $b - $d - $g + 15) % 30;
        $i = intdiv($c, 4);
        $k = $c % 4;
        $l = (32 + 2 * $e + 2 * $i - $h - $k) % 7;
        $m = intdiv($a + 11 * $h + 22 * $l, 451);
        $month = intdiv($h + $l - 7 * $m + 114, 31);
        $day = (($h + $l - 7 * $m + 114) % 31) + 1;

        return CarbonImmutable::create($year, $month, $day, 0, 0, 0, 'Europe/Vienna');
    }
}
