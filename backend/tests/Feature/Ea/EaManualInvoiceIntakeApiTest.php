<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Services\Ea\EaInvoiceMarkerService;
use App\Services\Ea\EaPdfFingerprintService;
use App\Services\Ea\EaReceiptOcrService;
use App\Services\OfferTokenService;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * EAR · Dokumenteneinstufung und Rechnungsübernahme über die API (D-132).
 *
 * Der Client liefert ausschließlich die Datei; jede Entscheidung wird auf dem
 * Server neu getroffen. Kein Angebot, kein fremder oder veränderter Marker
 * und kein signiertes Berichtigungs-PDF darf eine Einnahme erzeugen.
 */
class EaManualInvoiceIntakeApiTest extends EaBookkeepingTestCase
{
    private const PDF = "%PDF-1.4 intake api\n%%EOF";

    private const CLASSIFY = '/api/management/ea/documents/intake/classify';

    private const TAKEOVER = '/api/management/ea/documents/intake/manual-invoice';

    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();

        app()->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            null,
            null,
            static fn (string $bytes): string => 'Summe 1.234,56 EUR am 14.04.2026',
        ));
    }

    public function test_upload_books_exactly_one_income_with_integer_cents(): void
    {
        $token = $this->tokenFor();

        $response = $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-201', '2026-04-14', 14900));

        $response->assertOk()
            ->assertJsonPath('status', 'booked')
            ->assertJsonPath('invoice_number', 'R-2026-201')
            ->assertJsonPath('amount_cents', 14900)
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 4)
            ->assertJsonPath('day', 14);
        $this->assertIsInt($response->json('amount_cents'));

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertDatabaseHas('ea_entries', [
            'direction' => 'income',
            'external_id' => 'invoice:R-2026-201',
            'receipt_no' => 'R-2026-201',
            'amount_cents' => 14900,
            'business_amount_cents' => 14900,
            'year' => 2026,
            'month' => 4,
            'day' => 14,
            'brand' => BrandRegistry::currentId(),
        ]);
        $this->assertDatabaseCount('ea_documents', 1);
        $document = EaDocument::forCurrentBrand()->firstOrFail();
        $this->assertSame('R-2026-201', $document->receipt_no);
        Storage::disk('local')->assertExists($document->storage_path);
    }

    public function test_a_reupload_is_a_noop_without_a_conflict(): void
    {
        $token = $this->tokenFor();
        $bytes = $this->markedInvoice('R-2026-202', '2026-04-14', 14900);

        $this->postFile(self::TAKEOVER, $token, $bytes)->assertOk()->assertJsonPath('status', 'booked');
        $this->postFile(self::TAKEOVER, $token, $bytes)->assertOk()->assertJsonPath('status', 'replay');

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'invoice_takeover_conflict']);
    }

    public function test_a_conflicting_payload_is_audited_without_overwriting_the_booking(): void
    {
        $token = $this->tokenFor();

        $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-203', '2026-04-14', 14900))
            ->assertOk()
            ->assertJsonPath('status', 'booked');

        $conflicting = $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-203', '2026-04-14', 15900));
        $conflicting->assertUnprocessable()
            ->assertJsonPath('error', 'doppelte Nummer mit abweichenden Daten: Die bestehende Buchung bleibt unverändert.');

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertDatabaseHas('ea_entries', [
            'external_id' => 'invoice:R-2026-203',
            'amount_cents' => 14900,
            'business_amount_cents' => 14900,
        ]);
        $audit = EaAuditLog::query()->where('action', 'invoice_takeover_conflict')->firstOrFail();
        $this->assertSame(15900, $audit->payload['amount_cents']);
        $this->assertSame('invoice:R-2026-203', $audit->payload['external_id']);
    }

    public function test_an_offer_marker_never_books(): void
    {
        $token = $this->tokenFor();
        $offer = app(OfferTokenService::class)->issue(['customer_name' => 'Angebot']);
        $bytes = self::PDF."\n%OFFER_JWT:{$offer}%\n";

        $this->postFile(self::CLASSIFY, $token, $bytes)->assertOk()->assertJsonPath('kind', 'preview');
        $this->postFile(self::TAKEOVER, $token, $bytes)->assertUnprocessable();

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_a_tampered_marker_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();
        $bytes = $this->markedInvoice('R-2026-204', '2026-04-14', 5000);

        preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $bytes, $matches, PREG_OFFSET_CAPTURE);
        [$jwt, $offset] = $matches[1];
        $last = substr($jwt, -1);
        $tampered = substr_replace($bytes, $last === 'A' ? 'B' : 'A', $offset + strlen($jwt) - 1, 1);

        $this->postFile(self::CLASSIFY, $token, $tampered)
            ->assertOk()
            ->assertJsonPath('kind', 'preview')
            ->assertJsonPath('reason_code', 'marker_modified');

        $this->postFile(self::TAKEOVER, $token, $tampered)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Signatur verändert: Der Rechnungsmarker ist verändert oder nicht mehr gültig.');

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_a_foreign_brand_marker_is_rejected_as_a_foreign_document(): void
    {
        $token = $this->tokenFor();
        $bytes = $this->markedInvoice('R-2026-205', '2026-04-14', 5000, 'srp');

        $this->postFile(self::CLASSIFY, $token, $bytes)
            ->assertOk()
            ->assertJsonPath('kind', 'preview')
            ->assertJsonPath('reason_code', 'marker_foreign');

        $this->postFile(self::TAKEOVER, $token, $bytes)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'fremder Beleg: Der Marker gehört zu einem Angebot oder zu einer anderen Marke.');

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_an_eurdoc_marker_routes_to_signature_without_booking(): void
    {
        $token = $this->tokenFor();
        $fingerprints = app(EaPdfFingerprintService::class);
        $bytes = $fingerprints->appendMarker(
            self::PDF,
            $fingerprints->issueMarker(BrandRegistry::currentId(), 'monthly', 2026, 5, hash('sha256', self::PDF)),
        );

        $classified = $this->postFile(self::CLASSIFY, $token, $bytes);
        $classified->assertOk()->assertJsonPath('kind', 'signed_document');
        $this->assertSame('monthly', $classified->json('fingerprint.kind'));
        $this->assertSame(hash('sha256', self::PDF), $classified->json('fingerprint.pre_marker_sha256'));

        $this->postFile(self::TAKEOVER, $token, $bytes)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'fremder Beleg: Diese Datei ist ein signiertes Portal-Dokument und keine Rechnung.');

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_an_unknown_file_returns_preview_without_side_effects(): void
    {
        $token = $this->tokenFor();

        $classified = $this->postFile(self::CLASSIFY, $token, self::PDF);
        $classified->assertOk()
            ->assertJsonPath('kind', 'preview')
            ->assertJsonPath('filename', 'rechnung.pdf')
            ->assertJsonPath('mime', 'application/pdf')
            ->assertJsonPath('booking_source', null)
            ->assertJsonPath('suggestions.is_suggestion', true)
            ->assertJsonPath('suggestions.amount_cents', 123456);
        $this->assertIsInt($classified->json('suggestions.amount_cents'));

        $this->postFile(self::TAKEOVER, $token, self::PDF)->assertUnprocessable();

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_audit_logs', 0);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_a_wrong_file_type_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post(self::CLASSIFY, [
            'file' => UploadedFile::fake()->create('notizen.txt', 1, 'text/plain'),
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        $this->assertStringContainsString('PDF-, PNG- oder JPEG', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_an_oversized_file_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post(self::CLASSIFY, [
            'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Die Datei darf maximal 10 MB groß sein.');
        $this->assertStringContainsString('maximal 10 MB', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_amounts_stay_whole_cents_in_request_response_and_booking(): void
    {
        $token = $this->tokenFor();
        $amount = 2_147_483_647;

        $classified = $this->postFile(self::CLASSIFY, $token, $this->markedInvoice('R-2026-206', '2026-04-14', $amount));
        $classified->assertOk()->assertJsonPath('amount_cents', $amount);
        $this->assertIsInt($classified->json('amount_cents'));

        $takenOver = $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-206', '2026-04-14', $amount));
        $takenOver->assertOk()->assertJsonPath('amount_cents', $amount);
        $this->assertIsInt($takenOver->json('amount_cents'));

        $this->assertDatabaseHas('ea_entries', [
            'external_id' => 'invoice:R-2026-206',
            'amount_cents' => $amount,
            'business_amount_cents' => $amount,
        ]);
    }

    /** D-136: die Übernahme bleibt möglich und markiert den Monat dirty. */
    public function test_a_closed_month_accepts_the_takeover_and_marks_it_dirty(): void
    {
        $token = $this->tokenFor();
        $this->signedMonthlyPdf(2026, 4);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 4,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-207', '2026-04-14', 14900))
            ->assertOk()
            ->assertJsonPath('status', 'booked');

        // Ein Dokument ist die Nachweis-PDF, eines die übernommene Rechnung.
        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame('open', (string) EaMonthlyReport::forCurrentBrand()
            ->where('year', 2026)->where('month', 4)->firstOrFail()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 4], $dirtied->payload['affected_months']);
    }

    /** D-136: eine Signaturerfassung ohne Nachweis-PDF sperrt nicht und markiert nicht dirty. */
    public function test_a_signature_only_month_allows_the_takeover_without_dirtying(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 4, 'status' => 'open',
        ]);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 4,
            'provider' => 'Externe Signatur', 'status' => 'signed', 'signed_at' => now(),
        ]);

        $this->postFile(self::TAKEOVER, $token, $this->markedInvoice('R-2026-208', '2026-04-14', 14900))
            ->assertOk()
            ->assertJsonPath('status', 'booked');

        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    /** D-136: ein Replay ist weiterhin ein No-Op ohne Neubuchung — auch im geschlossenen Monat. */
    public function test_a_replay_into_a_newly_closed_month_stays_a_no_op(): void
    {
        $token = $this->tokenFor();
        $bytes = $this->markedInvoice('R-2026-209', '2026-04-14', 14900);
        $this->signedMonthlyPdf(2026, 4);

        $this->postFile(self::TAKEOVER, $token, $bytes)->assertOk()->assertJsonPath('status', 'booked');
        $document = EaDocument::forCurrentBrand()->where('receipt_no', 'R-2026-209')->firstOrFail();

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 4,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        $this->postFile(self::TAKEOVER, $token, $bytes)
            ->assertOk()
            ->assertJsonPath('status', 'replay');

        $this->assertDatabaseCount('ea_entries', 1);
        // Nachweis-PDF und Rechnungsbeleg bleiben unverändert erhalten.
        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertDatabaseHas('ea_documents', ['id' => $document->id, 'receipt_no' => 'R-2026-209']);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    private function postFile(string $path, string $token, string $bytes): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post($path, [
            'file' => UploadedFile::fake()->createWithContent('rechnung.pdf', $bytes),
        ]);
    }

    private function markedInvoice(
        string $number,
        string $date,
        int $amountCents,
        ?string $brand = null,
    ): string {
        $markers = app(EaInvoiceMarkerService::class);

        return $markers->append(
            self::PDF,
            $markers->issue($brand ?? BrandRegistry::currentId(), $number, $date, $amountCents),
        );
    }
}
