<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Support\BrandRegistry;
use Carbon\CarbonInterface;
use Illuminate\Support\Facades\DB;

/**
 * EAR · gemeinsame Regel „Monat abschließen“ (Issue #320).
 *
 * Ein gespeicherter signierter Monatsbericht bedeutet: der Monat ist zu. Der
 * Upload eines signierten PDFs und der manuelle Abschluss-Endpunkt rufen
 * deshalb dieselbe Methode auf. Guards, Reihenfolge, idempotenter
 * Statuswechsel und Audit sind nur hier definiert; ein blockierter Abschluss
 * schreibt weder Status noch Audit und nimmt den gespeicherten Nachweis nicht
 * zurück.
 */
final class EaMonthCloseService
{
    public function __construct(
        private readonly EaMonthLockService $monthLock,
        private readonly EaMonthCompletenessService $completeness,
        private readonly EaMonthlyReportService $monthlyReport,
        private readonly EaSvBookingReminder $svReminder,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {}

    /**
     * D-135: nicht-mutierende Vorprüfung für den Upload der signierten PDF.
     * Der Upload erzeugt erst den Abschlussnachweis, darum entfällt die
     * `signed_pdf`-Guard; ein bereits geschlossener Monat wird hier ebenfalls
     * nicht vorzeitig freigegeben. Der Early-Return von `close()` bleibt
     * bewusst unangetastet.
     */
    public function blockingClose(int $year, int $month): ?EaMonthCloseResult
    {
        $failed = $this->failedChecks($this->statement($year, $month));

        if ($failed !== []) {
            return EaMonthCloseResult::blockedChecks($year, $month, $failed);
        }

        $missing = $this->completeness->missingReceipts($year, $month);

        if ($missing !== []) {
            return EaMonthCloseResult::blockedReceipts($year, $month, $missing);
        }

        return null;
    }

    /**
     * D-136: ein Upload liefert seinen Nachweis explizit mit (`$proofAt`), der
     * manuelle Endpunkt liest ihn aus den gespeicherten Dokumenten. Ein
     * Nachweis vor der letzten `month_dirtied`-Audit schließt den Monat nicht
     * mehr — dann ist eine signierte Berichtigung nötig.
     */
    public function close(
        int $year,
        int $month,
        ?string $note = null,
        ?CarbonInterface $proofAt = null,
        ?string $proofKind = null,
    ): EaMonthCloseResult {
        // D-124: der Nachweis steht vor dem idempotenten Early-Return, damit
        // ein Altbestand mit `closed` ohne signierte PDF nicht bestätigt wird.
        // Ein explizit mitgelieferter Nachweis (Berichtigung) braucht keine
        // gespeicherte Monats-PDF.
        $effectiveAt = $proofAt ?? $this->dirty->resolveEffectiveProofAt($year, $month);

        if ($proofAt === null && ! $this->monthLock->hasSignedMonthPdf($year, $month)) {
            return EaMonthCloseResult::blockedSignedPdf($year, $month);
        }

        if ($effectiveAt === null) {
            return EaMonthCloseResult::blockedSignedPdf($year, $month);
        }

        $dirtiedAt = $this->dirty->lastDirtiedAt($year, $month);
        if ($dirtiedAt !== null && $dirtiedAt->greaterThan($effectiveAt)) {
            return EaMonthCloseResult::blockedStaleProof($year, $month);
        }

        // D-118: dieselbe Prüfquelle wie `GET /ea/month`; ebenfalls vor dem
        // Early-Return, damit ein Altbestand mit offenen Checks nicht
        // bestätigt wird.
        $failed = $this->failedChecks($this->statement($year, $month));

        if ($failed !== []) {
            return EaMonthCloseResult::blockedChecks($year, $month, $failed);
        }

        $existing = EaMonthlyReport::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->first();

        // D-97: Schließen ist idempotent. Ein bereits geschlossener Monat
        // behält seinen Abschlusszeitpunkt und erzeugt keinen zweiten Audit.
        if ($existing !== null && $existing->status === 'closed') {
            return EaMonthCloseResult::alreadyClosed($existing);
        }

        // #129: ein unvollständiger Monat darf nicht gesperrt werden — danach
        // blockiert der Schreibschutz auch den Beleg-Upload.
        $missing = $this->completeness->missingReceipts($year, $month);

        if ($missing !== []) {
            return EaMonthCloseResult::blockedReceipts($year, $month, $missing);
        }

        $attributes = [
            'status' => 'closed',
            'closed_at' => now(),
        ];

        if ($note !== null) {
            $attributes['note'] = $note;
        }

        // D-135: Statuswechsel und Audit gehören zusammen — kein `closed` ohne
        // Nachweis in der Auditkette, wenn ein Schreiben mittendrin scheitert.
        $report = DB::transaction(function () use ($year, $month, $attributes, $proofKind): EaMonthlyReport {
            $report = EaMonthlyReport::updateOrCreate($this->reportKeys($year, $month), $attributes);

            if ($report->wasRecentlyCreated || $report->wasChanged('status')) {
                EaAuditLog::create([
                    'brand' => BrandRegistry::currentId(),
                    'user_id' => auth('api')->id(),
                    'action' => 'month_closed',
                    'subject_type' => 'ea_monthly_report',
                    'subject_id' => $report->id,
                    'payload' => [
                        'year' => $report->year,
                        'month' => $report->month,
                        'status' => $report->status,
                        'proof_kind' => $proofKind ?? 'monthly',
                    ],
                ]);
            }

            return $report;
        });

        return EaMonthCloseResult::closed($report);
    }

    /**
     * #447: die fehlenden Belege desselben Monats — dieselbe Vollständigkeits-
     * quelle, mit der `close()` und `blockingClose()` den Abschluss ablehnen.
     * Die Monatsansicht liest ihren Blocker von hier, statt die Vollständigkeit
     * ein zweites Mal zu berechnen.
     *
     * @return list<string|int>
     */
    public function missingReceipts(int $year, int $month): array
    {
        return $this->completeness->missingReceipts($year, $month);
    }

    /**
     * Alle fehlgeschlagenen Prüfungen des Monats: die Monats-Checks und die
     * Checks jeder Zeile. Nur `ok === false` blockiert; Info-Checks mit
     * `ok: true` (CODE, RENTAL, VAT …) bleiben hinweisend.
     *
     * @param  array<string, mixed>  $payload
     * @return list<array{code: string, ok: bool, message: string, hint: string}>
     */
    public function failedChecks(array $payload): array
    {
        $checks = [];

        foreach ($payload['checks'] ?? [] as $check) {
            if (is_array($check)) {
                $checks[] = $check;
            }
        }

        foreach ($payload['lines'] ?? [] as $line) {
            if (! is_array($line)) {
                continue;
            }

            foreach ($line['checks'] ?? [] as $check) {
                if (is_array($check)) {
                    $checks[] = $check;
                }
            }
        }

        return array_values(array_filter(
            $checks,
            static fn (array $check): bool => ($check['ok'] ?? true) === false,
        ));
    }

    /**
     * Das Statement der Monatsansicht zuzüglich der quartalsweisen
     * SV-Erinnerung — dieselbe Quelle wie `GET /ea/month` und der
     * Inhaltsvergleich des signierten Monatsberichts.
     *
     * @return array<string, mixed>
     */
    private function statement(int $year, int $month): array
    {
        $statement = $this->monthlyReport->statement($year, $month);
        $quarter = intdiv($month - 1, 3) + 1;
        $quarterBookedSv = (int) EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->whereBetween('month', [($quarter - 1) * 3 + 1, $quarter * 3])
            ->where('e1a_code', 'like', '9225%')
            ->sum('business_amount_cents');

        $quarterCheck = $this->svReminder->quarterEndCheck($year, $month, $quarterBookedSv);

        if ($quarterCheck !== null) {
            $statement['checks'][] = $quarterCheck;
        }

        return $statement;
    }

    /**
     * @return array{brand: string, year: int, month: int}
     */
    private function reportKeys(int $year, int $month): array
    {
        return [
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
        ];
    }
}
