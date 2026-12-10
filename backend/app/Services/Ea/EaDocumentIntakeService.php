<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Http\Controllers\Ea\EaDocumentController;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Models\EaEntry;
use App\Rules\NotFutureDate;
use App\Support\BrandRegistry;
use App\Support\PersistedMoney;
use Carbon\Carbon;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Http\UploadedFile;
use InvalidArgumentException;

/**
 * EAR · Einstufung und Übernahme eines einzelnen hochgeladenen Dokuments (D-132).
 *
 * `classify()` ist strikt nebenwirkungsfrei: kein Beleg, keine Buchung, keine
 * OCR-Zeile und keine Zählerzeile. Nur `takeover()` schreibt — und auch dort
 * erst nach einer erneuten, serverseitigen Einstufung. Ein Angebots-JWT ist
 * kein Rechnungsmarker; ein signiertes Berichtigungs-PDF ist kein
 * Buchungsbeleg. Beides fail closed.
 *
 * #398: Eine signierte Standard-Monats-PDF **ohne** Marker wird als
 * `signed_monthly` erkannt (Dateiname + Text-Zeitraum, CMS-Signatur und
 * Volltextbindung wie in `EaDocumentController::storeSignedMonthly()`).
 * Der Upload selbst läuft weiter über diesen Endpunkt und erzeugt nur ein
 * Dokument — nie eine Buchung. Der Client entscheidet; der Server prüft
 * bei diesem Upload alles erneut.
 */
final class EaDocumentIntakeService
{
    private const SIGNED_TYPE = 'ea_correction';

    /** @var list<string> */
    private const SIGNED_KINDS = ['monthly', 'interne_ausgabe', 'assets', 'annual', 'berichtigung'];

    /** @var list<string> */
    private const NON_INVOICE_PREFIXES = ['A-', 'L-'];

    /**
     * #403: OCR-Textähnlichkeit ab diesem Anteil (Entscheidung Owner 2026-12-10,
     * strenger als der 0,8-Vorschlag). Anteil = Jaccard über normalisierte Tokenmengen.
     */
    private const TEXT_SIMILARITY_THRESHOLD = 0.9;

    /** @var array<string, int> */
    private const SIMILARITY_PRIORITY = [
        'exact' => 0,
        'very_likely' => 1,
        'similar' => 2,
        'weak' => 3,
    ];

    /**
     * #431 (4): Chunk-Größe für den Duplikat-Abgleich. Der gesamte
     * Marken-Korpus wird weiterhin durchsucht (kein Vergleichsfenster);
     * begrenzt ist die gleichzeitig hydratisierte Dokument-/OCR-Menge je
     * Chunk. Die Trefferliste selbst bleibt wie bisher vollständig.
     */
    private const SIMILARITY_CHUNK_SIZE = 100;

    /**
     * #431 (4) Performance: Treffer-Belegnummern werden in festen Gruppen
     * gebunden nachgeladen — nie als eine unbegrenzte Parameterliste.
     */
    private const HIT_RECEIPT_GROUP_SIZE = 500;

    public function __construct(
        private readonly EaInvoiceMarkerService $markers,
        private readonly EaPdfFingerprintService $fingerprints,
        private readonly EaReceiptOcrService $ocr,
        private readonly EaPdfTextService $pdfText,
        private readonly EaPdfSignatureService $signatures,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
        private readonly EaMonthLockService $locks = new EaMonthLockService,
    ) {}

    /**
     * Entscheidung für eine Datei, ohne jeden Schreibzugriff.
     *
     * @return array<string, mixed>
     */
    public function classify(UploadedFile $file): array
    {
        $bytes = $file->getContent();
        $brand = BrandRegistry::currentId();

        $payload = $this->markers->extractForBrand($bytes, $brand);
        if ($payload !== null && $this->isBookableInvoice($payload)) {
            return [
                'kind' => 'manual_invoice',
                'invoice_number' => $payload['invoice_number'],
                'date' => $payload['date'],
                'amount_cents' => $payload['amount_cents'],
                'brand' => $payload['brand'],
            ];
        }

        if (preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $bytes) === 1) {
            $reason = $this->markerReason($bytes, $brand, $payload);

            return [
                ...$this->preview($file, $bytes, false),
                'reason' => $reason['reason'],
                'reason_code' => $reason['reason_code'],
            ];
        }

        $preMarkerBytes = $this->fingerprints->preMarkerBytes($bytes);
        $fingerprint = $this->fingerprints->extract($bytes);

        if ($preMarkerBytes !== null && $fingerprint !== null && $this->isSignedCorrection($fingerprint, $brand)) {
            return [
                'kind' => 'signed_document',
                'reason' => 'fremder Beleg: Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.',
                'fingerprint' => [
                    'kind' => (string) $fingerprint['kind'],
                    'year' => (int) $fingerprint['year'],
                    'month' => $fingerprint['month'] === null ? null : (int) $fingerprint['month'],
                    'sha256' => (string) $fingerprint['sha256'],
                    'pre_marker_sha256' => hash('sha256', $preMarkerBytes),
                ],
            ];
        }

