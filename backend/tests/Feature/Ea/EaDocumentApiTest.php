<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use RuntimeException;

class EaDocumentApiTest extends EaBookkeepingTestCase
{
    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    /**
     * Portal #91: Der Monatsbericht als Berichtigungs-PDF läuft durch dieselbe
     * Vollständigkeitsprüfung wie `GET /ea/pdf/month`. Sonst entstünde aus
     * einem unvollständigen Monat über den Signatur-Upload eine signierte
     * Monatsfassung, die der PDF-Endpunkt verweigert. Andere Kinds bleiben
     * unverändert.
     */
    public function test_monthly_correction_requires_a_complete_month(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'R-OFFEN',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'monthly',
                'year' => 2026,
                'month' => 5,
            ])
            ->assertUnprocessable()
            ->assertJsonPath('action', 'missing_receipts')
            ->assertJsonPath('error', 'Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.')
            ->assertJsonPath('missing_receipts', ['R-OFFEN'])
            ->assertJsonPath('count', 1);

        $this->assertDatabaseCount('ea_documents', 0);

        // Nur der Monatsbericht ist gegated: der Eigenbeleg bleibt möglich.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'eigenbeleg',
                'year' => 2026,
                'month' => 5,
            ])
            ->assertCreated();

        EaDocument::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OFFEN',
            'original_name' => 'beleg.pdf',
            'storage_path' => 'ea/'.$brand.'/beleg.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'beleg'),
            'status' => 'uploaded',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'monthly',
                'year' => 2026,
                'month' => 5,
            ])
            ->assertCreated()
            ->assertJsonPath('document.month', 5);
    }

    public function test_documents_require_authentication(): void
    {
        $this->getJson('/api/management/ea/documents')->assertUnauthorized();
    }

    public function test_upload_stores_a_private_file_and_never_leaks_its_path(): void
    {
        $token = $this->tokenFor();
        $file = UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf');

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => $file,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-100',
        ]);

        $response->assertCreated();
        $document = $response->json('document');
        $this->assertArrayNotHasKey('storage_path', $document);
        $this->assertArrayNotHasKey('path', $document);
        $this->assertSame('beleg.pdf', $document['original_name']);
        $this->assertSame('R-100', $document['receipt_no']);
        $this->assertNotEmpty($document['sha256']);

        $stored = EaDocument::forCurrentBrand()->findOrFail($document['id']);
        Storage::disk('local')->assertExists($stored->storage_path);
        $this->assertStringStartsWith('ea/'.BrandRegistry::currentId().'/', $stored->storage_path);
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'uploaded', 'subject_type' => 'ea_document']);
    }

    public function test_ocr_returns_advisory_hints_for_an_image_receipt(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => "Beleg Nr: R-2026-42\n15.05.2026\nGesamt 1.234,56 €",
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OCR-BILD',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', true);
        $response->assertJsonPath('ocr.receipt_no', 'R-2026-42');
        $response->assertJsonPath('ocr.date', '2026-05-15');
        $response->assertJsonPath('ocr.amount_cents', 123456);
    }

    public function test_ocr_returns_advisory_hints_for_a_pdf_receipt(): void
    {
        $token = $this->tokenFor();
        $seen = [];
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static function (string $bytes) use (&$seen): string {
                $seen['runner'] = $bytes;

                return "Beleg Nr: R-2026-77\n02.06.2026\nGesamt 42,50 €";
            },
            static function (string $bytes) use (&$seen): array {
                $seen['rasteriser'] = $bytes;

                return ['png' => "\x89PNG raster page 1", 'failure' => null];
            },
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 OCR-Beleg'),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-OCR-PDF',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', true);
        $response->assertJsonPath('ocr.receipt_no', 'R-2026-77');
        $response->assertJsonPath('ocr.date', '2026-06-02');
        $response->assertJsonPath('ocr.amount_cents', 4250);

        // Der Rasteriser bekommt die entschlüsselten PDF-Bytes, Tesseract die
        // PNG-Bytes — nicht umgekehrt.
        $this->assertSame('%PDF-1.4 OCR-Beleg', $seen['rasteriser']);
        $this->assertSame("\x89PNG raster page 1", $seen['runner']);

        // Beratend heißt: kein Schreibpfad. Nur der Upload-Audit-Eintrag existiert,
        // keine Buchung, kein weiterer Audit-Eintrag und kein geänderter Beleg.
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
        $document = EaDocument::forCurrentBrand()->findOrFail($id);
        $this->assertSame('uploaded', $document->status);
        $this->assertSame('R-OCR-PDF', $document->receipt_no);
        Storage::disk('local')->assertExists($document->storage_path);
    }

    public function test_ocr_reports_a_pdf_specific_reason_when_the_pdf_cannot_be_processed(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => 'unreachable',
            static fn (string $bytes): array => ['png' => null, 'failure' => 'raster'],
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OCR-PDF-KAPUTT',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', false);
        $reason = (string) $response->json('ocr.reason');
        $this->assertStringContainsString('PDF-Beleg', $reason);
        $this->assertStringContainsString('verschlüsselt oder beschädigt', $reason);
        $this->assertStringNotContainsString('OCR ist nur für Bildbelege', $reason);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_ocr_reports_a_truthful_reason_for_a_readable_pdf_without_text(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): ?string => null,
            static fn (string $bytes): array => ['png' => "\x89PNG raster page 1", 'failure' => null],
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OCR-PDF-LEER',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', false);
        $reason = (string) $response->json('ocr.reason');
        $this->assertStringContainsString('keinen erkennbaren Text', $reason);
        $this->assertStringNotContainsString('verschlüsselt oder beschädigt', $reason);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_ocr_reports_a_missing_ocr_environment_for_a_readable_pdf(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => throw new RuntimeException('tesseract not installed'),
            static fn (string $bytes): array => ['png' => "\x89PNG raster page 1", 'failure' => null],
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OCR-PDF-UMGEBUNG',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', false);
        $response->assertJsonPath('ocr.reason', 'OCR ist in dieser Umgebung nicht verfügbar.');
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_ocr_reports_a_too_large_raster_with_its_own_reason(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => 'unreachable',
            static fn (string $bytes): array => ['png' => null, 'failure' => 'too_large'],
        ));
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 10, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OCR-PDF-GROSS',
        ]);
        $id = $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->postJson("/api/management/ea/documents/{$id}/ocr");

        $response->assertOk();
        $response->assertJsonPath('ocr.supported', false);
        $reason = (string) $response->json('ocr.reason');
        $this->assertStringContainsString('zu groß für OCR', $reason);
        $this->assertStringNotContainsString('verschlüsselt oder beschädigt', $reason);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_duplicate_upload_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $payload = ['year' => 2026, 'month' => 5, 'receipt_no' => 'R-DOPPELT'];

        $first = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 test'),
        ]));
        $second = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 test'),
        ]));

        $first->assertCreated();
        $second->assertCreated();
        $this->assertSame($first->json('document.id'), $second->json('document.id'));
        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_upload_rejects_invalid_mime_and_oversized_files(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('script.txt', 1, 'text/plain'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-TYP',
        ])->assertUnprocessable();

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-GROSS',
        ])->assertUnprocessable();

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('beleg.pdf', 1, 'application/pdf'),
            'year' => 2025,
            'month' => 5,
            'receipt_no' => 'R-JAHR',
        ])->assertUnprocessable();

        $this->assertDatabaseCount('ea_documents', 0);
    }

    public function test_download_and_delete_are_authenticated_and_brand_scoped(): void
    {
        $token = $this->tokenFor();

        $foreign = EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'original_name' => 'fremd.pdf',
            'storage_path' => 'ea/srp/fremd.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 5,
            'sha256' => str_repeat('f', 64),
        ]);

        $this->getJson("/api/management/ea/documents/{$foreign->id}/download")->assertUnauthorized();
        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$foreign->id}/download")
            ->assertNotFound();
        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$foreign->id}")
            ->assertNotFound();

        $file = UploadedFile::fake()->createWithContent('eigen.pdf', '%PDF-1.4 eigen');
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => $file, 'year' => 2026, 'month' => 5, 'receipt_no' => 'R-EIGEN',
        ]);
        $id = $upload->json('document.id');
        $storagePath = EaDocument::forCurrentBrand()->findOrFail($id)->storage_path;

        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$id}/download")
            ->assertOk();

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}")
            ->assertOk();

        $this->assertDatabaseMissing('ea_documents', ['id' => $id]);
        Storage::disk('local')->assertMissing($storagePath);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'deleted', 'subject_type' => 'ea_document', 'subject_id' => $id,
        ]);
    }

    public function test_signed_document_cannot_be_deleted_and_keeps_its_evidence(): void
    {
        $token = $this->tokenFor();
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-20');
        $document = EaDocument::forCurrentBrand()->findOrFail($id);

        $document->update([
            'status' => 'signed',
            'signed_storage_path' => 'ea/'.BrandRegistry::currentId().'/signed/'.$id.'/signiert.pdf',
            'signed_sha256' => str_repeat('a', 64),
            'signed_size_bytes' => 128,
            'signed_at' => now(),
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}");

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Ein Beleg mit signierter Fassung kann nicht gelöscht werden.');
        $this->assertNotEmpty($response->json('action'));
        $this->assertDatabaseHas('ea_documents', ['id' => $id, 'status' => 'signed']);
        Storage::disk('local')->assertExists($document->storage_path);
    }

    /**
     * D-97/#94: Der zentrale Schreibschutz antwortet vor dem Controller. Der
     * Upload muss deshalb vor dem Abschluss passieren; der Beleg selbst bleibt
     * als Nachweis erhalten.
     */
    public function test_document_for_a_booking_in_a_closed_month_cannot_be_deleted(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'R-21', 2026, 5);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-21');
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}");

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Der Monat 05/2026 ist abgeschlossen oder signiert; Buchungen, Belege, Stunden, Wareneingänge und Anlagen dieses Monats sind gesperrt.')
            ->assertJsonPath('locked', 'closed');
        $this->assertDatabaseHas('ea_documents', ['id' => $id]);
    }

    /**
     * D-97/#94: Ein signierter Monat ist ebenso gesperrt; der Guard antwortet
     * vor dem Controller, der Beleg bleibt als Nachweis erhalten.
     */
    public function test_document_for_a_booking_in_a_signed_open_month_cannot_be_deleted(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'R-24', 2026, 5);
        // Der Monat ist offen, aber bereits als extern signiert erfasst.
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'open',
        ]);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-24');
        $document = EaDocument::forCurrentBrand()->findOrFail($id);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'provider' => 'Externe Signatur', 'status' => 'signed', 'signed_at' => now(),
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}");

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Der Monat 05/2026 ist abgeschlossen oder signiert; Buchungen, Belege, Stunden, Wareneingänge und Anlagen dieses Monats sind gesperrt.')
            ->assertJsonPath('locked', 'signed');
        $this->assertDatabaseHas('ea_documents', ['id' => $id]);
        Storage::disk('local')->assertExists($document->storage_path);
    }

    public function test_linked_document_in_an_open_month_is_deleted_with_audit_and_storage_cleanup(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'R-22', 2026, 5);
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'open',
        ]);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-22');
        $document = EaDocument::forCurrentBrand()->findOrFail($id);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}")
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_documents', ['id' => $id]);
        Storage::disk('local')->assertMissing($document->storage_path);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'deleted', 'subject_type' => 'ea_document', 'subject_id' => $id,
        ]);
    }

    public function test_delete_guard_does_not_treat_foreign_bookings_as_evidence(): void
    {
        $token = $this->tokenFor();
        $this->createEntry(self::OTHER_BRAND, 'R-23', 2026, 5);
        EaMonthlyReport::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-23');

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}")
            ->assertOk();

        $this->assertDatabaseMissing('ea_documents', ['id' => $id]);
        $this->assertDatabaseCount('ea_entries', 1);
    }

    private function uploadedDocumentId(string $token, int $year, int $month, string $receiptNo): int
    {
        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 '.$receiptNo),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
        ]);
        $response->assertCreated();

        return (int) $response->json('document.id');
    }

    private function createEntry(string $brand, string $receiptNo, int $year, int $month): EaEntry
    {
        return EaEntry::create([
            'brand' => $brand,
            'year' => $year, 'month' => $month, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Porto', 'business_share' => 100,
            'amount_cents' => 350, 'business_amount_cents' => 350, 'receipt_no' => $receiptNo,
        ]);
    }
}
