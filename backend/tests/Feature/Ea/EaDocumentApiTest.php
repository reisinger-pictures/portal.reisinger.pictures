<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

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
     * Portal #91: Der Monatsbericht als Korrektur-PDF läuft durch dieselbe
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
            'kind_type' => 'Software', 'category' => 'Software',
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

        // Nur der Monatsbericht ist gegated: der Interne Ausgabe bleibt möglich.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', [
                'kind' => 'interne_ausgabe',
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

    public function test_repeat_upload_creates_a_second_document(): void
    {
        $token = $this->tokenFor();
        $payload = ['year' => 2026, 'month' => 5, 'receipt_no' => 'R-DOPPELT'];

        $first = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 test'),
        ]));
        $second = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 test'),
        ]));

        // D-123: kein SHA-Lookup, keine Wiederverwendung — jeder Upload ist ein
        // eigenes Dokument mit eigenem Audit-Eintrag.
        $first->assertCreated();
        $second->assertCreated();
        $this->assertNotSame($first->json('document.id'), $second->json('document.id'));
        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertDatabaseCount('ea_audit_logs', 2);
    }

    public function test_upload_rejects_invalid_mime_and_oversized_files(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('script.txt', 1, 'text/plain'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-TYP',
        ])->assertUnprocessable()->assertJsonValidationErrors('file');

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-GROSS',
        ])->assertUnprocessable()->assertJsonValidationErrors('file');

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
     * D-136: ein Beleg ohne signierte Fassung ist auch im abgeschlossenen
     * Monat löschbar. Das Löschen ist steuerlich relevant und macht den Monat
     * automatisch dirty; die 422-Schreibsperre aus D-97/#94 entfällt.
     */
    public function test_document_for_a_booking_in_a_closed_month_is_deleted_and_marks_it_dirty(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'R-21', 2026, 5);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-21');
        $this->signedMonthlyPdf(2026, 5);
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}")
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_documents', ['id' => $id]);
        $this->assertSame('open', (string) EaMonthlyReport::forCurrentBrand()
            ->where('year', 2026)->where('month', 5)->firstOrFail()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 5], $dirtied->payload['affected_months']);
    }

    /**
     * D-136: eine reine Signaturerfassung ohne gespeicherte signierte
     * Monats-PDF ist kein Nachweis. Der Beleg bleibt löschbar, der offene
     * Monat wird nicht dirty markiert.
     */
    public function test_document_in_a_signature_only_month_is_deleted_without_dirtying(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();
        $this->createEntry($brand, 'R-24', 2026, 5);
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'status' => 'open',
        ]);
        $id = $this->uploadedDocumentId($token, 2026, 5, 'R-24');
        $document = EaDocument::forCurrentBrand()->findOrFail($id);
        EaSignature::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'provider' => 'Externe Signatur', 'status' => 'signed', 'signed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/documents/{$id}")
            ->assertOk();

        $this->assertDatabaseMissing('ea_documents', ['id' => $id]);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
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

    /**
     * #260: the receipt list shows the amount of the bookings that point at the
     * receipt when the receipt itself carries no total. Only the business
     * share counts, and a foreign brand's booking never leaks into the sum.
     */
    public function test_document_list_reports_the_linked_booking_amount_as_total(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand,
            'year' => 2026, 'month' => 11, 'day' => 20,
            'direction' => 'expense', 'kind_type' => 'Versicherung', 'category' => 'Versicherung',
            'business_share' => 100,
            'amount_cents' => 3885, 'business_amount_cents' => 3885,
            'receipt_no' => 'SVS-Q4-2026',
        ]);
        EaEntry::create([
            'brand' => $brand,
            'year' => 2026, 'month' => 11, 'day' => 21,
            'direction' => 'expense', 'kind_type' => 'Reise', 'category' => 'Reise',
            'business_share' => 50,
            'amount_cents' => 4000, 'business_amount_cents' => 2000,
            'receipt_no' => 'SVS-Q4-2026',
        ]);
        $this->createEntry(self::OTHER_BRAND, 'SVS-Q4-2026', 2026, 11);

        $this->uploadedDocumentId($token, 2026, 11, 'SVS-Q4-2026');
        $this->uploadedDocumentId($token, 2026, 11, 'OHNE-BUCHUNG');

        $documents = collect($this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk()
            ->json('documents'));

        $linked = $documents->firstWhere('receipt_no', 'SVS-Q4-2026');
        $this->assertIsArray($linked);
        $this->assertNull($linked['total_cents']);
        $this->assertSame(5885, $linked['linked_total_cents']);

        $alone = $documents->firstWhere('receipt_no', 'OHNE-BUCHUNG');
        $this->assertIsArray($alone);
        $this->assertSame(0, $alone['linked_total_cents']);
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
            'direction' => 'expense', 'kind_type' => 'Porto', 'category' => 'Porto', 'business_share' => 100,
            'amount_cents' => 350, 'business_amount_cents' => 350, 'receipt_no' => $receiptNo,
        ]);
    }
}
