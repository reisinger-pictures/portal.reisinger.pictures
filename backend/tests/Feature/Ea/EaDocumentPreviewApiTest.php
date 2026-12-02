<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * #104: `GET /ea/documents/{id}/preview` nutzt denselben entschlüsselten
 * Lesepfad wie der Download, liefert die Bytes aber inline mit dem
 * gespeicherten MIME-Typ und ohne Caching. Brand- und Context-Bindung bleiben
 * unverändert hart (404).
 */
class EaDocumentPreviewApiTest extends EaBookkeepingTestCase
{
    private const PLAIN = '%PDF-1.4 VERTRAULICHER-BELEG-INHALT';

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

    public function test_preview_returns_the_exact_plaintext_inline_without_caching(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, self::PLAIN);

        $response = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/preview");

        $response->assertOk();
        $this->assertSame(self::PLAIN, $response->streamedContent());
        $this->assertSame('application/pdf', $response->headers->get('Content-Type'));

        $disposition = (string) $response->headers->get('Content-Disposition');
        $this->assertStringStartsWith('inline', $disposition);

        $cacheControl = (string) $response->headers->get('Cache-Control');
        $this->assertStringContainsString('no-store', $cacheControl);
    }

    /**
     * #227/#283: die Backend-Antwort der echten authentifizierten Preview darf
     * genau einen SAMEORIGIN-Header tragen. `assertHeader()` liefert bei
     * mehreren Werten nur den ersten und toleriert Duplikate, deshalb zählt
     * dieser Test die Werte. Grenze: der zweite Header am Caddy-Edge entsteht
     * außerhalb von PHPUnit und wird von `scripts/check-csp-policy.sh` geprüft.
     */
    public function test_preview_emits_exactly_one_x_frame_options_header(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, self::PLAIN);

        $response = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/preview");

        $response->assertOk();
        $frameOptions = $response->headers->all('X-Frame-Options');
        $this->assertCount(1, $frameOptions, 'The backend must emit exactly one X-Frame-Options header on the EA preview.');
        $this->assertSame('SAMEORIGIN', $frameOptions[0]);
    }

    public function test_download_keeps_the_attachment_disposition(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, self::PLAIN);

        $response = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/download");

        $response->assertOk();
        $this->assertSame(self::PLAIN, $response->streamedContent());
        $this->assertStringStartsWith('attachment', (string) $response->headers->get('Content-Disposition'));
    }

    public function test_preview_keeps_the_stored_mime_type_for_images(): void
    {
        $token = $this->tokenFor();
        $upload = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-VORSCHAU-BILD',
        ]);
        $upload->assertCreated();
        $id = (int) $upload->json('document.id');

        $response = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$id}/preview");

        $response->assertOk();
        $this->assertSame('image/png', $response->headers->get('Content-Type'));
        $this->assertStringStartsWith('inline', (string) $response->headers->get('Content-Disposition'));
    }

    public function test_preview_requires_authentication(): void
    {
        $this->getJson('/api/management/ea/documents/1/preview')->assertUnauthorized();
    }

    public function test_preview_of_a_foreign_brand_document_is_a_404(): void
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

        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$foreign->id}/preview")
            ->assertNotFound();
    }

    public function test_preview_of_a_missing_file_is_a_404(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, self::PLAIN);
        Storage::disk('local')->delete($document->storage_path);

        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/preview")
            ->assertNotFound();
    }

    public function test_preview_rejects_a_broken_context_binding(): void
    {
        $token = $this->tokenFor();
        $document = $this->upload($token, self::PLAIN);

        // Die Chiffre ist an die Dokument-ID gebunden. Bytes, die für eine
        // andere ID verschlüsselt wurden, dürfen keinen Klartext liefern.
        app(BoundFileEncryption::class)->store(
            $document->storage_path,
            self::PLAIN,
            BrandRegistry::currentId(),
            (string) ($document->id + 1000),
        );

        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/preview")
            ->assertNotFound();
    }

    private function upload(string $token, string $plain): EaDocument
    {
        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', $plain),
            'year' => 2026,
            'month' => 5,
            // #130: die Belegnummer ist Pflicht; aus dem Inhalt abgeleitet,
            // damit mehrere Uploads im Test kollisionsfrei bleiben.
            'receipt_no' => 'R-'.substr(hash('sha256', $plain), 0, 12),
        ]);
        $response->assertCreated();

        return EaDocument::forCurrentBrand()->findOrFail($response->json('document.id'));
    }
}
