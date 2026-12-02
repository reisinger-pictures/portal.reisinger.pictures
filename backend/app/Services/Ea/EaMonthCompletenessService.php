<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaTravelTrip;
use App\Models\EaWarehouseEntry;

/**
 * EAR · Vollständigkeit der Beleglage eines Monats (Portal #91).
 *
 * Eine Buchung gilt als belegt, wenn im selben Brand ein `EaDocument` mit
 * derselben `receipt_no`, demselben `year` und demselben `month` existiert.
 * Der Status des Belegs ist unerheblich: auch ein noch unsignierter Upload
 * oder eine selbst erstellte interne Ausgabe belegt die Buchung. Die Zuordnung
 * läuft über die Belegnummer (es gibt keine Fremdschlüsselspalte in
 * `ea_entries`) und ist brand- sowie monats-scoped: Belegnummern sind freier
 * Text und nicht eindeutig, ein Beleg aus einem anderen Monat darf die
 * Buchung deshalb nicht decken.
 *
 * D-100: Wareneingänge (`ea_warehouse_entries`) zählen wie Journalzeilen. Ein
 * Wareneingang ohne passenden Beleg im selben Monat blockiert Signatur und
 * Monatsbericht ebenso.
 *
 * #132: Reisen (`ea_travel_trips`) zählen ebenfalls. Eine Reise ohne Beleg im
 * selben Monat ist eine Lücke, auch wenn ihr Betrag über die Kennzahl 9160 ins
 * Journal einfließt. Reisen ohne Monat sind keinem Abschluss zuordenbar und
 * bleiben außen vor.
 *
 * Buchungen ohne Belegnummer fallen auf ihre ID zurück, damit die Antwort
 * jede offene Zeile eindeutig benennt.
 */
final class EaMonthCompletenessService
{
    /**
     * Belegnummern (bzw. IDs als Rückfall) der Buchungen des Monats ohne
     * passenden Beleg. Deterministisch sortiert, ohne Duplikate.
     *
     * @return list<string|int>
     */
    public function missingReceipts(int $year, int $month): array
    {
        $entries = EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->get(['id', 'receipt_no', 'kind_type']);

        // Systembuchungen haben keine Fremdbelege: die AfA-Buchung stammt aus
        // dem Anlagegut-Plan (`AV-<id>-<Jahr>`), die Gruppen-Entnahme aus der
        // Anlagegruppe (`GR-<id>`). Ihre Quelle — der AfA-Plan bzw. der
        // Gruppenstamm — ist der Nachweis; ein `EaDocument` entsteht dafür
        // bewusst nie. Ohne diese Ausnahme wäre jeder Monat mit AfA oder
        // Gruppen-Entnahme dauerhaft unvollständig und unsignierbar.
        $entries = $entries->reject(fn (EaEntry $entry): bool => $entry->kind_type === 'AfA'
            || str_starts_with($this->normalize($entry->receipt_no), EaAssetGroupService::RECEIPT_PREFIX))
            ->values();

        $warehouse = EaWarehouseEntry::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->get(['id', 'receipt_no']);

        $travel = EaTravelTrip::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->get(['id', 'receipt_no']);

        if ($entries->isEmpty() && $warehouse->isEmpty() && $travel->isEmpty()) {
            return [];
        }

        // Eine gemeinsame Sicht auf Journal-, Wareneingangs- und Reisezeilen:
        // alle belegen sich über dieselbe `receipt_no` im selben Monat. Der
        // Rückfallschlüssel ist je Quelle präfigiert (`entry:`, `warehouse:`,
        // `travel:`), damit zwei Zeilen mit derselben ID aus verschiedenen
        // Tabellen nicht zu einer Lücke verschmelzen.
        $rows = $entries
            ->map(static fn (EaEntry $entry): array => [
                'id' => (int) $entry->id,
                'receipt_no' => $entry->receipt_no,
                'fallback_key' => 'entry:id:'.$entry->id,
            ])
            ->concat($warehouse->map(static fn (EaWarehouseEntry $entry): array => [
                'id' => (int) $entry->id,
                'receipt_no' => $entry->receipt_no,
                'fallback_key' => 'warehouse:id:'.$entry->id,
            ]))
            ->concat($travel->map(static fn (EaTravelTrip $trip): array => [
                'id' => (int) $trip->id,
                'receipt_no' => $trip->receipt_no,
                'fallback_key' => 'travel:id:'.$trip->id,
            ]));

        $receiptNumbers = $rows
            ->map(fn (array $row): string => $this->normalize($row['receipt_no']))
            ->filter(static fn (string $receiptNo): bool => $receiptNo !== '')
            ->unique()
            ->values()
            ->all();

        $known = [];
        if ($receiptNumbers !== []) {
            $known = EaDocument::forCurrentBrand()
                ->where('year', $year)
                ->where('month', $month)
                ->whereIn('receipt_no', $receiptNumbers)
                ->pluck('receipt_no')
                ->map(fn (mixed $receiptNo): string => $this->normalize($receiptNo))
                ->filter(static fn (string $receiptNo): bool => $receiptNo !== '')
                ->all();
            $known = array_fill_keys($known, true);
        }

        $missing = [];
        foreach ($rows as $row) {
            $receiptNo = $this->normalize($row['receipt_no']);

            if ($receiptNo !== '' && isset($known[$receiptNo])) {
                continue;
            }

            $value = $receiptNo !== '' ? $receiptNo : $row['id'];
            $key = $receiptNo !== '' ? 'receipt:'.$receiptNo : $row['fallback_key'];
            $missing[$key] = $value;
        }

        $values = array_values($missing);
        usort(
            $values,
            static fn (string|int $left, string|int $right): int => strcmp((string) $left, (string) $right),
        );

        return $values;
    }

    private function normalize(mixed $receiptNo): string
    {
        return is_string($receiptNo) ? trim($receiptNo) : '';
    }
}
