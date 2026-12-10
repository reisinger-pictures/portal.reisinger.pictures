<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Services\Ea\EaReceiptOcrService;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * EAR · #403 Duplikat-Vorschau: „bestehende verwenden" verknüpft die neue
 * Buchung über die Belegnummer mit dem vorhandenen Beleg (kein zweiter
 * Speicherplatz, kein zweiter Beleg); „neue Datei behalten" ist der reguläre
 * Upload und erzeugt ein eigenes Dokument. Die Auswahl selbst geschieht in
 * der Vorschau — hier wird der Schreibpfad geprüft, den die Auswahl auslöst.
 */
class EaDuplicateDocumentApiTest extends EaBookkeepingTestCase
{
    private const BYTES = '%PDF-1.4 gleicher-beleg';

    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => 'Summe 149,00 EUR am 14.04.2026',
        ));
    }

    /**
     * @return array<string, string>
     */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    private function uploadDocument(string $token, string $bytes, string $name, string $receiptNo): int
    {
        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->createWithContent($name, $bytes),
            'year' => 2026,
            'month' => 4,
            'receipt_no' => $receiptNo,
        ]);
        $response->assertCreated();

        return (int) $response->json('document.id');
    }

    public function test_using_the_existing_document_links_the_entry_without_a_second_document_or_file(): void
    {
        $token = $this->tokenFor();
        $documentId = $this->uploadDocument($token, self::BYTES, 'beleg.pdf', 'R-DUP-1');
        $filesBefore = Storage::disk('local')->allFiles();

        $this->assertDatabaseCount('ea_documents', 1);

        // „Bestehende verwenden": die neue Buchung trägt die Belegnummer des
        // vorhandenen Belegs; ein Upload findet nicht statt.
        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/entries', [
            'year' => 2026,
            'month' => 4,
            'day' => 14,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'Gleiche Software wie im vorhandenen Beleg',
            'business_share' => 100,
            'amount_cents' => 14900,
            'receipt_no' => 'R-DUP-1',
        ]);
        $created->assertCreated();
        $entryId = (int) ($created->json('entry.id') ?? $created->json('id'));

        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertSame($filesBefore, Storage::disk('local')->allFiles());

        $documents = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk()
            ->json('documents');
        $linked = collect($documents)->firstWhere('id', $documentId);
        $this->assertNotNull($linked);
        $this->assertContains($entryId, $linked['linked_entry_ids']);
    }

    public function test_keeping_the_new_file_creates_its_own_document(): void
    {
        $token = $this->tokenFor();
        $firstId = $this->uploadDocument($token, self::BYTES, 'beleg.pdf', 'R-DUP-2');

        // „Neue Datei behalten": regulärer Upload, eigenes Dokument, eigener Speicherplatz.
        $secondId = $this->uploadDocument($token, self::BYTES."\nnoch einmal behalten", 'beleg-2.pdf', 'R-DUP-2');

        $this->assertNotSame($firstId, $secondId);
        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertCount(
            2,
            EaDocument::forCurrentBrand()->where('receipt_no', 'R-DUP-2')->get(),
        );
        $this->assertCount(2, Storage::disk('local')->allFiles());
    }
}
