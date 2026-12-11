<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use Carbon\CarbonInterface;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Support\Collection;

/**
 * EAR · Berichtigung: alle steuerlich relevanten Änderungen eines Monats.
 *
 * Die Auswahl liest ausschließlich das brand-scoped Auditlog. Jede Zeile mit
 * einem der unten geführten Subject-/Aktionspaare zählt, sofern sie strikt nach
 * dem letzten wirksamen Nachweis liegt. Nachweis ist die signierte
 * Monatsbericht-PDF (`Monatsbericht-…`, Altname `Berichtigung-monthly-…`) oder
 * eine signierte Berichtigung (`Berichtigung-…`). Wird kein `signedAt` übergeben,
 * wird die Grenze aus diesen Dokumenten ermittelt; ein übergebener Wert bleibt
 * aus Gründen der Rückwärtskompatibilität erhalten, eine spätere signierte
 * Fassung gewinnt jedoch immer (D-136).
 *
 * Die Monatszuordnung folgt der Buchungswirkung, nicht dem Datum der Änderung:
 * `affected_months[]` hat Vorrang, dann `year`+`month`; bei Beleg-Positionen
 * ohne eigene Monatsangaben wird der Monat des Belegs (`subject_id`) benutzt.
 * Beträge bleiben ganze Cent und werden erst im PDF in deutschen Euro-Text
 * umgewandelt (V090: Mikrosekunden-Präzision an der Grenze).
 */
final class EaCorrectionAuditService
{
    /** @var array<string, array<string, string>> */
    private const ACTION_LABELS = [
        'ea_entry' => [
            'created' => 'Erstellt',
            'updated' => 'Geändert',
            'deleted' => 'Gelöscht',
            'invoice_correction_created' => 'Rechnung korrigiert',
            'leistungstausch_created' => 'Leistungstausch gebucht',
        ],
        'ea_document' => [
            'uploaded' => 'Beleg hochgeladen',
            'deleted' => 'Beleg gelöscht',
            'correction_created' => 'Berichtigung erstellt',
            'interne_ausgabe_created' => 'Interne Ausgabe erstellt',
            'positions_created' => 'Beleg positioniert',
            'position_deleted' => 'Belegposition gelöscht',
            'group_assigned' => 'Anlagegruppe zugeordnet',
            'group_detached' => 'Anlagegruppe getrennt',
        ],
        'ea_hour' => [
            'created' => 'Stunde erfasst',
        ],
        'ea_warehouse_entry' => [
            'created' => 'Wareneingang erfasst',
        ],
        'ea_travel_trip' => [
            'created' => 'Reise erfasst',
            'deleted' => 'Reise gelöscht',
            'document_link_changed' => 'Reisebeleg geändert',
        ],
        'ea_asset' => [
            'updated' => 'Anlagegut geändert',
            'booked_depreciation' => 'Abschreibung gebucht',
            'nutzungseinlage_beleg_created' => 'Beleg der Nutzungseinlage erstellt',
            'verzeichniswechsel_beleg_created' => 'Verzeichniswechsel-Beleg erstellt',
        ],
        'ea_asset_group' => [
            'group_created' => 'Anlagegruppe erstellt',
            'group_updated' => 'Anlagegruppe geändert',
            'group_deleted' => 'Anlagegruppe gelöscht',
            'group_asset_assigned' => 'Gut zugeordnet',
            'group_asset_unassigned' => 'Gut getrennt',
            'booked_depreciation' => 'Abschreibung gebucht',
        ],
    ];