        // #398: die signierte Standard-Monats-PDF ohne Marker ist der einzige
        // Nicht-Marker-Fall mit Voll-Auto; alles andere bleibt Vorschau.
        $signedMonthly = $this->signedMonthlyDecision($file, $bytes);

        if ($signedMonthly !== null) {
            return $signedMonthly;
        }

        $preview = $this->preview($file, $bytes);

        // Ein vorhandener, aber nicht passender Beleg-Marker ist kein
        // unbekannter Upload: die Diagnose bleibt auch ohne Buchung sichtbar.
        if ($fingerprint !== null) {
            $preview['reason'] = 'fremder Beleg: Der Beleg-Marker gehört nicht zu dieser Marke oder trägt unbekannte Angaben.';
        }

        return $preview;
    }

    /**
     * #398: Erkennung der signierten Standard-Monats-PDF ohne Marker.
     *
     * Kriterien sind ausschließlich die bestehenden des eigenständigen
     * Monats-Uploads (`EaDocumentController::storeSignedMonthly()`):
     * der Zeitraum steht eindeutig im PDF-Text
     * ({@see EaPdfTextService::monthlyReportPeriod()}), ein kanonischer
     * Dateiname `Monatsbericht-<Jahr>-<MM>` muss – falls vorhanden –
     * denselben Zeitraum nennen, die CMS-Signatur besteht
     * {@see EaPdfSignatureService::verifyStandalone()} und der
     * normalisierte Volltext gleicht dem aktuellen Monatsbericht der
     * laufenden Marke. Jede Abweichung ergibt `null` und damit die
     * normale Vorschau — es wird nie geraten.
     *
     * @return array<string, mixed>|null
     */
    private function signedMonthlyDecision(UploadedFile $file, string $bytes): ?array
    {
        if ($file->getMimeType() !== 'application/pdf' || ! str_starts_with($bytes, '%PDF-')) {
            return null;
        }

        $period = $this->pdfText->monthlyReportPeriod($bytes);

        if ($period === null) {
            return null;
        }

        $filenamePeriods = $this->monthlyFilenamePeriods($file->getClientOriginalName());

        if (count($filenamePeriods) > 1
            || ($filenamePeriods !== [] && $filenamePeriods[0] !== $period)) {
            return null;
        }

        if (! $this->signatures->verifyStandalone($bytes)) {
            return null;
        }

        if (! $this->pdfText->matchesCurrentReport($bytes, $period['year'], $period['month'])) {
            return null;
        }

        return [
            'kind' => 'signed_monthly',
            'year' => $period['year'],
            'month' => $period['month'],
            'document_name' => sprintf('Monatsbericht-%d-%02d.pdf', $period['year'], $period['month']),
            'similar_documents' => $this->similarDocumentsForSignedMonthly($file, $bytes, $period),
        ];
    }

    /**
     * Alle kanonischen Monatsbericht-Zeiträume im Dateinamen, eindeutig.
     *
     * @return list<array{year: int, month: int}>
     */
    private function monthlyFilenamePeriods(string $filename): array
    {
        if (preg_match_all('/Monatsbericht-(\d{4})-(\d{1,2})(?!\d)/i', $filename, $matches) === false) {
            return [];
        }

        $periods = [];

        foreach ($matches[1] as $index => $year) {
            $period = ['year' => (int) $year, 'month' => (int) $matches[2][$index]];
            $periods[$period['year'].'-'.$period['month']] = $period;
        }

        return array_values($periods);
    }

    /**
     * #398/#403: ähnliche bestehende Belege zur Gegenüberstellung — dieselbe
     * brand-scoped Berechnung wie in der Vorschau (#403): SHA-256 aus den
     * Bytes, Dateiname/Größe aus der Datei und Betrag/Belegnummer/Datum
     * sowie Texttoken aus der nur-lesenden OCR-Einsicht (`inspect()`), die
     * `preview()` für seine Vorschläge nutzt. Rein lesend: Duplikate werden
     * **nicht** automatisch zusammengeführt oder verworfen; der Client
     * interponiert die Duplikat-Vorschau, bevor irgendein Auto-Upload
     * startet. Solange die Liste leer ist, läuft der #398-Auto-Upload weiter.
     *
     * @param  array{year: int, month: int}  $period
     * @return list<array<string, mixed>>
     */
    private function similarDocumentsForSignedMonthly(UploadedFile $file, string $bytes, array $period): array
    {
        $inspected = $this->inspect($file, $bytes);

        return $this->similarDocuments($file, $bytes, $inspected['text'], $inspected['suggestions']);
    }

    /**
     * Rechnungservnahme: führt die Einstufung erneut aus und vertraut keinem
     * clientseitigen Ergebnis.
     *
     * @return array<string, mixed>
     */
    public function takeover(UploadedFile $file): array
    {
        $decision = $this->classify($file);

        if ($decision['kind'] !== 'manual_invoice') {
            throw new InvalidArgumentException(
                is_string($decision['reason'] ?? null)
                    ? $decision['reason']
                    : 'Diese Datei ist keine übernehmbare Rechnung.',
            );
        }

        $invoiceNumber = (string) $decision['invoice_number'];

        // SOURCE_MANUAL_INVOICE umgeht isFiscalInvoice() im Übernahmedienst.
        // A-/L-Nummern dürfen deshalb niemals hier ankommen.
        if ($this->isNonInvoiceNumber($invoiceNumber)) {
            throw new InvalidArgumentException(
                'fremder Beleg: Angebots- (A-) und Lieferscheinnummern (L-) sind keine Rechnungen.',
            );
        }

        $date = (string) $decision['date'];
        if (preg_match('/\A(\d{4})-(\d{2})-(\d{2})\z/D', $date, $matches) !== 1) {
            throw new InvalidArgumentException('Das Rechnungsdatum ist ungültig.');
        }

        $year = (int) $matches[1];
        $month = (int) $matches[2];
        $day = (int) $matches[3];

        // #404: eine Übernahme bucht das Rechnungsdatum — Zukunft wird vor
        // dem Speichern des Belegs abgewiesen (kein verwaister Beleg).
        if (NotFutureDate::isFuture($year, $month, $day)) {
            throw new InvalidArgumentException(NotFutureDate::MESSAGE);
        }

        $amountCents = (int) $decision['amount_cents'];
        $brand = (string) $decision['brand'];

        // D-136: ein Replay ohne neue Buchung schreibt keinen Beleg und
        // markiert den Monat nicht dirty. Der globale Guard sieht an diesem
        // Endpunkt kein year/month und markiert deshalb nicht selbst.
        $externalId = 'invoice:'.$invoiceNumber;
        $existing = EaEntry::forCurrentBrand()->where('external_id', $externalId)->first();
        $document = $existing instanceof EaEntry
            ? $this->linkedDocument($invoiceNumber)
            : $this->storeInvoiceDocument($file, $year, $month, $invoiceNumber);

        $auditBefore = (int) EaAuditLog::query()->where('brand', $brand)->max('id');

        $data = new EaInvoiceTakeoverData(
            externalId: 'invoice:'.$invoiceNumber,
            source: EaInvoiceTakeoverData::SOURCE_MANUAL_INVOICE,
            invoiceNumber: $invoiceNumber,
            amountCents: $amountCents,
            year: $year,
            month: $month,
            day: $day,
            brand: $brand,
            optedOut: false,
        );

        $entry = app(EaInvoiceTakeoverService::class)->takeover($data);

        if (! $entry instanceof EaEntry) {
            throw new InvalidArgumentException('Die Rechnung konnte nicht gebucht werden.');
        }

        $conflict = EaAuditLog::query()
            ->where('brand', $brand)
            ->where('action', 'invoice_takeover_conflict')
            ->where('id', '>', $auditBefore)
            ->exists();

        if ($conflict) {
            // Der bestehende Eintrag wurde nicht verändert; nur der Konflikt
            // ist im Prüfprotokoll dokumentiert.
            throw new InvalidArgumentException(
                'doppelte Nummer mit abweichenden Daten: Die bestehende Buchung bleibt unverändert.',
            );
        }

        if ($entry->wasRecentlyCreated) {
            $this->dirty->markDirty(
                $year,
                $month,
                'invoice_intake_takeover',
                'ea_entry',
                (int) $entry->id,
                [['year' => $year, 'month' => $month]],
            );
        }

        return [
            'status' => $entry->wasRecentlyCreated ? 'booked' : 'replay',
            'entry_id' => (int) $entry->id,
            'document_id' => (int) ($document?->id ?? 0),
            'invoice_number' => $invoiceNumber,
            'amount_cents' => $amountCents,
            'year' => $year,
            'month' => $month,
            'day' => $day,
        ];
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function isBookableInvoice(array $payload): bool
    {
        $number = $payload['invoice_number'] ?? null;
        $date = $payload['date'] ?? null;
        $amount = $payload['amount_cents'] ?? null;

        if (! is_string($number) || $this->isNonInvoiceNumber($number)
            || ! is_string($date)
            || preg_match('/\A(\d{4})-(\d{2})-(\d{2})\z/D', $date, $matches) !== 1
            || ! is_int($amount) || $amount < 1
        ) {
            return false;
        }

        $year = (int) $matches[1];
        $month = (int) $matches[2];
        $day = (int) $matches[3];

        if (! EaYear::accepts($year) || $month < 1 || $month > 12 || $day < 1 || $day > 31) {
            return false;
        }

        try {
            PersistedMoney::assertFitsCents($amount, 'amount_cents');
        } catch (InvalidArgumentException) {
            return false;
        }

        return true;
    }

    private function isNonInvoiceNumber(string $number): bool
    {
        foreach (self::NON_INVOICE_PREFIXES as $prefix) {
            if (str_starts_with($number, $prefix)) {
                return true;
            }
        }

        return false;
    }

    /**
     * @param  array<string, mixed>|null  $payload
     * @return array{reason: string, reason_code: string}
     */
    private function markerReason(string $bytes, string $brand, ?array $payload): array
    {
        $code = $this->markers->diagnose($bytes, $brand);

        $reason = match ($code) {
            'marker_missing' => 'Signatur fehlt: Die Datei enthält keinen gültigen Rechnungsmarker.',
            'marker_modified' => 'Signatur verändert: Der Rechnungsmarker ist verändert oder nicht mehr gültig.',
            'marker_foreign' => 'fremder Beleg: Der Marker gehört zu einem Angebot oder zu einer anderen Marke.',
            default => 'Die Rechnungsdaten im Marker sind ungültig; die Rechnung kann nicht übernommen werden.',
        };

        if ($code === 'payload_invalid' && $payload !== null) {
            $number = $payload['invoice_number'] ?? null;

            if (is_string($number) && $this->isNonInvoiceNumber($number)) {
                $reason = 'fremder Beleg: Angebots- (A-) und Lieferscheinnummern (L-) sind keine Rechnungsnummern.';
            }
        }

        return ['reason' => $reason, 'reason_code' => $code];
    }

    /**
     * @param  array<string, mixed>  $fingerprint
     */
    private function isSignedCorrection(array $fingerprint, string $brand): bool
    {
        $type = $fingerprint['type'] ?? null;
        $markerBrand = $fingerprint['brand'] ?? null;
        $kind = $fingerprint['kind'] ?? null;
        $year = $fingerprint['year'] ?? null;
        $month = $fingerprint['month'] ?? null;
        $sha256 = $fingerprint['sha256'] ?? null;

        return is_string($type) && hash_equals(self::SIGNED_TYPE, $type)
            && is_string($markerBrand) && hash_equals($brand, $markerBrand)
            && is_string($kind) && in_array($kind, self::SIGNED_KINDS, true)
            && is_int($year)
            && ($month === null || (is_int($month) && $month >= 1 && $month <= 12))
            && is_string($sha256) && preg_match('/\A[a-f0-9]{64}\z/D', $sha256) === 1;
    }

    /**
     * @return array<string, mixed>
     */
    private function preview(UploadedFile $file, ?string $bytes = null, bool $withSuggestions = true): array
    {
        $preview = [
            'kind' => 'preview',
            'filename' => $file->getClientOriginalName(),
            'mime' => $file->getMimeType(),
            'size' => $file->getSize(),
            'booking_source' => null,
        ];

        if ($bytes !== null) {
            $text = null;
            $suggestions = null;

            if ($withSuggestions) {
                $inspected = $this->inspect($file, $bytes);
                $suggestions = $inspected['suggestions'];
                $text = $inspected['text'];
                $preview['suggestions'] = $suggestions;
            }

            // #403: Duplikat-Hinweis im selben nebenwirkungsfreien Pfad —
            // brand-scoped, nur lesend, nie ein stilles Verwerfen oder Zusammenführen.
            $preview['similar_documents'] = $this->similarDocuments($file, $bytes, $text, $suggestions);
        }

        return $preview;
    }

    /**
     * OCR-Ergebnisse bleiben ausdrücklich Vorschläge: nie Buchungsquelle,
     * keine Zeile in `ea_document_ocr_analyses`, kein Beleg, kein Audit.
     *
     * @return array{suggestions: array<string, mixed>, text: string|null}
     */
    private function inspect(UploadedFile $file, string $bytes): array
    {
        $mime = $file->getMimeType();
        $inspection = match ($mime) {
            'application/pdf' => $this->ocr->inspectPdf($bytes),
            'image/png', 'image/jpeg' => $this->ocr->inspectImage($bytes),
            default => null,
        };

        if ($inspection === null || ! is_string($inspection['text'] ?? null) || trim($inspection['text']) === '') {
            return [
                'suggestions' => [
                    'is_suggestion' => true,
                    'status' => 'unavailable',
                    'reason' => 'Aus dieser Datei konnten keine Vorschläge gelesen werden.',
                    'amount_cents' => null,
                    'date' => null,
                    'external_receipt_no' => null,
                    'supplier' => null,
                ],
                'text' => null,
            ];
        }

        $analysis = $this->ocr->analysis($inspection['text'], null, null);

        return [
            'suggestions' => [
                'is_suggestion' => true,
                'status' => is_string($analysis['status'] ?? null) ? $analysis['status'] : 'unclear',
                'reason' => is_string($analysis['reason'] ?? null) ? $analysis['reason'] : null,
                'amount_cents' => is_int($analysis['amount_cents'] ?? null) ? $analysis['amount_cents'] : null,
                'date' => is_string($analysis['date'] ?? null) ? $analysis['date'] : null,
                'external_receipt_no' => is_string($analysis['external_receipt_no'] ?? null)
                    ? $analysis['external_receipt_no']
                    : null,
                // #391: nur ein editierbarer Vorschlag für den Anlage-Dialog.
                'supplier' => is_string($analysis['supplier'] ?? null) && trim($analysis['supplier']) !== ''
                    ? trim($analysis['supplier'])
                    : null,
            ],
            'text' => $inspection['text'],
        ];
    }

    /**
     * #403: vorhandene Belege derselben Marke, die der neuen Datei ähneln —
     * mit dem Grund je Treffer. Rein lesend (kein Beleg, keine Buchung, keine
     * OCR-Zeile). Signalreihenfolge: exakt (SHA-256) → sehr wahrscheinlich
     * (gleiche Belegnummer + Betrag ±0 + Datum ±3 Tage) → ähnlich (Textanteil
     * ≥ 0,9 oder gleicher Dateiname + Größe) → schwach (gleicher Betrag im
     * Nachbarmonat, nur Hinweis). Der bekannte Betrag eines Belegs ist seine
     * `total_cents`, sonst der OCR-Betrag, sonst die Summe der verknüpften
     * Buchungen; das vorhandene Datum ist das OCR-Belegdatum der gespeicherten
     * Analyse. Die Verknüpfung Buchung↔Beleg folgt wie überall der Belegnummer.
     *
     * @param  array<string, mixed>|null  $suggestions
     * @return list<array<string, mixed>>
     */
    private function similarDocuments(UploadedFile $file, string $bytes, ?string $text, ?array $suggestions): array
    {
        $sha256 = hash('sha256', $bytes);
        $filename = (string) $file->getClientOriginalName();
        $size = (int) $file->getSize();
        $newAmountCents = $suggestions !== null && is_int($suggestions['amount_cents'] ?? null)
            ? (int) $suggestions['amount_cents']
            : null;
        $newDate = $suggestions !== null && is_string($suggestions['date'] ?? null)
            ? (string) $suggestions['date']
            : null;
        $newReceiptNo = $suggestions !== null && is_string($suggestions['external_receipt_no'] ?? null)
            ? (string) $suggestions['external_receipt_no']
            : null;
        $newTokens = $text === null ? [] : $this->normalizedTokens($text);

        // #431 (4): spaltenbegrenzte, gechunkte Durchsuchung des gesamten
        // Marken-Korpus in derselben Reihenfolge (id absteigend) wie bisher.
        // Der OCR-Volltext wird nur geladen, wenn neue Token einen
        // Textanteil überhaupt ergeben können. Betragsrückfälle über
        // verknüpfte Buchungen werden erst nach dem Scan für die wenigen
        // Kandidaten-Belegnummern gebündelt nachberechnet — exakt wie die
        // bisherige Verknüpfung (Buchungsnummer unverändert, Dokumentnummer
        // getrimmt), ohne eine korpusweite Summen-Map im Speicher zu halten.
        // Vollständige Buchungsdatensätze werden danach ebenfalls gebündelt
        // für die finalen Treffer-Belegnummern nachgeladen.
        $documentColumns = ['id', 'year', 'month', 'receipt_no', 'original_name', 'size_bytes', 'total_cents', 'sha256'];
        $ocrColumns = ['id', 'ea_document_id', 'amount_cents', 'external_receipt_no', 'document_date'];
        if ($newTokens !== []) {
            $ocrColumns[] = 'text';
        }
        $entryColumns = ['id', 'year', 'month', 'amount_cents', 'business_amount_cents', 'receipt_no', 'category'];

        $hits = [];

        /** @var array<string, bool> $monthLockedByPeriod */
        $monthLockedByPeriod = [];

        EaDocument::forCurrentBrand()
            ->select($documentColumns)
            ->with(['ocrAnalysis' => static function ($query) use ($ocrColumns): void {
                $query->select($ocrColumns);
            }])
            ->chunkByIdDesc(
                self::SIMILARITY_CHUNK_SIZE,
                function ($documents) use ($sha256, $filename, $size, $newAmountCents, $newDate, $newReceiptNo, $newTokens, &$hits, &$monthLockedByPeriod): void {

                    foreach ($documents as $document) {
                        $analysis = $document->ocrAnalysis instanceof EaDocumentOcrAnalysis ? $document->ocrAnalysis : null;

                        // Betragsrückfall über verknüpfte Buchungen: die Summe kommt
                        // aus der vorab gebildeten, exakten Belegnummern-Aggregation.
                        $amountIsLinkedFallback = $document->total_cents === null && $analysis?->amount_cents === null;
                        $existingAmountCents = $document->total_cents !== null
                            ? (int) $document->total_cents
                            : ($analysis?->amount_cents !== null ? (int) $analysis->amount_cents : null);

                        $sha256Match = is_string($document->sha256)
                            && hash_equals(strtolower(trim($document->sha256)), $sha256);

                        $textScore = $analysis === null || ! is_string($analysis->text) || $newTokens === []
                            ? null
                            : $this->tokenSimilarity($newTokens, $this->normalizedTokens($analysis->text));

                        $receiptMatches = $newReceiptNo !== null && $newReceiptNo !== ''
                            && ($this->sameReceiptNo($newReceiptNo, $document->receipt_no)
                                || $this->sameReceiptNo($newReceiptNo, $analysis?->external_receipt_no));

                        $existingDate = $analysis?->document_date?->format('Y-m-d');
                        $dateWithinThreeDays = $newDate !== null && $existingDate !== null
                            && abs((int) Carbon::parse($newDate)->diffInDays(Carbon::parse($existingDate))) <= 3;

                        $filenameSizeMatches = strcasecmp((string) $document->original_name, $filename) === 0
                            && (int) $document->size_bytes === $size;

                        $adjacentMonthPossible = $newDate !== null
                            && $document->month !== null
                            && abs($this->monthIndex((int) $document->year, (int) $document->month)
                                - $this->monthIndexFromDate($newDate)) === 1;

                        // Der Rückfallbetrag kann nur die Kriterien receipt_amount_date
                        // und amount_adjacent_month entscheiden. Er wird nicht im
                        // Scan geladen, sondern nach dem Scan nur für diese
                        // Kandidaten-Belegnummern gebündelt nachberechnet.
                        $fallbackCandidateReceiptAmountDate = $amountIsLinkedFallback
                            && $receiptMatches && $dateWithinThreeDays;
                        $fallbackCandidateAdjacentMonth = $amountIsLinkedFallback
                            && $adjacentMonthPossible;
                        $fallbackCandidate = $newAmountCents !== null
                            && ($fallbackCandidateReceiptAmountDate || $fallbackCandidateAdjacentMonth);

                        $amountMatches = $newAmountCents !== null
                            && $existingAmountCents !== null
                            && $newAmountCents === $existingAmountCents;

                        $adjacentMonthAmount = $amountMatches && $adjacentMonthPossible;

                        /** @var list<string> $reasons */
                        $reasons = [];

                        if ($sha256Match) {
                            $reasons[] = 'sha256';
                        }

                        if ($receiptMatches && $amountMatches && $dateWithinThreeDays) {
                            $reasons[] = 'receipt_amount_date';
                        }

                        if ($textScore !== null && $textScore >= self::TEXT_SIMILARITY_THRESHOLD) {
                            $reasons[] = 'text_similarity';
                        }

                        if ($filenameSizeMatches) {
                            $reasons[] = 'filename_size';
                        }

                        if ($adjacentMonthAmount) {
                            $reasons[] = 'amount_adjacent_month';
                        }

                        if ($reasons === [] && ! $fallbackCandidate) {
                            continue;
                        }

                        // Treffer-Ausgabe: Der Rückfallbetrag und die verknüpften
                        // Buchungen werden nach dem Scan gebündelt nachgeladen.

                        $monthLocked = false;
                        if ($document->month !== null) {
                            $period = (int) $document->year.'-'.(int) $document->month;
                            if (! array_key_exists($period, $monthLockedByPeriod)) {
                                $monthLockedByPeriod[$period] = $this->locks->lockReason((int) $document->year, (int) $document->month) !== null;
                            }
                            $monthLocked = $monthLockedByPeriod[$period];
                        }

                        $similarity = match (true) {
                            $sha256Match => 'exact',
                            in_array('receipt_amount_date', $reasons, true) => 'very_likely',
                            in_array('text_similarity', $reasons, true),
                            in_array('filename_size', $reasons, true) => 'similar',
                            default => 'weak',
                        };

                        $hits[] = [
                            'id' => (int) $document->id,
                            'original_name' => (string) $document->original_name,
                            'year' => (int) $document->year,
                            'month' => $document->month === null ? null : (int) $document->month,
                            'receipt_no' => $document->receipt_no,
                            'size_bytes' => (int) $document->size_bytes,
                            'sha256_match' => $sha256Match,
                            'text_score' => $textScore === null ? null : round($textScore, 4),
                            'amount_cents' => $existingAmountCents,
                            'similarity' => $similarity,
                            'reasons' => $reasons,
                            // #403: der schwache Hinweis (Betrag im Nachbarmonat) erzwingt
                            // keine Auswahl; alle übrigen Treffer zeigen die Vergleichsauswahl.
                            'requires_choice' => $similarity !== 'weak',
                            'month_locked' => $monthLocked,
                            // Wird nach dem Scan für alle Treffer gebündelt gefüllt.
                            'linked_entry_ids' => [],
                            'linked_entries' => [],
                            // Interne Kandidaten-Marker für die Nachberechnung;
                            // werden vor der Rückgabe wieder entfernt.
                            '_fallback_candidate' => $fallbackCandidate,
                            '_candidate_receipt_amount_date' => $fallbackCandidateReceiptAmountDate && $newAmountCents !== null,
                            '_candidate_adjacent_month' => $fallbackCandidateAdjacentMonth && $newAmountCents !== null,
                        ];
                    }
                },
            );

        if ($hits !== []) {
            $candidateReceiptNumbers = [];
            foreach ($hits as $hit) {
                if (empty($hit['_fallback_candidate'])) {
                    continue;
                }
                $receiptNo = is_string($hit['receipt_no']) ? trim($hit['receipt_no']) : '';
                if ($receiptNo !== '') {
                    $candidateReceiptNumbers[$receiptNo] = true;
                }
            }

            /** @var array<string, int> $candidateSums */
            $candidateSums = [];
            foreach (array_chunk(array_keys($candidateReceiptNumbers), self::HIT_RECEIPT_GROUP_SIZE) as $receiptGroup) {
                EaEntry::forCurrentBrand()
                    ->select(['id', 'receipt_no', 'business_amount_cents'])
                    ->whereIn('receipt_no', $receiptGroup)
                    ->chunkById(
                        self::SIMILARITY_CHUNK_SIZE,
                        static function ($entries) use (&$candidateSums): void {
                            foreach ($entries as $entry) {
                                $receiptNo = (string) $entry->receipt_no;
                                $candidateSums[$receiptNo] = ($candidateSums[$receiptNo] ?? 0) + (int) $entry->business_amount_cents;
                            }
                        },
                    );
            }

            foreach ($hits as &$hit) {
                $isCandidate = ! empty($hit['_fallback_candidate']);
                $candidateReceiptAmountDate = ! empty($hit['_candidate_receipt_amount_date']);
                $candidateAdjacentMonth = ! empty($hit['_candidate_adjacent_month']);
                unset($hit['_fallback_candidate'], $hit['_candidate_receipt_amount_date'], $hit['_candidate_adjacent_month']);

                if (! $isCandidate) {
                    continue;
                }

                $receiptNo = is_string($hit['receipt_no']) ? trim($hit['receipt_no']) : '';
                $sum = $receiptNo === '' ? null : ($candidateSums[$receiptNo] ?? null);
                $hit['amount_cents'] = $sum;

                if ($newAmountCents !== null && $sum !== null && $newAmountCents === $sum) {
                    $ordered = [];
                    if (in_array('sha256', $hit['reasons'], true)) {
                        $ordered[] = 'sha256';
                    }
                    if ($candidateReceiptAmountDate) {
                        $ordered[] = 'receipt_amount_date';
                    }
                    foreach ($hit['reasons'] as $reason) {
                        if (! in_array($reason, ['sha256', 'receipt_amount_date', 'amount_adjacent_month'], true)) {
                            $ordered[] = $reason;
                        }
                    }
                    if ($candidateAdjacentMonth) {
                        $ordered[] = 'amount_adjacent_month';
                    }
                    $hit['reasons'] = $ordered;
                }

                $hit['similarity'] = match (true) {
                    $hit['sha256_match'] => 'exact',
                    in_array('receipt_amount_date', $hit['reasons'], true) => 'very_likely',
                    in_array('text_similarity', $hit['reasons'], true),
                    in_array('filename_size', $hit['reasons'], true) => 'similar',
                    default => 'weak',
                };
                $hit['requires_choice'] = $hit['similarity'] !== 'weak';
            }
            unset($hit);

            $hits = array_values(array_filter(
                $hits,
                static fn (array $hit): bool => $hit['reasons'] !== [],
            ));
        }

        if ($hits !== []) {
            $hitReceiptNumbers = [];
            foreach ($hits as $hit) {
                $receiptNo = is_string($hit['receipt_no']) ? trim($hit['receipt_no']) : '';
                if ($receiptNo !== '') {
                    $hitReceiptNumbers[$receiptNo] = true;
                }
            }

            /** @var array<string, list<EaEntry>> $linkedByReceipt */
            $linkedByReceipt = [];
            foreach (array_chunk(array_keys($hitReceiptNumbers), self::HIT_RECEIPT_GROUP_SIZE) as $receiptGroup) {
                EaEntry::forCurrentBrand()
                    ->select($entryColumns)
                    ->whereIn('receipt_no', $receiptGroup)
                    ->chunkById(
                        self::SIMILARITY_CHUNK_SIZE,
                        static function ($entries) use (&$linkedByReceipt): void {
                            foreach ($entries as $entry) {
                                $linkedByReceipt[(string) $entry->receipt_no][] = $entry;
                            }
                        },
                    );
            }

            foreach ($hits as &$hit) {
                $receiptNo = is_string($hit['receipt_no']) ? trim($hit['receipt_no']) : '';
                $linkedEntries = $receiptNo === '' ? [] : ($linkedByReceipt[$receiptNo] ?? []);
                if ($hit['amount_cents'] === null) {
                    $hit['amount_cents'] = $linkedEntries === [] ? null : array_sum(array_map(
                        static fn (EaEntry $entry): int => (int) $entry->business_amount_cents,
                        $linkedEntries,
                    ));
                }
                $hit['linked_entry_ids'] = array_map(
                    static fn (EaEntry $entry): int => (int) $entry->id,
                    $linkedEntries,
                );
                $hit['linked_entries'] = array_map(
                    static fn (EaEntry $entry): array => [
                        'id' => (int) $entry->id,
                        'year' => (int) $entry->year,
                        'month' => (int) $entry->month,
                        'amount_cents' => (int) $entry->amount_cents,
                        'receipt_no' => $entry->receipt_no,
                        'category' => $entry->category,
                    ],
                    $linkedEntries,
                );
            }
            unset($hit);
        }

        usort($hits, static function (array $left, array $right): int {
            $bySimilarity = self::SIMILARITY_PRIORITY[$left['similarity']]
                <=> self::SIMILARITY_PRIORITY[$right['similarity']];
            if ($bySimilarity !== 0) {
                return $bySimilarity;
            }

            $byScore = ((float) ($right['text_score'] ?? 0.0)) <=> ((float) ($left['text_score'] ?? 0.0));
            if ($byScore !== 0) {
                return $byScore;
            }

            return ((int) $right['id']) <=> ((int) $left['id']);
        });

        return $hits;
    }

    private function sameReceiptNo(string $left, ?string $right): bool
    {
        return $right !== null
            && $right !== ''
            && strcasecmp(trim($left), trim($right)) === 0;
    }

    private function monthIndex(int $year, int $month): int
    {
        return $year * 12 + $month;
    }

    private function monthIndexFromDate(string $date): int
    {
        return $this->monthIndex((int) substr($date, 0, 4), (int) substr($date, 5, 2));
    }

    /**
     * Normalisierte Tokenmenge: Kleinschreibung, nur Buchstaben/Ziffernfolgen.
     *
     * @return array<string, true>
     */
    private function normalizedTokens(string $text): array
    {
        $count = preg_match_all('/[\p{L}\p{N}]+/u', mb_strtolower($text), $matches);

        if ($count === false || $count === 0) {
            return [];
        }

        $tokens = [];

        foreach ($matches[0] as $token) {
            $tokens[$token] = true;
        }

        return $tokens;
    }

    /**
     * Anteil = Jaccard über den Tokenmengen: Schnitt ÷ Vereinigung.
     *
     * @param  array<string, true>  $left
     * @param  array<string, true>  $right
     */
    private function tokenSimilarity(array $left, array $right): ?float
    {
        if ($left === [] || $right === []) {
            return null;
        }

        $intersection = 0;

        foreach ($left as $token => $_) {
            if (isset($right[$token])) {
                $intersection++;
            }
        }

        $union = count($left) + count($right) - $intersection;

        return $union === 0 ? null : $intersection / $union;
    }

    /** Der schon vorhandene Beleg eines Replays (brand-scoped, kein neuer Upload). */
    private function linkedDocument(string $invoiceNumber): ?EaDocument
    {
        return EaDocument::forCurrentBrand()
            ->where('receipt_no', $invoiceNumber)
            ->orderByDesc('id')
            ->first();
    }

    /**
     * Der Beleg-Schreibpfad existiert nur in EaDocumentController::store().
     * Wir rufen ihn mit einem eigenen Request auf, statt Validierung,
     * SHA-256-Berechnung, Brand-Bindung und verschlüsselte Ablage zu kopieren.
     */
    private function storeInvoiceDocument(
        UploadedFile $file,
        int $year,
        int $month,
        string $invoiceNumber,
    ): EaDocument {
        $storeRequest = Request::create(
            '/api/management/ea/documents',
            'POST',
            ['year' => $year, 'month' => $month, 'receipt_no' => $invoiceNumber],
            [],
            ['file' => $file],
            ['HTTP_ACCEPT' => 'application/json'],
        );

        $response = app(EaDocumentController::class)->store($storeRequest);

        if (! $response instanceof JsonResponse || $response->getStatusCode() !== 201) {
            throw new InvalidArgumentException('Der Beleg konnte nicht gespeichert werden.');
        }

        $body = $response->getData(true);
        $document = is_array($body) ? ($body['document'] ?? null) : null;

        if (! is_array($document) || ! isset($document['id'])) {
            throw new InvalidArgumentException('Der gespeicherte Beleg konnte nicht zugeordnet werden.');
        }

        return EaDocument::forCurrentBrand()->findOrFail((int) $document['id']);
    }
}
