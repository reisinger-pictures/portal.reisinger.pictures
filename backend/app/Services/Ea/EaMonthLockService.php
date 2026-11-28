<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaMonthlyReport;
use App\Models\EaSignature;

/**
 * EAR · Ist ein Monat schon abgeschlossen oder signiert?
 *
 * Ein abgeschlossener oder signierter Monat ist ein Nachweis: Buchungen und
 * Belege dieses Monats dürfen nicht mehr stillschweigend verschwinden oder
 * ersetzt werden. Die Prüfung liegt hier zentral, weil mehrere Schreibpfade
 * sie brauchen (Beleg-Löschung, Anlagegut-Bearbeitung) und zwei Kopien der
 * Regel auseinanderlaufen würden. Alle Abfragen sind brand-scoped.
 */
final class EaMonthLockService
{
    public function isClosed(int $year, int $month): bool
    {
        return EaMonthlyReport::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->where('status', 'closed')
            ->exists();
    }

    public function isSigned(int $year, int $month): bool
    {
        return EaSignature::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->where('status', 'signed')
            ->exists();
    }

    /**
     * Ein Monat gilt als gesperrt, sobald er abgeschlossen ODER signiert ist.
     * Der abgeschlossene Zustand hat Vorrang, damit die Meldung stabil bleibt,
     * wenn beide gleichzeitig vorliegen.
     *
     * @return 'closed'|'signed'|null
     */
    public function lockReason(int $year, int $month): ?string
    {
        if ($this->isClosed($year, $month)) {
            return 'closed';
        }

        return $this->isSigned($year, $month) ? 'signed' : null;
    }
}
