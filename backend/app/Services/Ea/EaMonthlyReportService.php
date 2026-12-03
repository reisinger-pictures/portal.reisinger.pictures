<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\MonthStatement;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Models\EaWarehouseEntry;
use App\Services\SettingResolver;

/**
 * EAR · gemeinsame Statement-Quelle für den Monatsbericht (Issue #311).
 *
 * `GET /ea/pdf/month`, das Berichtigungs-PDF und die Inhaltsprüfung eines
 * hochgeladenen signierten Monatsberichts rendern denselben Brand-scoped
 * Monatsbericht. Die eine Methode verhindert, dass die Prüfung einen anderen
 * Stand bewertet als der Download ausgeliefert hat. Die PDF-Bytes selbst
 * entstehen erst im Aufrufer über `EaPdfService::monthly()`. CreationDate und
 * ModDate unterscheiden sich zwischen zwei Rendern, der Textinhalt nicht.
 */
final class EaMonthlyReportService
{
    public function __construct(
        private readonly SettingResolver $settings,
        private readonly EaReceiptDirectoryService $receiptDirectory,
    ) {}

    /**
     * Vollständiges `MonthStatement` inklusive Belegverzeichnis für die
     * PDF-Vorlage. Der JSON-Vertrag von `MonthStatement::build()` bleibt
     * unverändert; nur die PDF-Vorlage erhält `receipt_documents` (#269).
     *
     * @return array<string, mixed>
     */
    public function statement(int $year, int $month): array
    {
        $entries = EaEntry::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $warehouse = EaWarehouseEntry::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $hours = EaHour::forCurrentBrand()->where('year', $year)->where('month', $month)->get();
        $report = EaMonthlyReport::forCurrentBrand()->where('year', $year)->where('month', $month)->first();
        $signature = EaSignature::forCurrentBrand()->where('year', $year)->where('month', $month)->first();

        $statement = MonthStatement::build(
            $year,
            $month,
            $entries->map(static function (EaEntry $entry): array {
                $row = $entry->toArray();
                $row['kind'] = $entry->direction;

                return $row;
            })->all(),
            $warehouse->toArray(),
            $hours->toArray(),
            [
                'report_status' => $report?->status,
                'closed_at' => $report?->closed_at?->toIso8601String(),
                'signature_status' => $signature?->status,
                'signature_provider' => $signature?->provider,
                // D-117: dieselbe Prüfquelle wie die Monatsansicht.
                'sv_mode' => (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg'),
            ],
        );

        $statement['receipt_documents'] = $this->receiptDirectory->forMonth($year, $month);

        return $statement;
    }
}