    /**
     * Mit `afterLogId` ist die Audit-ID die strikte, monotoniche Grenze: alles
     * mit einer höheren ID zählt, unabhängig von `created_at`. Das ist nötig,
     * wenn PostgreSQL keine Mikrosekunden speichert und Nachweis und Folge-
     * änderung in derselben Sekunde liegen. Ohne ID bleibt die zeitliche Grenze
     * aus dem letzten wirksamen Nachweis bestehen (alte Aufrufer).
     *
     * @return list<array<string, mixed>>
     */
    public function changesAfterSignature(
        int $year,
        int $month,
        ?CarbonInterface $signedAt = null,
        ?int $afterLogId = null,
    ): array {
        $boundary = $this->proofBoundary($year, $month, $signedAt);
        if ($afterLogId === null && $boundary === null) {
            return [];
        }

        $rows = $this->auditQueryAfterBoundary($boundary, $afterLogId)->get();

        $documentIds = $rows
            ->where('subject_type', 'ea_document')
            ->pluck('subject_id')
            ->filter(static fn (mixed $id): bool => is_numeric($id))
            ->unique()
            ->all();
        /** @var Collection<int|string, EaDocument> $documents */
        $documents = EaDocument::forCurrentBrand()->whereIn('id', $documentIds)->get()->keyBy('id');

        $changes = [];

        foreach ($rows as $log) {
            $payload = is_array($log->payload) ? $log->payload : [];

            if (! $this->belongsToMonth($payload, (string) $log->subject_type, (int) $log->subject_id, $year, $month, $documents)) {
                continue;
            }

            $changes[] = $this->changeRow($log, $payload);
        }

        return $changes;
    }

