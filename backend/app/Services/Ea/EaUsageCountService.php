<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAsset;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;

/**
 * EAR · EUE-029: Verwendungszähler je Art.
 *
 * Das Artefakt zählt eine Ausgaben-Art in allen drei Ausgaben-Journalen:
 * A (Buchungen), AV (Anlagenverzeichnis) und WEB (Wareneingang). Einnahmen
 * stammen ausschließlich aus dem E-Journal. Jede Abfrage ist brand-scoped;
 * leere oder fehlende Artangaben erzeugen keinen Zähleintrag.
 */
class EaUsageCountService
{
    /**
     * @return array{expense: array<string, int>, income: array<string, int>}
     */
    public function counts(): array
    {
        $counts = ['expense' => [], 'income' => []];

        // A: echte Buchungen des Journals; die Art ist `kind_type`.
        foreach (EaEntry::forCurrentBrand()
            ->whereIn('direction', ['expense', 'income'])
            ->selectRaw('direction, kind_type, COUNT(*) as usage_count')
            ->groupBy('direction', 'kind_type')
            ->get() as $row) {
            $direction = $row->direction === 'income' ? 'income' : 'expense';
            $this->add($counts[$direction], (string) $row->kind_type, (int) $row->usage_count);
        }

        // AV: die Art steht am Anlagegut, nicht an der AfA-Buchung (deren Art
        // „AfA" ist). Das Anlagenverzeichnis ist ein eigenes Journal.
        foreach (EaAsset::forCurrentBrand()
            ->whereNotNull('category')
            ->selectRaw('category, COUNT(*) as usage_count')
            ->groupBy('category')
            ->get() as $row) {
            $this->add($counts['expense'], (string) $row->category, (int) $row->usage_count);
        }

        // WEB: der Wareneingang wird nicht in die Buchungen gemischt (D-83b),
        // seine Art steht in `expense_kind`.
        foreach (EaWarehouseEntry::forCurrentBrand()
            ->whereNotNull('expense_kind')
            ->selectRaw('expense_kind, COUNT(*) as usage_count')
            ->groupBy('expense_kind')
            ->get() as $row) {
            $this->add($counts['expense'], (string) $row->expense_kind, (int) $row->usage_count);
        }

        return $counts;
    }

    /**
     * @param  array<string, int>  $target
     */
    private function add(array &$target, string $kind, int $count): void
    {
        $kind = trim($kind);

        if ($kind === '') {
            return;
        }

        $target[$kind] = ($target[$kind] ?? 0) + $count;
    }
}
