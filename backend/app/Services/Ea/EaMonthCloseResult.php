<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaMonthlyReport;
use LogicException;

/**
 * EAR · Ergebnis des gemeinsamen Monatsabschlusses (Issue #320).
 *
 * Die Antworten beider Endpunkte werden aus diesem einen Ergebnis gebaut:
 * erfolgreich (neu geschlossen oder bereits geschlossen) oder blockiert mit
 * dem maschinenlesbaren Grund und der deutschen Begründung. Ein blockierter
 * Abschluss ändert weder Status noch Audit — der gespeicherte Nachweis bleibt.
 */
final readonly class EaMonthCloseResult
{
    public const BLOCK_SIGNED_PDF = 'signed_pdf';

    public const BLOCK_CHECKS = 'checks';

    public const BLOCK_MISSING_RECEIPTS = 'missing_receipts';

    /** D-136: der gespeicherte Nachweis ist älter als die letzte Änderung. */
    public const BLOCK_STALE_PROOF = 'stale_proof';

    /**
     * @param  list<array{code: string, ok: bool, message: string, hint: string}>  $failedChecks
     * @param  list<string|int>  $missingReceipts
     */
    private function __construct(
        public bool $closed,
        public ?string $blocked,
        public ?string $message,
        public ?string $error,
        public array $failedChecks,
        public array $missingReceipts,
        public ?EaMonthlyReport $report,
    ) {}

    public static function closed(EaMonthlyReport $report): self
    {
        return new self(true, null, null, null, [], [], $report);
    }

    /** Ein bereits geschlossener Monat behält seinen Abschlusszeitpunkt. */
    public static function alreadyClosed(EaMonthlyReport $report): self
    {
        return new self(true, null, null, null, [], [], $report);
    }

    public static function blockedSignedPdf(int $year, int $month): self
    {
        return new self(
            false,
            self::BLOCK_SIGNED_PDF,
            sprintf(
                'Der Monat %02d/%d kann erst abgeschlossen werden, wenn die signierte PDF-Fassung hochgeladen ist. Erzeugen Sie den Monatsbericht als PDF, lassen Sie ihn extern signieren und laden Sie die signierte Fassung wieder hoch.',
                $month,
                $year,
            ),
            'Ohne signierte PDF-Fassung ist kein Monatsabschluss möglich.',
            [],
            [],
            null,
        );
    }

    /**
     * D-136: der alte Nachweis schließt einen dirty gewordenen Monat nicht
     * mehr. Die deutsche Meldung nennt den Ausweg ausdrücklich.
     */
    public static function blockedStaleProof(int $year, int $month): self
    {
        return new self(
            false,
            self::BLOCK_STALE_PROOF,
            sprintf(
                'Der Monat %02d/%d wurde nach der Signatur geändert. Die bisherige PDF ist kein wirksamer Nachweis mehr. Bitte erzeugen Sie eine Berichtigung mit allen Änderungen seit der Signatur, signieren Sie sie extern und laden Sie die signierte Berichtigung hoch.',
                $month,
                $year,
            ),
            'Der gespeicherte Nachweis ist veraltet; eine signierte Berichtigung ist erforderlich.',
            [],
            [],
            null,
        );
    }

    /**
     * @param  list<array{code: string, ok: bool, message: string, hint: string}>  $failed
     */
    public static function blockedChecks(int $year, int $month, array $failed): self
    {
        $codes = array_values(array_map(
            static fn (array $check): string => (string) $check['code'],
            $failed,
        ));
        $count = count($failed);

        return new self(
            false,
            self::BLOCK_CHECKS,
            sprintf(
                'Der Monat %02d/%d ist noch nicht abschließbar: %d Prüfung(en) sind offen (%s). Bitte die betroffenen Zeilen korrigieren und erneut abschließen.',
                $month,
                $year,
                $count,
                implode(', ', $codes),
            ),
            sprintf('Offene Prüfungen blockieren den Monatsabschluss: %s.', implode(', ', $codes)),
            $failed,
            [],
            null,
        );
    }

    /**
     * @param  list<string|int>  $missing
     */
    public static function blockedReceipts(int $year, int $month, array $missing): self
    {
        $count = count($missing);

        return new self(
            false,
            self::BLOCK_MISSING_RECEIPTS,
            sprintf(
                'Der Monat %02d/%d ist unvollständig: %d Beleg(e) fehlen. Bitte ergänze die fehlenden Belege — auch eine selbst erstellte interne Ausgabe zählt — vor dem Abschluss.',
                $month,
                $year,
                $count,
            ),
            sprintf('Unvollständige Beleglage: %d Beleg(e) ohne Dokument.', $count),
            [],
            $missing,
            null,
        );
    }

    public function count(): int
    {
        return $this->blocked === self::BLOCK_CHECKS
            ? count($this->failedChecks)
            : count($this->missingReceipts);
    }

    /**
     * @return array<string, mixed>
     */
    public function reportPayload(): array
    {
        if ($this->report === null) {
            return ['status' => 'open', 'closed_at' => null];
        }

        return [
            'id' => (int) $this->report->id,
            'year' => (int) $this->report->year,
            'month' => (int) $this->report->month,
            'status' => $this->report->status,
            'note' => $this->report->note,
            'closed_at' => $this->report->closed_at?->toIso8601String(),
        ];
    }

    public function report(): EaMonthlyReport
    {
        return $this->report ?? throw new LogicException('A successful month close always has a report.');
    }
}
