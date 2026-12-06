<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaMonthlyReport;
use App\Support\BrandRegistry;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\DB;

/**
 * EAR · automatisch „dirty“ gewordene Monate (D-136, Issue #321).
 *
 * Nach einem wirksamen Nachweis (signierte Monatsbericht-PDF, bei einer
 * Berichtigung die signierte Berichtigungs-PDF) macht jede steuerlich relevante
 * Änderung den Monat wieder offen. Der Zustand wird über die Auditkette
 * bestimmt: ein `month_dirtied` nach dem letzten Nachweis gilt als eine
 * Verunreinigung, ein jüngerer Nachweis hebt sie auf. Ein bereits dirty
 * gewesener Monat erzeugt deshalb keinen zweiten Audit-Eintrag.
 *
 * Alle Abfragen sind brand-scoped. Es wird nichts zurückgeschrieben oder
 * backgefüllt; ein Monat ohne Nachweis oder ohne Abschluss ist kein Ziel.
 */
final class EaMonthDirtyService
{
    public const ACTION = 'month_dirtied';

    /**
     * Markiert einen abgeschlossenen Monat als dirty. Liefert `true`, wenn der
     * Statuswechsel und der Audit geschrieben wurden, `false` für einen
     * No-Op (kein Nachweis, nicht geschlossen oder bereits dirty).
     *
     * @param  list<array{year: int, month: int}>|null  $affectedMonths
     */
    public function markDirty(
        int $year,
        int $month,
        string $cause,
        ?string $subjectType = null,
        ?int $subjectId = null,
        ?array $affectedMonths = null,
    ): bool {
        if (! $this->hasEvidence($year, $month)) {
            return false;
        }

        $months = $this->normalizeMonths($affectedMonths ?? [['year' => $year, 'month' => $month]]);
        $changed = false;

        DB::transaction(function () use ($year, $month, $cause, $subjectType, $subjectId, $months, &$changed): void {
            $report = EaMonthlyReport::forCurrentBrand()
                ->where('year', $year)
                ->where('month', $month)
                ->lockForUpdate()
                ->first();

            if ($report === null || $report->status !== 'closed') {
                return;
            }

            $proofAt = $this->resolveEffectiveProofAt($year, $month);
            $dirtiedAt = $this->lastDirtiedAt($year, $month);

            if ($proofAt === null || ($dirtiedAt !== null && $dirtiedAt->greaterThan($proofAt))) {
                return;
            }

            $report->update([
                'status' => 'open',
                'closed_at' => null,
            ]);

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => self::ACTION,
                'subject_type' => 'ea_monthly_report',
                'subject_id' => $report->id,
                'payload' => [
                    'year' => (int) $report->year,
                    'month' => (int) $report->month,
                    'cause' => $cause,
                    'subject_type' => $subjectType,
                    'subject_id' => $subjectId,
                    'affected_months' => $months,
                ],
            ]);

            $changed = true;
        });

        return $changed;
    }

    /** Ein Monat ist dirty, wenn die letzte Verunreinigung jünger ist als der Nachweis. */
    public function isDirty(int $year, int $month): bool
    {
        $proofAt = $this->resolveEffectiveProofAt($year, $month);
        $dirtiedAt = $this->lastDirtiedAt($year, $month);

        if ($dirtiedAt === null) {
            return false;
        }

        return $proofAt === null || $dirtiedAt->greaterThan($proofAt);
    }

    public function lastDirtiedAt(int $year, int $month): ?CarbonInterface
    {
        $logs = EaAuditLog::forCurrentBrand()
            ->where('action', self::ACTION)
            ->where('subject_type', 'ea_monthly_report')
            ->orderByDesc('created_at')
            ->orderByDesc('id')
            ->get(['created_at', 'payload']);

        foreach ($logs as $log) {
            $payload = is_array($log->payload) ? $log->payload : [];

            if ((int) ($payload['year'] ?? 0) === $year && (int) ($payload['month'] ?? 0) === $month) {
                return $log->created_at;
            }
        }

        return null;
    }

    /**
     * Letzter wirksamer Nachweis des Monats: die signierte Monatsbericht-PDF
     * (inklusive des Alt-Namens) oder die signierte Berichtigungs-PDF. Eine
     * bloße Signatur-Erfassung ohne gespeicherte signierte Bytes zählt nicht.
     */
    public function resolveEffectiveProofAt(int $year, int $month): ?CarbonInterface
    {
        $documents = EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->whereIn('original_name', $this->proofNames($year, $month))
            ->whereNotNull('signed_at')
            ->whereNotNull('signed_storage_path')
            ->get(['signed_at']);

        $latest = null;

        foreach ($documents as $document) {
            $signedAt = $document->signed_at;

            if ($signedAt instanceof CarbonInterface && ($latest === null || $signedAt->greaterThan($latest))) {
                $latest = $signedAt;
            }
        }

        return $latest;
    }

    private function hasEvidence(int $year, int $month): bool
    {
        return $this->resolveEffectiveProofAt($year, $month) !== null;
    }

    /**
     * Der Guard liefert Zielmonate als `[year, month]`-Paare, andere Aufrufer
     * benannte Felder. Beides wird im Audit einheitlich als
     * `['year' => int, 'month' => int]` abgelegt.
     *
     * @param  list<array<string, mixed>>  $months
     * @return list<array{year: int, month: int}>
     */
    private function normalizeMonths(array $months): array
    {
        return array_values(array_map(
            static fn (array $entry): array => [
                'year' => (int) ($entry['year'] ?? $entry[0] ?? 0),
                'month' => (int) ($entry['month'] ?? $entry[1] ?? 0),
            ],
            $months,
        ));
    }

    /**
     * @return list<string>
     */
    private function proofNames(int $year, int $month): array
    {
        $mm = str_pad((string) $month, 2, '0', STR_PAD_LEFT);

        return [
            sprintf('Monatsbericht-%d-%s.pdf', $year, $mm),
            sprintf('Berichtigung-monthly-%d-%s.pdf', $year, $mm),
            sprintf('Berichtigung-%d-%s.pdf', $year, $mm),
        ];
    }
}