    /**
     * Existenzprüfung wie `changesAfterSignature()`, ohne alle Zeilen zu
     * materialisieren: die Abfrage läuft lazy in kleinen Blöcken und
     * bricht bei der ersten Zeile ab, die zum Monat gehört. Für die
     * Berichtigungs-Bereitschaft je Monat (`GET /ea/documents`), wo nur
     * „gibt es eine Änderung" zählt — die vollständige Liste entsteht
     * erst im Schreibpfad. Grenzen und Monatszuordnung sind dieselben.
     */
    public function hasChangesAfterSignature(
        int $year,
        int $month,
        ?CarbonInterface $signedAt = null,
        ?int $afterLogId = null,
    ): bool {
        $boundary = $this->proofBoundary($year, $month, $signedAt);
        if ($afterLogId === null && $boundary === null) {
            return false;
        }

        /** @var Collection<int|string, EaDocument> $documents */
        $documents = new Collection;

        foreach ($this->auditQueryAfterBoundary($boundary, $afterLogId)->lazy(100) as $log) {
            $payload = is_array($log->payload) ? $log->payload : [];

            if ((string) $log->subject_type === 'ea_document' && ! $documents->has($log->subject_id)) {
                $document = EaDocument::forCurrentBrand()->find($log->subject_id);
                if ($document instanceof EaDocument) {
                    $documents->put($log->subject_id, $document);
                }
            }

            if ($this->belongsToMonth($payload, (string) $log->subject_type, (int) $log->subject_id, $year, $month, $documents)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Die gemeinsame Audit-Abfrage beider Blickwinkel (Liste und
     * Existenz): brand-scoped, strikte Grenze, geführte Subject-/Aktions-
     * paare, chronologisch.
     */
    private function auditQueryAfterBoundary(?CarbonInterface $boundary, ?int $afterLogId): Builder
    {
        $query = EaAuditLog::forCurrentBrand();
        if ($afterLogId !== null) {
            // Strikte ID-Grenze: eine in derselben Sekunde geschriebene Zeile
            // darf nicht durch die Sekundenauflösung von `created_at` verloren
            // gehen. Die Zeitbedingung wird bewusst nicht zusätzlich gesetzt.
            $query->where('id', '>', $afterLogId);
        } else {
            // `created_at` und `signed_at` speichern Mikrosekunden (V090). Der
            // Query-Builder formatiert DateTime-Bindings nur sekundengenau,
            // darum wird die Grenze als `Y-m-d H:i:s.u`-String gebunden; `>`
            // bleibt strikt.
            $query->where('created_at', '>', $boundary?->format('Y-m-d H:i:s.u'));
        }

        return $query
            ->where(static function (Builder $query): void {
                foreach (self::ACTION_LABELS as $subjectType => $actions) {
                    $query->orWhere(static function (Builder $inner) use ($subjectType, $actions): void {
                        $inner->where('subject_type', $subjectType)
                            ->whereIn('action', array_keys($actions));
                    });
                }
            })
            ->orderBy('created_at')
            ->orderBy('id');
    }

    /**
     * Letzter wirksamer Nachweis des Monats: signierte Monats-PDF (auch der
     * Altname) oder eine später signierte Berichtigung. Ein explizit übergebener
     * Wert bleibt als untere Grenze erhalten, damit alte Aufrufer unverändert
     * funktionieren; eine echte spätere Signatur setzt sich immer durch.
     */
    private function proofBoundary(int $year, int $month, ?CarbonInterface $signedAt): ?CarbonInterface
    {
        $proof = EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->where('month', $month)
            ->whereNotNull('signed_storage_path')
            ->whereNotNull('signed_at')
            ->whereIn('original_name', [
                sprintf('Monatsbericht-%d-%02d.pdf', $year, $month),
                sprintf('Berichtigung-monthly-%d-%02d.pdf', $year, $month),
                sprintf('Berichtigung-%d-%02d.pdf', $year, $month),
            ])
            ->orderByDesc('signed_at')
            ->first();

        $proofAt = $proof?->signed_at;

        if ($proofAt === null) {
            return $signedAt;
        }

        if ($signedAt === null || $proofAt->greaterThan($signedAt)) {
            return $proofAt;
        }

        return $signedAt;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  Collection<int|string, EaDocument>  $documents
     */
    private function belongsToMonth(
        array $payload,
        string $subjectType,
        int $subjectId,
        int $year,
        int $month,
        Collection $documents,
    ): bool {
        $affected = $this->affectedMonths($payload);

        foreach ($affected as [$affectedYear, $affectedMonth]) {
            if ($affectedYear === $year && $affectedMonth === $month) {
                return true;
            }
        }

        // Ein vorhandenes `affected_months` ist abschließend: eine Änderung
        // fällt nicht zusätzlich in den zufällig gesetzten `year`/`month`.
        if (is_array($payload['affected_months'] ?? null)) {
            return false;
        }

        $payloadYear = (int) ($payload['year'] ?? 0);
        $payloadMonth = (int) ($payload['month'] ?? 0);

        if ($payloadYear !== 0 && $payloadMonth !== 0) {
            return $payloadYear === $year && $payloadMonth === $month;
        }

        // Beleg-Positionen und Gruppenzuordnungen tragen kein eigenes Datum;
        // der Beleg des `subject_id` bestimmt den Buchungsmonat.
        if ($subjectType === 'ea_document') {
            $document = $documents->get($subjectId);

            if ($document instanceof EaDocument) {
                return (int) $document->year === $year && (int) $document->month === $month;
            }
        }

        return false;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return list<array{0: int, 1: int}>
     */
    private function affectedMonths(array $payload): array
    {
        $raw = $payload['affected_months'] ?? null;
        if (! is_array($raw)) {
            return [];
        }

        $fallbackYear = (int) ($payload['year'] ?? 0);
        $months = [];

        foreach ($raw as $item) {
            $itemYear = $fallbackYear;
            $itemMonth = 0;

            if (is_array($item)) {
                $itemYear = (int) ($item['year'] ?? 0);
                $itemMonth = (int) ($item['month'] ?? 0);
            } elseif (is_int($item)) {
                $itemMonth = $item;
            } elseif (is_string($item) && preg_match('/^(\d{4})-(\d{1,2})$/', trim($item), $matches) === 1) {
                $itemYear = (int) $matches[1];
                $itemMonth = (int) $matches[2];
            }

            if ($itemYear > 0 && $itemMonth >= 1 && $itemMonth <= 12) {
                $months[] = [$itemYear, $itemMonth];
            }
        }

        return $months;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @return array<string, mixed>
     */
    private function changeRow(EaAuditLog $log, array $payload): array
    {
        $action = (string) $log->action;
        $subjectType = (string) $log->subject_type;
        $actionLabel = self::ACTION_LABELS[$subjectType][$action]
            ?? match ($action) {
                'created' => 'Erstellt',
                'updated' => 'Geändert',
                'deleted' => 'Gelöscht',
                default => $action,
            };

        $direction = (string) ($payload['direction'] ?? '');
        $share = $this->businessShareText($payload);
        $receiptNo = $this->firstTrimmed($payload, ['receipt_no', 'invoice_number', 'nutzungseinlage_beleg_no', 'beleg_no']);

        return [
            'created_at' => $log->created_at?->format('d.m.Y H:i') ?? '',
            'action' => $action,
            'action_label' => $actionLabel,
            'receipt_no' => $receiptNo,
            'direction' => $direction,
            'direction_label' => $direction !== ''
                ? match ($direction) {
                    'income' => 'Einnahme',
                    'expense' => 'Ausgabe',
                    default => '',
                }
                : ($this->hasShareChange($payload) ? 'Anteilsänderung' : ''),
            'amount_cents' => $this->amountCents($payload, $action),
            'business_share' => $share,
            'description' => $this->description($payload, $actionLabel, $share),
        ];
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function hasShareChange(array $payload): bool
    {
        $previous = $this->firstInt($payload, ['previous_business_share', 'old_business_share']);
        $new = $this->firstInt($payload, ['new_business_share', 'new_share', 'business_share']);

        return $previous !== null && $new !== null && $previous !== $new;
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function businessShareText(array $payload): ?string
    {
        $previous = $this->firstInt($payload, ['previous_business_share', 'old_business_share']);
        $new = $this->firstInt($payload, ['new_business_share', 'new_share', 'business_share']);

        if ($previous !== null && $new !== null && $previous !== $new) {
            return sprintf('von %d %% auf %d %%', $previous, $new);
        }

        if ($new !== null) {
            return sprintf('%d %%', $new);
        }

        $income = $this->firstInt($payload, ['income_business_share']);
        $expense = $this->firstInt($payload, ['expense_business_share']);

        if ($income !== null && $expense !== null) {
            return sprintf('Einnahme %d %%, Ausgabe %d %%', $income, $expense);
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  list<string>  $keys
     */
    private function firstTrimmed(array $payload, array $keys): string
    {
        foreach ($keys as $key) {
            if (isset($payload[$key]) && is_scalar($payload[$key])) {
                $value = trim((string) $payload[$key]);
                if ($value !== '') {
                    return $value;
                }
            }
        }

        return '';
    }

    /**
     * @param  array<string, mixed>  $payload
     * @param  list<string>  $keys
     */
    private function firstInt(array $payload, array $keys): ?int
    {
        foreach ($keys as $key) {
            if (array_key_exists($key, $payload) && $payload[$key] !== null && is_numeric($payload[$key])) {
                return (int) $payload[$key];
            }
        }

        return null;
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function amountCents(array $payload, string $action): int
    {
        $amount = $this->firstInt($payload, [
            'amount_cents',
            'amount_delta_cents',
            'delta_cents',
            'business_amount_cents',
            'nutzungseinlage_beleg_cents',
            'expense_amount_cents',
            'total_cents',
            'business_cents',
        ]);

        if ($amount !== null) {
            return $amount;
        }

        // Die Rechnungskorrektur bucht den Erstattungsbetrag als negative
        // Einnahme; der Audit trägt den positiven Erstattungsbetrag.
        if ($action === 'invoice_correction_created') {
            $refund = $this->firstInt($payload, ['refund_cents']);

            return $refund === null ? 0 : -$refund;
        }

        return 0;
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function description(array $payload, string $actionLabel, ?string $share): string
    {
        $description = trim((string) ($payload['description'] ?? ''));
        if ($description !== '') {
            return $description;
        }

        $parts = [$actionLabel];

        if ($share !== null) {
            $parts[] = 'Betriebsanteil '.$share;
        }

        return implode(' – ', $parts);
    }
}
