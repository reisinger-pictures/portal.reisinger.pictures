<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;

/**
 * EAR · OCR-Analyse eines Belegs: ausführen, brand-scoped speichern und
 * denselben Datensatz zu einer erneuten Prüfung fortschreiben (Portal #183).
 *
 * Die Analyse ist beratend: sie schreibt keine Buchung, keinen Audit-Eintrag
 * und keine Entwurfswerte. Genau eine Zeile gehört zu einem Beleg; ein zweiter
 * Lauf aktualisiert sie, statt eine zweite anzulegen.
 *
 * Fehler sind typisiert (`reason_code`) statt leer: `raster` (verschlüsselt,
 * beschädigt, poppler fehlt), `too_large` (Raster über der Obergrenze),
 * `environment` (Tesseract fehlt), `no_text` (Text erkannt, aber leer) und
 * `mime` (kein Bild/PDF). Der Beleg bleibt in jedem Fall gespeichert.
 */
final class EaDocumentOcrService
{
    /** Deutsche Begründungen je typisiertem Grund; die UI zeigt sie unverändert. */
    private const REASONS = [
        'raster' => 'Für diesen PDF-Beleg ist kein OCR-Text verfügbar: das Dokument ist verschlüsselt oder beschädigt, oder die PDF-Verarbeitung fehlt in dieser Umgebung.',
        'too_large' => 'Das gerasterte Belegbild ist zu groß für OCR. Bitte prüfen Sie den Beleg manuell.',
        'environment' => 'OCR ist in dieser Umgebung nicht verfügbar.',
        'no_text' => 'Der Beleg enthält keinen erkennbaren Text. Die Hinweise bleiben beratend — bitte prüfen Sie den Beleg manuell.',
        'mime' => 'OCR ist nur für Bildbelege (PNG/JPEG) und PDF-Belege verfügbar.',
    ];

    public function __construct(
        private readonly EaReceiptOcrService $ocr,
        private readonly BoundFileEncryption $encryption,
    ) {}

    /**
     * Führt die Prüfung aus und schreibt die eine Analysezeile des Belegs fort.
     *
     * @param  int|null  $expectedAmountCents  Betrag des Entwurfs in ganzen Cent
     * @param  string|null  $expectedDate  Datum des Entwurfs als `Y-m-d`
     * @param  string|null  $draftKind  Auslöser, z. B. `sv` für die SV-Abbuchung
     */
    public function analyse(
        EaDocument $document,
        ?int $expectedAmountCents = null,
        ?string $expectedDate = null,
        ?string $draftKind = null,
    ): EaDocumentOcrAnalysis {
        $brand = BrandRegistry::currentId();
        $bytes = $this->encryption->read($document->storage_path, $brand, (string) $document->id);
        $extracted = $this->extract($document, $bytes);

        $analysis = $extracted['text'] === null
            ? [
                'status' => EaDocumentOcrAnalysis::STATUS_UNSUPPORTED,
                'reason_code' => $extracted['failure'] ?? 'no_text',
                'reason' => self::REASONS[$extracted['failure'] ?? 'no_text'] ?? self::REASONS['no_text'],
                'date' => null,
                'external_receipt_no' => null,
                'amount_cents' => null,
                'candidates' => [],
            ]
            : $this->ocr->analysis($extracted['text'], $expectedAmountCents, $expectedDate);

        return EaDocumentOcrAnalysis::updateOrCreate(
            [
                'brand' => $brand,
                'ea_document_id' => $document->id,
            ],
            [
                'draft_kind' => $draftKind,
                'status' => $analysis['status'],
                'reason_code' => $analysis['reason_code'] ?? null,
                'reason' => $analysis['reason'] ?? null,
                'text' => $extracted['text'],
                'external_receipt_no' => $analysis['external_receipt_no'],
                'document_date' => $analysis['date'],
                'amount_cents' => $analysis['amount_cents'],
                'expected_amount_cents' => $expectedAmountCents,
                'expected_date' => $expectedDate,
                'candidates' => $analysis['candidates'],
                'checked_at' => now(),
            ],
        );
    }

    /**
     * @return array{text: string|null, failure: string|null}
     */
    private function extract(EaDocument $document, string $bytes): array
    {
        if ($document->mime_type === 'application/pdf') {
            return $this->ocr->inspectPdf($bytes);
        }

        if (in_array($document->mime_type, ['image/png', 'image/jpeg'], true)) {
            return $this->ocr->inspectImage($bytes);
        }

        return ['text' => null, 'failure' => 'mime'];
    }

    /**
     * Einheitliche API-Form der gespeicherten Analyse. `external_receipt_no` ist
     * nie die eigene `receipt_no`; sie wird nur als Hinweis angezeigt.
     *
     * #187: Die **Liste** liefert den erkannten Text nicht mit — sie rendert nur
     * Badge und Kennzahlen. Detail- und Upload-Antworten bleiben unverändert und
     * enthalten ihn, damit die SV-Prüfung ihn anzeigen kann.
     *
     * @return array<string, mixed>|null
     */
    public function serializeDocument(EaDocument $document, bool $includeText = true): ?array
    {
        return $document->ocrAnalysis === null
            ? null
            : $this->serialize($document->ocrAnalysis, $includeText);
    }

    /**
     * @return array<string, mixed>
     */
    public function serialize(EaDocumentOcrAnalysis $analysis, bool $includeText = true): array
    {
        $payload = [
            'status' => $analysis->status,
            'reason_code' => $analysis->reason_code,
            'reason' => $analysis->reason,
        ];

        if ($includeText) {
            $payload['text'] = $analysis->text;
        }

        return [
            ...$payload,
            'external_receipt_no' => $analysis->external_receipt_no,
            'date' => $analysis->document_date?->format('Y-m-d'),
            'amount_cents' => $analysis->amount_cents,
            'expected_amount_cents' => $analysis->expected_amount_cents,
            'expected_date' => $analysis->expected_date?->format('Y-m-d'),
            'candidates' => $analysis->candidates ?? [],
            'checked_at' => $analysis->checked_at?->toIso8601String(),
        ];
    }
}
