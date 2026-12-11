<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaDocument;
use App\Services\Ea\EaInvoiceMarkerService;
use App\Services\Ea\EaPdfFingerprintService;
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
        // Ohne `asset_id` bleibt die Antwort rückwärtskompatibel: keine
        // additiven `attached`/`already_linked`-Felder.
        $response->assertJsonMissingPath('attached');
        $response->assertJsonMissingPath('already_linked');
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

    /**
     * Owner-Entscheidung 2026-12-10: Ein mit dem Gut erstellter Beleg wird
     * nummerlos hochgeladen und an das Gut gebunden; die Systemnummer folgt
     * erst in der Abschlussvorbereitung des Buchungsjahrs.
     */
    public function test_an_asset_bound_upload_without_a_receipt_no_is_stored_numberless_and_linked(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
        ]);

        $response->assertCreated()
            ->assertJsonPath('document.receipt_no', null)
            ->assertJsonPath('document.month', 5)
            ->assertJsonPath('document.year', 2026)
            ->assertJsonPath('attached', true)
            ->assertJsonPath('already_linked', false);

        $documentId = (int) $response->json('document.id');
        $this->assertDatabaseHas('ea_documents', [
            'id' => $documentId,
            'brand' => BrandRegistry::currentId(),
            'receipt_no' => null,
        ]);
        $this->assertDatabaseHas('ea_asset_documents', [
            'brand' => BrandRegistry::currentId(),
            'ea_asset_id' => $asset->id,
            'ea_document_id' => $documentId,
        ]);
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()->count());
        $this->assertDatabaseHas('ea_audit_logs', [
            'brand' => BrandRegistry::currentId(),
            'action' => 'document_attached',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    /**
     * #391: der Receipt-first-Anlagepfad lädt über `/documents/ocr` mit
     * `asset_id` hoch — nummerlos (`receipt_no: null`), direkt am neuen Gut
     * verknüpft; die Nummer folgt erst in der Abschlussvorbereitung (#384).
     * Zusätzlich wird ein fremdes `asset_id` auch auf diesem Endpunkt mit
     * deutscher 422 ohne Belegzeile abgewiesen (Brand-Isolation).
     */
    public function test_an_asset_bound_ocr_upload_is_stored_numberless_and_linked(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
        ]);

        $response->assertCreated()
            ->assertJsonPath('document.receipt_no', null)
            ->assertJsonPath('attached', true)
            ->assertJsonPath('already_linked', false);

        $documentId = (int) $response->json('document.id');
        $this->assertDatabaseHas('ea_documents', [
            'id' => $documentId,
            'receipt_no' => null,
        ]);
        $this->assertDatabaseHas('ea_asset_documents', [
            'ea_asset_id' => $asset->id,
            'ea_document_id' => $documentId,
        ]);
    }

    public function test_a_foreign_asset_id_is_also_rejected_on_the_ocr_upload_without_persisting(): void
    {
        $token = $this->tokenFor();
        $foreign = $this->makeAsset(self::OTHER_BRAND);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $foreign->id,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Das ausgewählte Gut wurde nicht gefunden.')
            ->assertJsonMissingPath('document');
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_an_asset_bound_upload_without_a_month_is_rejected(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'asset_id' => $asset->id,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('missing', ['month'])
            ->assertJsonMissingPath('document');
        $this->assertStringContainsString('Monat', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_an_asset_bound_upload_with_a_receipt_no_stores_it_verbatim(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
            'receipt_no' => '  LIEFER-123  ',
        ]);

        $response->assertCreated()
            ->assertJsonPath('document.receipt_no', 'LIEFER-123')
            ->assertJsonPath('attached', true)
            ->assertJsonPath('already_linked', false);
        $this->assertDatabaseHas('ea_documents', [
            'id' => (int) $response->json('document.id'),
            'receipt_no' => 'LIEFER-123',
        ]);
        $this->assertDatabaseHas('ea_asset_documents', [
            'ea_asset_id' => $asset->id,
            'ea_document_id' => (int) $response->json('document.id'),
        ]);
    }

    /** #442: asset-gebundener Upload an ein ausgeschiedenes Gut → 422, nichts persistiert. */
    public function test_an_asset_bound_upload_to_a_disposed_asset_is_rejected_without_persisting(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();
        $asset->update(['status' => 'disposed', 'disposed_on' => '2026-06-30']);

        foreach (['/api/management/ea/documents', '/api/management/ea/documents/ocr'] as $path) {
            $response = $this->withHeaders($this->uploadHeaders($token))->post($path, [
                'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
                'year' => 2026,
                'month' => 5,
                'asset_id' => $asset->id,
            ]);

            $response->assertUnprocessable()
                ->assertJsonPath('message', 'Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.')
                ->assertJsonPath('error', 'Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.')
                ->assertJsonMissingPath('document');
        }

        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_a_foreign_asset_id_is_rejected_without_a_document_or_pivot(): void
    {
        $token = $this->tokenFor();
        $foreign = $this->makeAsset(self::OTHER_BRAND);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', self::PLAIN),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $foreign->id,
        ]);

        // 422 (deutsch, `{message,error,errors}`) statt 404 — und kein
        // halber Datensatz: weder Belegzeile noch Pivot noch Datei.
        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Das ausgewählte Gut wurde nicht gefunden.')
            ->assertJsonPath('errors.asset_id.0', 'Das ausgewählte Gut wurde nicht gefunden.')
            ->assertJsonMissingPath('document');
        $this->assertStringContainsString('Gut', (string) $response->json('error'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /**
     * #398/Q9: ein asset-gebundener Upload einer markierten Einnahmen-Rechnung
     * wird mit 422 abgelehnt — kein Beleg, kein Pivot, keine Datei. Die
     * Buchung als Einnahme bleibt dem Übernahme-Endpunkt vorbehalten.
     */
    public function test_an_asset_bound_marked_invoice_is_rejected_without_persisting_anything(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', $this->markedInvoice('R-398-1', '2026-05-14', 14900)),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('message', 'Diese Datei kann nicht mit einem Anlagegut verknüpft werden.')
            ->assertJsonPath('error', 'Das ist eine markierte Einnahmen-Rechnung; bitte laden Sie sie außerhalb der Gut-Zuordnung hoch, damit sie als Einnahme gebucht wird.')
            ->assertJsonPath('reason_code', 'manual_invoice')
            ->assertJsonMissingPath('document');
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /** #398/Q9: signierte Portal-Dokumente werden 422 abgelehnt statt am Gut angehängt. */
    public function test_an_asset_bound_signed_document_is_rejected_without_persisting_anything(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', $this->signedDocument()),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Das ist ein signiertes Portal-Dokument; bitte im Belege-Bereich hochladen, damit die Signatur zugeordnet wird.')
            ->assertJsonPath('reason_code', 'signed_document')
            ->assertJsonMissingPath('document');
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /** #398/Q9: eine Vorschau mit Marker-Fehler wird mit dessen Grund abgelehnt. */
    public function test_an_asset_bound_tampered_marker_is_rejected_with_its_reason(): void
    {
        $token = $this->tokenFor();
        $asset = $this->makeAsset();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', $this->tamperedMarkedInvoice()),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('error', 'Signatur verändert: Der Rechnungsmarker ist verändert oder nicht mehr gültig.')
            ->assertJsonPath('reason_code', 'marker_modified')
            ->assertJsonMissingPath('document');
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /** #398/Q9: ohne `asset_id` bleibt der Upload-Pfad byte-gleich — kein Guard. */
    public function test_an_unbound_marked_invoice_upload_is_unchanged(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', $this->markedInvoice('R-398-1', '2026-05-14', 14900)),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-398-UNBOUND',
        ]);

        $response->assertCreated()
            ->assertJsonPath('document.receipt_no', 'R-398-UNBOUND')
            ->assertJsonMissingPath('attached');
        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertDatabaseCount('ea_entries', 0);
    }

    private function markedInvoice(string $number, string $date, int $amountCents, ?string $brand = null): string
    {
        $markers = app(EaInvoiceMarkerService::class);

        return $markers->append(
            self::PLAIN,
            $markers->issue($brand ?? BrandRegistry::currentId(), $number, $date, $amountCents),
        );
    }

    private function signedDocument(): string
    {
        $fingerprints = app(EaPdfFingerprintService::class);

        return $fingerprints->appendMarker(
            self::PLAIN,
            $fingerprints->issueMarker(BrandRegistry::currentId(), 'monthly', 2026, 5, hash('sha256', self::PLAIN)),
        );
    }

    private function tamperedMarkedInvoice(): string
    {
        $bytes = $this->markedInvoice('R-398-TAMPERED', '2026-05-14', 5000);

        preg_match(EaInvoiceMarkerService::MARKER_PATTERN, $bytes, $matches, PREG_OFFSET_CAPTURE);
        [$jwt, $offset] = $matches[1];
        $last = substr($jwt, -1);

        return substr_replace($bytes, $last === 'A' ? 'B' : 'A', $offset + strlen($jwt) - 1, 1);
    }

    private function makeAsset(?string $brand = null): EaAsset
    {
        return EaAsset::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'name' => 'Beleg-Gut',
            'invoice_no' => null,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);
    }
}
