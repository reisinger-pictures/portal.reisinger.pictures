<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAuditLog;
use Carbon\CarbonInterface;

/**
 * EAR · Änderungen an Buchungen eines bereits signierten Monats.
 *
 * Die Berichtigung liest ausschließlich das Auditlog: jede Zeile mit
 * `subject_type = ea_entry`, einer der drei Schreibaktionen und einem Payload
 * für den betroffenen Monat zählt, sofern sie strikt nach `signed_at` der
 * signierten Monatsbericht-PDF liegt (Mikrosekunden-Präzision, V090). Alle
 * Abfragen sind brand-scoped; Beträge bleiben
 * ganze Cent und werden erst im PDF in deutsches Euro-Text umgewandelt.
 */
final class EaCorrectionAuditService
{
    /** @var list<string> */
    private const ACTIONS = ['created', 'updated', 'deleted'];

    /**
     * @return list<array<string, mixed>>
     */
    public function changesAfterSignature(int $year, int $month, CarbonInterface $signedAt): array
    {
        // `created_at` und `signed_at` speichern Mikrosekunden (V090). Der
        // Query-Builder formatiert DateTime-Bindings nur sekundengenau, darum
        // wird die Grenze als `Y-m-d H:i:s.u`-String gebunden; `>` bleibt strikt.
        $rows = EaAuditLog::forCurrentBrand()
            ->where('subject_type', 'ea_entry')
            ->whereIn('action', self::ACTIONS)
            ->where('created_at', '>', $signedAt->format('Y-m-d H:i:s.u'))
            ->orderBy('created_at')
            ->orderBy('id')
            ->get();

        $changes = [];

        foreach ($rows as $log) {
            $payload = is_array($log->payload) ? $log->payload : [];

            if ((int) ($payload['year'] ?? 0) !== $year || (int) ($payload['month'] ?? 0) !== $month) {
                continue;
            }

            $direction = (string) ($payload['direction'] ?? '');
            $description = trim((string) ($payload['description'] ?? ''));

            $changes[] = [
                'created_at' => $log->created_at?->format('d.m.Y H:i') ?? '',
                'action' => (string) $log->action,
                'action_label' => match ($log->action) {
                    'created' => 'Erstellt',
                    'updated' => 'Geändert',
                    'deleted' => 'Gelöscht',
                    default => (string) $log->action,
                },
                'receipt_no' => trim((string) ($payload['receipt_no'] ?? '')),
                'direction' => $direction,
                'direction_label' => match ($direction) {
                    'income' => 'Einnahme',
                    'expense' => 'Ausgabe',
                    default => '',
                },
                'amount_cents' => (int) ($payload['amount_cents'] ?? 0),
                'business_share' => isset($payload['business_share']) ? (int) $payload['business_share'] : null,
                'description' => $description,
            ];
        }

        return $changes;
    }
}
