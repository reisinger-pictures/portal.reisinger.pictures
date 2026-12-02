<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;

/**
 * EAR · Belegverzeichnis für den Monatsbericht (#269).
 *
 * Nur Metadaten der Belege des gewählten Monats — keine Dateiinhalte, kein
 * Statuswechsel und keine Schreibzugriffe. Die Abfrage ist brand-scoped; die
 * Sortierung ist deterministisch nach Belegnummer, dann Dateiname.
 */
final class EaReceiptDirectoryService
{
    /**
     * @return list<array{receipt_no: string, original_name: string}>
     */
    public function forMonth(int $year, int $month): array
    {
        return EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->get(['receipt_no', 'original_name'])
            ->filter(static fn (EaDocument $document): bool => trim((string) $document->receipt_no) !== '')
            ->sort(static function (EaDocument $left, EaDocument $right): int {
                $byNumber = strcmp(trim((string) $left->receipt_no), trim((string) $right->receipt_no));

                return $byNumber !== 0
                    ? $byNumber
                    : strcmp((string) $left->original_name, (string) $right->original_name);
            })
            ->map(static fn (EaDocument $document): array => [
                'receipt_no' => trim((string) $document->receipt_no),
                'original_name' => (string) $document->original_name,
            ])
            ->values()
            ->all();
    }
}
