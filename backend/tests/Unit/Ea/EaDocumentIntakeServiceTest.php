<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Models\EaEntry;
use App\Services\Ea\EaDocumentIntakeService;
use App\Services\Ea\EaInvoiceMarkerService;
use App\Services\Ea\EaPdfFingerprintService;
use App\Services\Ea\EaReceiptOcrService;
use App\Services\OfferTokenService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

/** EAR · Einstufung ohne Nebenwirkungen (D-132). */
class EaDocumentIntakeServiceTest extends TestCase
{
    use RefreshDatabase;

    private const PDF = "%PDF-1.4 intake\n%%EOF";

    private EaDocumentIntakeService $intake;

    private EaInvoiceMarkerService $markers;

    private EaPdfFingerprintService $fingerprints;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::clearCache();
        Storage::fake('local');

        // Kein Tesseract/pdftotext im Unit-Test: der Text kommt aus einem
        // injizierten Extraktor, die OCR bleibt trotzdem nur ein Vorschlag.
        app()->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            null,
            null,
            static fn (string $bytes): string => 'Summe 1.234,56 EUR am 14.04.2026',
        ));

        $this->markers = app(EaInvoiceMarkerService::class);
        $this->fingerprints = app(EaPdfFingerprintService::class);
        $this->intake = app(EaDocumentIntakeService::class);
    }

    public function test_a_valid_invoice_marker_is_classified_with_whole_cents_and_writes_nothing(): void
    {
        $decision = $this->intake->classify($this->file($this->markedInvoice('R-2026-101', '2026-04-14', 14900)));

        $this->assertSame('manual_invoice', $decision['kind']);
        $this->assertSame('R-2026-101', $decision['invoice_number']);
        $this->assertSame('2026-04-14', $decision['date']);
        $this->assertSame(14900, $decision['amount_cents']);
        $this->assertIsInt($decision['amount_cents']);
        $this->assertSame(BrandRegistry::currentId(), $decision['brand']);

        $this->assertNoSideEffects();
    }

    public function test_an_eurdoc_marker_is_a_signed_document_and_never_a_booking_source(): void
    {
        $marker = $this->fingerprints->issueMarker(
            BrandRegistry::currentId(),
            'monthly',
            2026,
            5,
            hash('sha256', self::PDF),
        );
        $bytes = $this->fingerprints->appendMarker(self::PDF, $marker);

        $decision = $this->intake->classify($this->file($bytes));

        $this->assertSame('signed_document', $decision['kind']);
        $this->assertArrayNotHasKey('invoice_number', $decision);
        $fingerprint = $decision['fingerprint'];
        $this->assertSame('monthly', $fingerprint['kind']);
        $this->assertSame(2026, $fingerprint['year']);
        $this->assertSame(5, $fingerprint['month']);
        $this->assertSame(hash('sha256', self::PDF), $fingerprint['sha256']);
        $this->assertSame(hash('sha256', self::PDF), $fingerprint['pre_marker_sha256']);

        $this->assertNoSideEffects();
    }

    public function test_an_offer_jwt_is_previewed_and_never_classified_as_an_invoice(): void
    {
        $offerToken = app(OfferTokenService::class)->issue(['customer_name' => 'Angebot']);

        $plain = $this->intake->classify($this->file("%OFFER_JWT:{$offerToken}%"));
        $this->assertSame('preview', $plain['kind']);

        $wrapped = $this->intake->classify($this->file(self::PDF."\n%EAINVOICE:{$offerToken}%\n"));
        $this->assertSame('preview', $wrapped['kind']);
        $this->assertSame('marker_foreign', $wrapped['reason_code']);
        $this->assertStringContainsString('fremder Beleg', $wrapped['reason']);

        $this->assertNoSideEffects();
    }

    public function test_an_unknown_file_yields_in_memory_ocr_suggestions_only(): void
    {
        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertSame('preview', $decision['kind']);
        $this->assertSame('rechnung.pdf', $decision['filename']);
        $this->assertSame('application/pdf', $decision['mime']);
        $this->assertNull($decision['booking_source']);
        $this->assertTrue($decision['suggestions']['is_suggestion']);
        $this->assertSame(123456, $decision['suggestions']['amount_cents']);
        $this->assertIsInt($decision['suggestions']['amount_cents']);
        $this->assertSame('2026-04-14', $decision['suggestions']['date']);
        // #391: ohne lesbaren Lieferanten bleibt der Vorschlag ehrlich null.
        $this->assertArrayHasKey('supplier', $decision['suggestions']);
        $this->assertNull($decision['suggestions']['supplier']);

        $this->assertNoSideEffects();
    }

    /** #391: der Lieferanten-Vorschlag reist als reine OCR-Empfehlung in der Vorschau mit. */
    public function test_a_preview_suggestion_carries_the_supplier_hint_without_side_effects(): void
    {
        app()->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            null,
            null,
            static fn (string $bytes): string => "Lieferant: Muster GmbH\nBeleg Nr: R-391-1\nSumme 1.234,56 EUR am 14.04.2026",
        ));
        $intake = app(EaDocumentIntakeService::class);

        $decision = $intake->classify($this->file(self::PDF));

        $this->assertSame('preview', $decision['kind']);
        $this->assertSame('Muster GmbH', $decision['suggestions']['supplier']);
        $this->assertSame('R-391-1', $decision['suggestions']['external_receipt_no']);
        $this->assertSame(123456, $decision['suggestions']['amount_cents']);

        $this->assertNoSideEffects();
    }

    public function test_a_modified_or_foreign_signature_never_classifies_as_an_invoice(): void
    {
        $tampered = $this->tamperedInvoice('R-2026-102', '2026-04-14', 5000);
        $modified = $this->intake->classify($this->file($tampered));
        $this->assertSame('preview', $modified['kind']);
        $this->assertSame('marker_modified', $modified['reason_code']);
        $this->assertStringContainsString('Signatur verändert', $modified['reason']);

        $foreign = $this->intake->classify($this->file(
            $this->markedInvoice('R-2026-102', '2026-04-14', 5000, 'srp'),
        ));
        $this->assertSame('preview', $foreign['kind']);
        $this->assertSame('marker_foreign', $foreign['reason_code']);
        $this->assertStringContainsString('fremder Beleg', $foreign['reason']);

        $this->assertNoSideEffects();
    }

    public function test_quote_and_delivery_numbers_are_never_invoice_decisions(): void
    {
        foreach (['A-2026-1', 'L-2026-1'] as $number) {
            $decision = $this->intake->classify($this->file(
                $this->markedInvoice($number, '2026-04-14', 5000),
            ));

            $this->assertSame('preview', $decision['kind'], $number);
            $this->assertSame('payload_invalid', $decision['reason_code'], $number);
            $this->assertStringContainsString('fremder Beleg', $decision['reason'], $number);
        }

        $this->assertNoSideEffects();
    }

    public function test_an_unbookable_year_or_amount_never_classifies_as_an_invoice(): void
    {
        $token = app(OfferTokenService::class)->issue([
            'doc_type' => 'manual_invoice',
            'brand' => BrandRegistry::currentId(),
            'invoice_number' => 'R-2026-103',
            'date' => '2025-04-14',
            'amount_cents' => 5000,
            'jti' => 'unit-jti',
        ]);
        $oldYear = $this->intake->classify($this->file(self::PDF."\n%EAINVOICE:{$token}%\n"));
        $this->assertSame('preview', $oldYear['kind']);
        $this->assertSame('payload_invalid', $oldYear['reason_code']);

        $zero = $this->intake->classify($this->file(
            $this->markedInvoice('R-2026-104', '2026-04-14', 0),
        ));
        $this->assertSame('preview', $zero['kind']);

        $this->assertNoSideEffects();
    }

    // #403: ähnliche vorhandene Belege im nebenwirkungsfreien classify-Pfad.

    public function test_a_byte_identical_document_is_an_exact_hit(): void
    {
        $existing = $this->existingDocument([
            'sha256' => hash('sha256', self::PDF),
            'receipt_no' => 'R-403-EXAKT',
            'total_cents' => 14900,
        ]);
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 4, 'day' => 14,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Bestehende Buchung', 'business_share' => 100,
            'amount_cents' => 14900, 'business_amount_cents' => 14900,
            'receipt_no' => 'R-403-EXAKT',
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertSame('preview', $decision['kind']);
        $this->assertCount(1, $decision['similar_documents']);
        $hit = $decision['similar_documents'][0];
        $this->assertSame((int) $existing->id, $hit['id']);
        $this->assertTrue($hit['sha256_match']);
        $this->assertSame('exact', $hit['similarity']);
        $this->assertContains('sha256', $hit['reasons']);
        $this->assertTrue($hit['requires_choice']);
        $this->assertSame(14900, $hit['amount_cents']);
        $this->assertSame('R-403-EXAKT', $hit['receipt_no']);
        // #403: die Vorschau listet die verknüpften Buchungen in ganzen Cent.
        $this->assertCount(1, $hit['linked_entries']);
        $this->assertSame(14900, $hit['linked_entries'][0]['amount_cents']);
        $this->assertIsInt($hit['linked_entries'][0]['amount_cents']);
        $this->assertSame('Software', $hit['linked_entries'][0]['category']);
        $this->assertSame($hit['linked_entries'][0]['id'], $hit['linked_entry_ids'][0]);
        $this->assertFalse($hit['month_locked']);
        $this->assertReadOnlyClassify();
    }

    public function test_same_receipt_number_amount_and_date_within_three_days_is_very_likely(): void
    {
        $this->useOcrText('Rechnung Nr. R-403-1 Summe 149,00 EUR am 15.04.2026 Lieferant Alpha');
        $existing = $this->existingDocument([
            'original_name' => 'lieferant-april.pdf',
            'receipt_no' => 'R-403-1',
            'total_cents' => 14900,
        ]);
        $this->existingOcr($existing, [
            'text' => 'Rechnung Nr. R-403-1 Summe 149,00 EUR am 14.04.2026 Lieferant Alpha',
            'external_receipt_no' => 'R-403-1',
            'document_date' => '2026-04-14',
            'amount_cents' => 14900,
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertCount(1, $decision['similar_documents']);
        $hit = $decision['similar_documents'][0];
        $this->assertSame('very_likely', $hit['similarity']);
        $this->assertContains('receipt_amount_date', $hit['reasons']);
        $this->assertTrue($hit['requires_choice']);
        $this->assertSame(14900, $hit['amount_cents']);
    }

    public function test_text_similarity_hits_at_zero_point_nine_but_not_at_zero_point_eight_nine(): void
    {
        // Fester OCR-Anhang der neuen Datei: 6 Token (Summe 10,00 EUR 01.01.2026).
        $fixed = 'Summe 10,00 EUR 01.01.2026';

        // 0,90: neue Datei 84 Wort-Token + 6 = 90; Bestand teilt alle 90 und hat
        // 10 zusätzliche → Schnitt 90, Vereinigung 100.
        $words = implode(' ', array_map(static fn (int $i): string => 'wort'.$i, range(1, 84)));
        $extra = implode(' ', array_map(static fn (int $i): string => 'extra'.$i, range(1, 10)));
        $this->useOcrText($words.' '.$fixed);
        $hitDoc = $this->existingDocument([
            'original_name' => 'text-aehnlich.pdf',
            'year' => 2026, 'month' => 1,
            'size_bytes' => 4242,
        ]);
        $this->existingOcr($hitDoc, ['text' => $words.' '.$extra.' '.$fixed]);

        $decision = $this->intake->classify($this->file(self::PDF));
        $hit = collect($decision['similar_documents'])->firstWhere('id', (int) $hitDoc->id);
        $this->assertNotNull($hit, 'Textanteil 0,90 muss treffen');
        $this->assertEqualsWithDelta(0.9, (float) $hit['text_score'], 0.0001);
        $this->assertContains('text_similarity', $hit['reasons']);
        $this->assertSame('similar', $hit['similarity']);

        // 0,89: neue Datei 83 + 6 = 89; Bestand teilt alle 89 und hat 11
        // zusätzliche → Schnitt 89, Vereinigung 100. Kein Treffer.
        $words89 = implode(' ', array_map(static fn (int $i): string => 'wort'.$i, range(1, 83)));
        $extra89 = implode(' ', array_map(static fn (int $i): string => 'extra'.$i, range(1, 11)));
        $this->useOcrText($words89.' '.$fixed);
        $missDoc = $this->existingDocument([
            'original_name' => 'text-fast.pdf',
            'year' => 2026, 'month' => 1,
            'size_bytes' => 4343,
        ]);
        $this->existingOcr($missDoc, ['text' => $words89.' '.$extra89.' '.$fixed]);

        $decision = $this->intake->classify($this->file(self::PDF));
        $ids = array_column($decision['similar_documents'], 'id');
        $this->assertNotContains((int) $missDoc->id, $ids, 'Textanteil 0,89 darf nicht treffen');
    }

    public function test_same_filename_and_size_is_a_similar_hit(): void
    {
        $this->existingDocument([
            'original_name' => 'rechnung.pdf',
            'size_bytes' => strlen(self::PDF),
            'sha256' => hash('sha256', 'andere bytes mit gleicher huelle'),
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertCount(1, $decision['similar_documents']);
        $hit = $decision['similar_documents'][0];
        $this->assertSame('similar', $hit['similarity']);
        $this->assertContains('filename_size', $hit['reasons']);
        $this->assertFalse($hit['sha256_match']);
    }

    public function test_same_amount_in_the_adjacent_month_is_only_a_weak_hint(): void
    {
        $this->useOcrText('Summe 50,00 EUR am 14.05.2026');
        $this->existingDocument([
            'original_name' => 'april-beleg.pdf',
            'year' => 2026, 'month' => 4,
            'total_cents' => 5000,
            'size_bytes' => 31337,
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertCount(1, $decision['similar_documents']);
        $hit = $decision['similar_documents'][0];
        $this->assertSame('weak', $hit['similarity']);
        $this->assertContains('amount_adjacent_month', $hit['reasons']);
        $this->assertFalse($hit['requires_choice']);
        $this->assertReadOnlyClassify();
    }

    public function test_no_similar_document_without_any_signal(): void
    {
        $this->useOcrText('Völlig anderer Inhalt 99,99 EUR am 01.03.2026');
        $this->existingDocument([
            'original_name' => 'fremd-beleg.pdf',
            'receipt_no' => 'R-999',
            'total_cents' => 9900,
            'size_bytes' => 777,
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertSame([], $decision['similar_documents']);
        $this->assertReadOnlyClassify();
    }

    /**
     * #431 (4): die Ähnlichkeitsprüfung bleibt über den gesamten
     * Marken-Korpus identisch — Treffer auf beiden Seiten der
     * Chunk-Grenze (inkl. des ältesten Belegs) werden gefunden, die
     * Reihenfolge und die Textanteile sind unverändert.
     */
    public function test_similarity_hits_are_identical_across_chunk_boundaries_over_the_full_corpus(): void
    {
        $newText = 'Beleg Nr: R-431-CHUNK Summe 149,00 EUR am 14.04.2026 Lieferant Alpha';
        $this->useOcrText($newText);

        $oldest = $this->existingDocument([
            'original_name' => 'chunk-alt.pdf',
            'year' => 2020, 'month' => 1,
            'size_bytes' => 111,
        ]);
        $this->existingOcr($oldest, ['text' => $newText, 'amount_cents' => 14900]);

        $makeFiller = function (int $sequence): void {
            $document = $this->existingDocument([
                'original_name' => 'fueller-'.$sequence.'.pdf',
                'year' => 2020, 'month' => 1,
                'size_bytes' => 9000 + $sequence,
                'receipt_no' => 'R-FUELL-'.$sequence,
                'total_cents' => 9900,
            ]);
            $this->existingOcr($document, [
                'text' => 'fuelltext'.$sequence.' einzelwort'.$sequence,
                'external_receipt_no' => 'R-FUELL-'.$sequence,
                'document_date' => '2020-01-15',
                'amount_cents' => 9900,
            ]);
        };

        for ($sequence = 1; $sequence <= 59; $sequence++) {
            $makeFiller($sequence);
        }

        $filenameHit = $this->existingDocument([
            'original_name' => 'rechnung.pdf',
            'size_bytes' => strlen(self::PDF),
            'sha256' => hash('sha256', 'dateiname und groesse gleicher bytes'),
        ]);

        for ($sequence = 60; $sequence <= 110; $sequence++) {
            $makeFiller($sequence);
        }

        $exact = $this->existingDocument([
            'original_name' => 'chunk-exakt.pdf',
            'sha256' => hash('sha256', self::PDF),
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $hits = $decision['similar_documents'];
        $this->assertSame(
            [(int) $exact->id, (int) $oldest->id, (int) $filenameHit->id],
            array_column($hits, 'id'),
        );
        $this->assertSame(['exact', 'similar', 'similar'], array_column($hits, 'similarity'));
        $this->assertNull($hits[0]['text_score']);
        $this->assertEqualsWithDelta(1.0, (float) $hits[1]['text_score'], 0.0001);
        $this->assertNull($hits[2]['text_score']);
        $this->assertContains('sha256', $hits[0]['reasons']);
        $this->assertContains('text_similarity', $hits[1]['reasons']);
        $this->assertContains('filename_size', $hits[2]['reasons']);
        $this->assertReadOnlyClassify();
    }

    /**
     * #431 (4): fehlt einem Beleg sowohl `total_cents` als auch der
     * OCR-Betrag, bleibt die Summe der verknüpften Buchungen die
     * Betragsrückfallstufe — je Treffer und in der Treffer-Ausgabe.
     */
    public function test_linked_entry_business_amounts_sum_to_the_fallback_amount(): void
    {
        $this->useOcrText('Beleg Nr: R-431-FALL Summe 100,00 EUR am 15.04.2026 Lieferant Beta');
        $document = $this->existingDocument([
            'original_name' => 'fallback-beleg.pdf',
            'receipt_no' => 'R-431-FALL',
            'size_bytes' => 313131,
        ]);
        $this->existingOcr($document, [
            'text' => 'voellig anderer belegtext ohne den neuen inhalt',
            'external_receipt_no' => 'R-431-FALL',
            'document_date' => '2026-04-14',
        ]);

        $entry = static function (string $receiptNo, int $cents): EaEntry {
            return EaEntry::create([
                'brand' => BrandRegistry::currentId(),
                'year' => 2026, 'month' => 4, 'day' => 14,
                'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software',
                'description' => 'Verknuepfte Buchung', 'business_share' => 100,
                'amount_cents' => $cents, 'business_amount_cents' => $cents,
                'receipt_no' => $receiptNo,
            ]);
        };
        $first = $entry('R-431-FALL', 6000);
        $second = $entry('R-431-FALL', 4000);
        // Die Verknüpfung folgt wie bisher der exakten Buchungs-Belegnummer;
        // eine nur getrimmte Abweichung zählt nicht mit.
        $entry(' R-431-FALL ', 1000);
        $entry('R-431-FREMD', 9999);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertCount(1, $decision['similar_documents']);
        $hit = $decision['similar_documents'][0];
        $this->assertSame((int) $document->id, $hit['id']);
        $this->assertSame('very_likely', $hit['similarity']);
        $this->assertContains('receipt_amount_date', $hit['reasons']);
        $this->assertSame(10000, $hit['amount_cents']);
        $this->assertSame([(int) $first->id, (int) $second->id], $hit['linked_entry_ids']);
        $this->assertSame([6000, 4000], array_column($hit['linked_entries'], 'amount_cents'));
        $this->assertReadOnlyClassify();
    }

    public function test_a_document_of_another_brand_is_never_suggested(): void
    {
        $this->existingDocument([
            'brand' => 'srp',
            'sha256' => hash('sha256', self::PDF),
            'original_name' => 'rechnung.pdf',
            'size_bytes' => strlen(self::PDF),
        ]);

        $decision = $this->intake->classify($this->file(self::PDF));

        $this->assertSame([], $decision['similar_documents']);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function existingDocument(array $overrides = []): EaDocument
    {
        static $sequence = 0;
        $sequence++;

        return EaDocument::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 4,
            'original_name' => 'bestehend-'.$sequence.'.pdf',
            'storage_path' => 'ea/test/bestehend-'.$sequence.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 999,
            'sha256' => hash('sha256', 'andere bytes '.$sequence),
            'status' => 'uploaded',
        ], $overrides));
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function existingOcr(EaDocument $document, array $overrides = []): EaDocumentOcrAnalysis
    {
        return EaDocumentOcrAnalysis::create(array_merge([
            'brand' => BrandRegistry::currentId(),
            'ea_document_id' => $document->id,
            'status' => 'ok',
            'checked_at' => now(),
        ], $overrides));
    }

    private function useOcrText(string $text): void
    {
        app()->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            null,
            null,
            static fn (string $bytes): string => $text,
        ));
        $this->intake = app(EaDocumentIntakeService::class);
    }

    /** classify bleibt auch mit vorhandenen Belegen strikt lesend (#403). */
    private function assertReadOnlyClassify(): void
    {
        $this->assertDatabaseCount('ea_audit_logs', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    private function markedInvoice(
        string $number,
        string $date,
        int $amountCents,
        ?string $brand = null,
    ): string {
        return $this->markers->append(
            self::PDF,
            $this->markers->issue($brand ?? BrandRegistry::currentId(), $number, $date, $amountCents),
        );
    }

    private function tamperedInvoice(string $number, string $date, int $amountCents): string
    {
        $marked = $this->markedInvoice($number, $date, $amountCents);

        preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $marked, $matches, PREG_OFFSET_CAPTURE);
        [$token, $offset] = $matches[1];
        $last = substr($token, -1);

        return substr_replace($marked, $last === 'A' ? 'B' : 'A', $offset + strlen($token) - 1, 1);
    }

    private function file(string $bytes): UploadedFile
    {
        return UploadedFile::fake()->createWithContent('rechnung.pdf', $bytes);
    }

    private function assertNoSideEffects(): void
    {
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 0);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }
}
