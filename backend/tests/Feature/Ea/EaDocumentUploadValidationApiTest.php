<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;

/**
 * #130/D-104: keinen Beleg-Upload ohne Zuordnung.
 *
 * `POST /ea/documents` verlangt Monat und Belegnummer; ein fehlender oder nur
 * aus Leerzeichen bestehender Wert antwortet mit 422 und `{message,error}`.
 * Ein gültiger Upload bleibt unverändert (Metadaten, kein Speicherpfad in der
 * Antwort) und die OCR bleibt danach nutzbar.
 */
class EaDocumentUploadValidationApiTest extends EaBookkeepingTestCase
{
    private const PLAIN = '%PDF-1.4 ZUORDNUNGSBELEG';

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

    public function test_upload_without_a_month_is_rejected(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'receipt_no' => 'R-130',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Ohne Monat und Belegnummer kann der Beleg keiner Buchung zugeordnet werden.')
            ->assertJsonPath('missing', ['month'])
            ->assertJsonMissingPath('document');

        $this->assertStringContainsString('Monat', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_upload_without_a_receipt_no_is_rejected(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Ohne Monat und Belegnummer kann der Beleg keiner Buchung zugeordnet werden.')
            ->assertJsonPath('missing', ['receipt_no'])
            ->assertJsonMissingPath('document');

        $this->assertStringContainsString('Belegnummer', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_upload_with_a_blank_receipt_no_is_rejected(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => '   ',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('missing', ['receipt_no'])
            ->assertJsonMissingPath('document');

        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_a_wrong_file_type_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('notizen.txt', 1, 'text/plain'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-300',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        $this->assertStringContainsString('PDF-, PNG- oder JPEG', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_an_oversized_file_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-300',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Die Datei darf maximal 10 MB groß sein.');
        $this->assertStringContainsString('maximal 10 MB', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_a_valid_upload_keeps_month_and_trimmed_receipt_no_and_stays_ocr_capable(): void
    {
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => "Beleg Nr: R-42\n15.05.2026\nGesamt 10,00 €",
        ));

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => '  R-42  ',
        ]);

        $response->assertCreated();
        $document = $response->json('document');
        $this->assertSame(5, $document['month']);
        $this->assertSame('R-42', $document['receipt_no']);
        $this->assertArrayNotHasKey('storage_path', $document);
        $this->assertArrayNotHasKey('path', $document);

        $stored = EaDocument::forCurrentBrand()->findOrFail($document['id']);
        $this->assertSame(5, (int) $stored->month);
        $this->assertSame('R-42', $stored->receipt_no);
        $this->assertSame('uploaded', $stored->status);
        Storage::disk('local')->assertExists($stored->storage_path);

        // Die OCR bleibt der beratende, asynchrone Folgeschritt; seit #183 wird
        // die Analyse gespeichert statt nur im Browser gehalten.
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/documents/{$stored->id}/ocr")
            ->assertOk()
            ->assertJsonPath('ocr.status', 'unclear')
            ->assertJsonPath('ocr.external_receipt_no', 'R-42')
            ->assertJsonPath('ocr.amount_cents', 1000);
    }

    public function test_validation_stays_brand_scoped(): void
    {
        $token = $this->tokenFor();

        $foreign = EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-130',
            'original_name' => 'fremd.pdf',
            'storage_path' => 'ea/'.self::OTHER_BRAND.'/fremd.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::PLAIN),
            'sha256' => hash('sha256', self::PLAIN),
            'status' => 'uploaded',
        ]);

        // Die fehlende Zuordnung wird auch dann abgelehnt, wenn ein fremder
        // Brand die gleichen Bytes bereits mit Metadaten gespeichert hat.
        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'receipt_no' => 'R-130',
        ])->assertUnprocessable();

        $this->assertDatabaseCount('ea_documents', 1);

        // D-123: Der SHA wird nicht ausgewertet; der eigene Upload bleibt
        // brand-scoped und legt sein eigenes Dokument an.
        $created = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-130',
        ]);

        $created->assertCreated();
        $this->assertNotSame($foreign->id, (int) $created->json('document.id'));
        $this->assertDatabaseHas('ea_documents', [
            'id' => (int) $created->json('document.id'),
            'brand' => BrandRegistry::currentId(),
        ]);
        $this->assertSame(2, EaDocument::count());
        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }
}
