<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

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
