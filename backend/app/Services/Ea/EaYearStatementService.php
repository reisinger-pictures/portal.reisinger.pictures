<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Domain\E1Statement;
use App\Ea\Domain\MonthStatement;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaHour;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;
use App\Services\SettingResolver;

/**
 * EAR · Jahresbericht (#270): einmal alle Jahresdaten laden und daraus
 * dieselben zwölf Monats-Statements aggregieren, die auch der Monatsbericht
 * verwendet. Keine zweite Rechenquelle, keine eigene Tabelle.
 */
final class EaYearStatementService
{
    public function __construct(
        private readonly SettingResolver $settings,
    ) {}

    /**
     * @return array<string, mixed>
     */
    public function build(int $year): array
    {
        $entryRows = EaEntry::forCurrentBrand()->where('year', $year)->orderBy('id')->get()
            ->map(static function (EaEntry $entry): array {
                $row = $entry->toArray();
                $row['kind'] = $entry->direction;

                return $row;
            })->all();

        // `MonthStatement::build()` filtert `warehouse` nicht nach Monat; pro
        // Monat dürfen deshalb nur dessen eigene Wareneingangszeilen hinein.
        $warehouseByMonth = [];
        foreach (EaWarehouseEntry::forCurrentBrand()->where('year', $year)->orderBy('id')->get() as $row) {
            $warehouseByMonth[(int) $row->month][] = $row->toArray();
        }

        $hourRows = EaHour::forCurrentBrand()->where('year', $year)->orderBy('id')->get()->toArray();

        // Wie beim Wareneingang: `MonthStatement::inMonth()` behandelt Zeilen
        // ohne auflösbaren Monat als „in jedem Monat". Reisen ohne Monat
        // (Altdaten vor dem 2026-11-28-Requirement, kein Backfill) würden sonst
        // zwölfmal gezählt. Schlüssel 0 fällt heraus — genau wie im Monats-
        // bericht, dessen `travelRows()` nach `month = m` filtert.
        $travelByMonth = [];
        foreach (EaTravelTrip::forCurrentBrand()
            ->where('year', $year)
            ->orderBy('id')
            ->get(['id', 'year', 'month', 'receipt_no', 'purpose', 'country', 'note', 'business_cents', 'total_cents'])
            ->toArray() as $row) {
            $travelByMonth[(int) ($row['month'] ?? 0)][] = $row;
        }

        $assetRows = EaAssetYear::forCurrentBrand()
            ->where('year', $year)
            ->with(['asset' => static fn ($query) => $query
                ->select('id', 'brand', 'purchase_date', 'is_nutzungseinlage')
                ->forCurrentBrand()])
            ->orderBy('id')
            ->get(['id', 'ea_asset_id', 'year', 'scope', 'method', 'business_use_cents', 'ea_entry_id'])
            ->toArray();

        $context = [
            // D-117: dieselbe Prüfquelle wie die Monatsansicht.
            'sv_mode' => (string) ($this->settings->get('ea_sv_mode', 'gsvg') ?? 'gsvg'),
        ];

        $totals = [];
        $profitCents = 0;
        $lines = [];
        $e1ByCode = [];
        $vatKennzahlen = [];
        $vatZahllastCents = 0;
        $months = [];

        for ($month = 1; $month <= 12; $month++) {
            $statement = MonthStatement::build(
                $year,
                $month,
                $entryRows,
                $warehouseByMonth[$month] ?? [],
                $hourRows,
                $context,
                $travelByMonth[$month] ?? [],
                $assetRows,
            );

            foreach ($statement['totals'] as $key => $value) {
                $totals[$key] = (int) ($totals[$key] ?? 0) + (int) $value;
            }

            $monthProfitCents = (int) ($statement['income_tax']['profit_cents'] ?? 0);
            $profitCents += $monthProfitCents;

            foreach ($statement['lines'] as $line) {
                if (! is_array($line)) {
                    continue;
                }

                $line['month'] = $month;
                $lines[] = $line;
            }

            foreach (['E1A', 'E1B'] as $group) {
                foreach (is_array($statement['e1_by_code'][$group] ?? null) ? $statement['e1_by_code'][$group] : [] as $code => $amount) {
                    $key = (string) $code;
                    $e1ByCode[$group][$key] = (int) ($e1ByCode[$group][$key] ?? 0) + E1Statement::netOf($amount);
                }
            }

            foreach (is_array($statement['vat']['kennzahlen'] ?? null) ? $statement['vat']['kennzahlen'] : [] as $code => $amount) {
                if ($amount === null) {
                    continue;
                }

                $key = (string) $code;
                $vatKennzahlen[$key] = (int) ($vatKennzahlen[$key] ?? 0) + (int) $amount;
            }

            $vatZahllastCents += (int) ($statement['vat']['zahllast_cents'] ?? 0);

            // Die Zahl der Buchungen zählt Journalzeilen des Monats, nicht die
            // abgeleiteten PDF-Zeilen (Stunden/Reisen/Wareneingang).
            $count = count(array_filter(
                $entryRows,
                static fn (array $row): bool => (int) ($row['month'] ?? 0) === $month,
            ));

            $months[] = [
                'month' => $month,
                'income_cents' => (int) ($statement['totals']['income_cents'] ?? 0),
                'expense_cents' => (int) ($statement['totals']['expense_cents'] ?? 0),
                'profit_cents' => $monthProfitCents,
                'count' => $count,
            ];
        }

        return [
            'year' => $year,
            'totals' => $totals,
            'profit_cents' => $profitCents,
            'months' => $months,
            'lines' => $lines,
            'e1_by_code' => $e1ByCode,
            'vat' => [
                'kennzahlen' => $vatKennzahlen,
                'zahllast_cents' => $vatZahllastCents,
            ],
            'entry_count' => count($entryRows),
        ];
    }
}
