<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * #92 / D-96: Ein SHA-256-Treffer ist nur bei identischen Metadaten idempotent.
 * Weicht Jahr, Monat oder Belegnummer ab, antwortet die API mit 409 und nennt
 * den vorhandenen Beleg — es gibt keine stille Umwidmung. Die Prüfung bleibt
 * brand-scoped.
 */
class EaDocumentConflictApiTest extends EaBookkeepingTestCase
{
    private const PLAIN = '%PDF-1.4 GLEICHER-BELEG';

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    /** @return array<string, string> */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    public function test_identical_bytes_and_metadata_stay_idempotent(): void
    {
        $token = $this->tokenFor();
        $payload = [
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-1',
        ];

        $first = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
        ]));
        $second = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
        ]));

        $first->assertCreated();
        $second->assertCreated();
        $this->assertSame($first->json('document.id'), $second->json('document.id'));
        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_same_bytes_with_a_different_month_are_a_conflict(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, month: 5, receiptNo: 'R-1');

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-1',
        ]);

        $response->assertStatus(409)
            ->assertJsonPath('document_id', $document->id)
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 5)
            ->assertJsonPath('receipt_no', 'R-1');

        $this->assertNotEmpty($response->json('message'));
        $this->assertNotEmpty($response->json('action'));

        // Der vorhandene Beleg bleibt unverändert; es entsteht kein zweiter.
        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertSame(5, (int) $document->refresh()->month);
        $this->assertSame('R-1', $document->receipt_no);
    }

    public function test_same_bytes_with_a_different_receipt_no_are_a_conflict(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, month: 5, receiptNo: 'R-1');

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-2',
        ]);

        $response->assertStatus(409)
            ->assertJsonPath('document_id', $document->id)
            ->assertJsonPath('receipt_no', 'R-1');

        $this->assertSame('R-1', $document->refresh()->receipt_no);
        $this->assertDatabaseCount('ea_documents', 1);
    }

    public function test_same_bytes_with_a_different_year_are_a_conflict(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, month: 5, receiptNo: 'R-1');

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2027,
            'month' => 5,
            'receipt_no' => 'R-1',
        ]);

        $response->assertStatus(409)
            ->assertJsonPath('document_id', $document->id)
            ->assertJsonPath('year', 2026);

        $this->assertSame(2026, (int) $document->refresh()->year);
        $this->assertDatabaseCount('ea_documents', 1);
    }

    public function test_a_document_without_metadata_conflicts_when_the_upload_names_a_month(): void
    {
        $token = $this->tokenFor();

        // #130: Ein Upload ohne Monat/Belegnummer ist nicht mehr möglich. Solche
        // Belege existieren aber als Altbestand und müssen weiterhin als
        // Konflikt erkannt werden, statt still umgewidmet zu werden.
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'original_name' => 'beleg.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/altbestand.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::PLAIN),
            'sha256' => hash('sha256', self::PLAIN),
            'status' => 'uploaded',
        ]);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-1',
        ]);

        $response->assertStatus(409)
            ->assertJsonPath('document_id', $document->id)
            ->assertJsonPath('month', null)
            ->assertJsonPath('receipt_no', null);
    }

    public function test_the_conflict_check_is_brand_scoped(): void
    {
        $token = $this->tokenFor();

        EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-1',
            'original_name' => 'fremd.pdf',
            'storage_path' => 'ea/'.self::OTHER_BRAND.'/fremd.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::PLAIN),
            'sha256' => hash('sha256', self::PLAIN),
            'status' => 'uploaded',
        ]);

        // Gleiche Bytes und gleiche Metadaten, aber ein anderer Brand: der
        // eigene Upload ist kein Konflikt und legt ein eigenes Dokument an.
        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-1',
        ])->assertCreated();

        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }

    private function upload(string $token, int $month, string $receiptNo): EaDocument
    {
        $payload = ['year' => 2026, 'month' => $month, 'receipt_no' => $receiptNo];

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', array_merge($payload, [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
        ]));
        $response->assertCreated();

        return EaDocument::forCurrentBrand()->findOrFail($response->json('document.id'));
    }
}
