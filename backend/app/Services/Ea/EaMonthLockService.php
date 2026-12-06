<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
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

    /**
     * D-124: der echte Abschluss tritt nach dem Upload der signierten
     * Monatsfassung ein. Als Nachweis gilt die signierte Monatsbericht-PDF
     * (`Monatsbericht-<Jahr>-<MM>.pdf`) oder — für Altbestände ohne
     * Umbenennung — der frühere Name (`Berichtigung-monthly-<Jahr>-<MM>.pdf`).
     * Das eigenständige Berichtigungs-PDF (`Berichtigung-<Jahr>-<MM>.pdf`)
     * zählt nicht. Eine bloße Signatur-Erfassung ohne hochgeladene
     * PDF-Fassung genügt nicht.
     *
     * Brand-scoped wie die übrigen Prüfungen; ein Beleg aus einem anderen Monat
     * deckt den Monat nicht. Es wird nichts umgeschrieben oder backgefüllt.
     */
    public function signedMonthlyPdf(int $year, int $month): ?EaDocument
    {
        return EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->whereIn('original_name', $this->monthlyReportNames($year, $month))
            ->whereNotNull('signed_storage_path')
            ->orderByDesc('id')
            ->first();
    }

    public function hasSignedMonthPdf(int $year, int $month): bool
    {
        return $this->signedMonthlyPdf($year, $month) !== null;
    }

    /**
     * Issue #320: erkennt einen Beleg als signierbaren Monatsbericht. Nur
     * diese Namen schließen bei der Signatur den Monat — Berichtigungen
     * anderer Art, Jahresberichte und normale Belege bleiben unberührt.
     *
     * @return array{year: int, month: int}|null
     */
    public function monthlyReportPeriod(EaDocument $document): ?array
    {
        $month = $document->month === null ? null : (int) $document->month;

        if ($month === null) {
            return null;
        }

        $year = (int) $document->year;

        if (! in_array((string) $document->original_name, $this->monthlyReportNames($year, $month), true)) {
            return null;
        }

        return ['year' => $year, 'month' => $month];
    }

    /**
     * @return list<string>
     */
    private function monthlyReportNames(int $year, int $month): array
    {
        return [
            sprintf('Monatsbericht-%d-%02d.pdf', $year, $month),
            sprintf('Berichtigung-monthly-%d-%02d.pdf', $year, $month),
        ];
    }
}
