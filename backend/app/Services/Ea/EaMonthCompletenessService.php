<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;

/**
 * EAR · Vollständigkeit der Beleglage eines Monats (Portal #91).
 *
 * Eine Buchung gilt als belegt, wenn im selben Brand ein `EaDocument` mit
 * derselben `receipt_no`, demselben `year` und demselben `month` existiert.
 * Der Status des Belegs ist unerheblich: auch ein noch unsignierter Upload
 * oder ein selbst erstellter Eigenbeleg belegt die Buchung. Die Zuordnung
 * läuft über die Belegnummer (es gibt keine Fremdschlüsselspalte in
 * `ea_entries`) und ist brand- sowie monats-scoped: Belegnummern sind freier
 * Text und nicht eindeutig, ein Beleg aus einem anderen Monat darf die
 * Buchung deshalb nicht decken.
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

        if ($entries->isEmpty()) {
            return [];
        }

        // Systembuchungen haben keine Fremdbelege: die AfA-Buchung stammt aus
        // dem Anlagegut-Plan (`AV-<id>-<Jahr>`), die Gruppen-Entnahme aus der
        // Anlagegruppe (`GR-<id>`). Ihre Quelle — der AfA-Plan bzw. der
        // Gruppenstamm — ist der Nachweis; ein `EaDocument` entsteht dafür
        // bewusst nie. Ohne diese Ausnahme wäre jeder Monat mit AfA oder
        // Gruppen-Entnahme dauerhaft unvollständig und unsignierbar.
        $entries = $entries->reject(fn (EaEntry $entry): bool => $entry->kind_type === 'AfA'
            || str_starts_with($this->normalize($entry->receipt_no), EaAssetGroupService::RECEIPT_PREFIX))
            ->values();

        if ($entries->isEmpty()) {
            return [];
        }

        $receiptNumbers = $entries
            ->map(fn (EaEntry $entry): string => $this->normalize($entry->receipt_no))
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
        foreach ($entries as $entry) {
            $receiptNo = $this->normalize($entry->receipt_no);

            if ($receiptNo !== '' && isset($known[$receiptNo])) {
                continue;
            }

            $value = $receiptNo !== '' ? $receiptNo : (int) $entry->id;
            $missing[is_int($value) ? 'id:'.$value : 'receipt:'.$value] = $value;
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
