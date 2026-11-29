<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * #92 / D-123: Derselbe Beleginhalt darf mehrfach importiert werden.
 *
 * Jeder Upload erzeugt ein eigenes Dokument mit eigenem Speicherpfad und
 * eigenem Audit-Eintrag. Es gibt keinen SHA-Lookup, keinen 409 und keine
 * Wiederverwendung oder Umwidmung eines vorhandenen Belegs. Die Pflichtfelder
 * aus D-106 und die Brand-Isolation bleiben bestehen.
 */
class EaDocumentRepeatUploadApiTest extends EaBookkeepingTestCase
{
    private const PLAIN = '%PDF-1.4 GLEICHER-BELEG';

    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    /** @return array<string, string> */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function upload(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post(
            '/api/management/ea/documents',
            array_merge([
                'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
                'year' => 2026,
                'month' => 5,
                'receipt_no' => 'R-1',
            ], $overrides),
        );
    }

    public function test_identical_uploads_create_two_documents_with_their_own_files(): void
    {
        $token = $this->tokenFor();

        $first = $this->upload($token);
        $second = $this->upload($token);

        $first->assertCreated();
        $second->assertCreated();

        $firstId = (int) $first->json('document.id');
        $secondId = (int) $second->json('document.id');
        $this->assertNotSame($firstId, $secondId);
        $this->assertSame($first->json('document.sha256'), $second->json('document.sha256'));
        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertDatabaseCount('ea_audit_logs', 2);
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'uploaded', 'subject_id' => $firstId]);
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'uploaded', 'subject_id' => $secondId]);

        $brand = BrandRegistry::currentId();
        $sha256 = hash('sha256', self::PLAIN);
        $firstDocument = EaDocument::forCurrentBrand()->findOrFail($firstId);
        $secondDocument = EaDocument::forCurrentBrand()->findOrFail($secondId);

        $this->assertSame("ea/{$brand}/{$firstId}/{$sha256}.pdf", $firstDocument->storage_path);
        $this->assertSame("ea/{$brand}/{$secondId}/{$sha256}.pdf", $secondDocument->storage_path);
        Storage::disk('local')->assertExists($firstDocument->storage_path);
        Storage::disk('local')->assertExists($secondDocument->storage_path);

        foreach ([$firstDocument, $secondDocument] as $document) {
            $download = $this->withHeaders($this->bearer($token))
                ->get("/api/management/ea/documents/{$document->id}/download");
            $download->assertOk();
            $this->assertSame(self::PLAIN, $download->streamedContent());

            $preview = $this->withHeaders($this->bearer($token))
                ->get("/api/management/ea/documents/{$document->id}/preview");
            $preview->assertOk();
            $this->assertSame(self::PLAIN, $preview->streamedContent());
        }
    }

    public function test_identical_bytes_with_other_metadata_are_neither_rejected_nor_rewritten(): void
    {
        $token = $this->tokenFor();

        $first = $this->upload($token, ['month' => 5, 'receipt_no' => 'R-1']);
        $second = $this->upload($token, ['month' => 6, 'receipt_no' => 'R-2']);

        $first->assertCreated();
        $second->assertCreated();
        $this->assertNotSame($first->json('document.id'), $second->json('document.id'));

        $firstDocument = EaDocument::forCurrentBrand()->findOrFail($first->json('document.id'));
        $secondDocument = EaDocument::forCurrentBrand()->findOrFail($second->json('document.id'));

        // Keine stille Umwidmung: jede Zeile behält die Metadaten ihres Uploads.
        $this->assertSame(5, (int) $firstDocument->month);
        $this->assertSame('R-1', $firstDocument->receipt_no);
        $this->assertSame(6, (int) $secondDocument->month);
        $this->assertSame('R-2', $secondDocument->receipt_no);
        $this->assertDatabaseCount('ea_documents', 2);
    }

    public function test_the_repeat_upload_is_brand_scoped(): void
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
        // eigene Upload bleibt brand-scoped und legt ein eigenes Dokument an.
        $created = $this->upload($token);
        $created->assertCreated();

        $this->assertDatabaseCount('ea_documents', 2);
        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
        $this->assertDatabaseHas('ea_documents', [
            'id' => (int) $created->json('document.id'),
            'brand' => BrandRegistry::currentId(),
        ]);
    }

    public function test_month_and_receipt_no_remain_required(): void
    {
        $token = $this->tokenFor();

        $this->upload($token, ['month' => null])
            ->assertUnprocessable()
            ->assertJsonPath('missing', ['month']);

        $this->upload($token, ['receipt_no' => '   '])
            ->assertUnprocessable()
            ->assertJsonPath('missing', ['receipt_no']);

        $this->assertDatabaseCount('ea_documents', 0);
    }

    /**
     * Der Aufräumpfad hinter `storeDocument()`: scheitert die Chiffre-Persistenz
     * nach dem Anlegen der Zeile, bleibt weder ein Dokument noch ein
     * Audit-Eintrag oder eine halb geschriebene Datei zurück.
     */
    public function test_a_failed_encryption_leaves_no_document_behind(): void
    {
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        // Ein Dateiname dort, wo die Verschlüsselung das Dokumentverzeichnis
        // erwartet: der Schreibvorgang scheitert nach dem Anlegen der Zeile.
        Storage::disk('local')->put('ea/'.$brand, 'blocked');

        $this->upload($token)->assertStatus(500);

        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_audit_logs', 0);
        $this->assertSame(['ea/'.$brand], Storage::disk('local')->allFiles());
    }
}
