<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaMonthLockService;
use App\Services\Ea\EaPdfFingerprintService;
use App\Services\Ea\EaPdfSignatureService;
use App\Services\OfferTokenService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * EAR · Unsigned Berichtigungs-PDF, externe Signatur, Wiedereingang mit
 * Content-Identity- und echter CMS-/PAdES-Prüfung (D-81, D-84). Keine Trust-,
 * Ketten- oder Revocation-Prüfung und keine QES-Behauptung.
 */
class EaDocumentSignedUploadApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    public function test_correction_creates_an_unsigned_document_with_a_content_bound_marker(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);

        $this->assertSame('unsigned', $document['status']);
        $this->assertSame(2026, $document['year']);
        $this->assertSame(5, $document['month']);
        $this->assertNull($document['signed_storage_path']);
        $this->assertNull($document['signed_sha256']);
        $this->assertNull($document['signed_at']);
        $this->assertSame('Monatsbericht-2026-05.pdf', $document['original_name']);

        $row = EaDocument::forCurrentBrand()->findOrFail($document['id']);
        $marked = $this->storedBytes($row);
        $this->assertSame(hash('sha256', $marked), $row->sha256);
        $this->assertSame(hash('sha256', $marked), $document['sha256']);
        $this->assertSame(strlen($marked), (int) $row->size_bytes);

        preg_match('/%EURDOC:([A-Za-z0-9_\.\-]+)%/', $marked, $matches);
        $this->assertNotSame([], $matches);
        $payload = app(OfferTokenService::class)->verify($matches[1]);
        $this->assertIsArray($payload);
        $this->assertSame('ea_correction', $payload['type']);
        $this->assertSame(BrandRegistry::currentId(), $payload['brand']);
        $this->assertSame('monthly', $payload['kind']);
        $this->assertSame(2026, $payload['year']);
        $this->assertSame(5, $payload['month']);
        $this->assertSame($payload['sha256'], hash('sha256', $this->preMarkerBytes($marked)));
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'correction_created', 'subject_type' => 'ea_document']);
    }

    public function test_interne_ausgabe_and_assets_corrections_are_generated(): void
    {
        $token = $this->tokenFor();

        foreach (['interne_ausgabe', 'assets'] as $kind) {
            $document = $this->createCorrection($token, $kind, 2026, 7);
            $this->assertSame('unsigned', $document['status']);
            $this->assertStringStartsWith('%PDF-', $this->storedBytes(EaDocument::findOrFail($document['id'])));
        }
    }

    public function test_annual_correction_is_generated_without_a_month(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'annual', 2026);

        $this->assertSame('unsigned', $document['status']);
        $this->assertSame(2026, $document['year']);
        $this->assertNull($document['month']);
        $this->assertSame('Jahresbericht-2026.pdf', $document['original_name']);

        $row = EaDocument::forCurrentBrand()->findOrFail($document['id']);
        $marked = $this->storedBytes($row);
        $this->assertStringStartsWith('%PDF-', $marked);

        preg_match('/%EURDOC:([A-Za-z0-9_\.\-]+)%/', $marked, $matches);
        $this->assertNotSame([], $matches);
        $payload = app(OfferTokenService::class)->verify($matches[1]);
        $this->assertIsArray($payload);
        $this->assertSame('annual', $payload['kind']);
        $this->assertNull($payload['month']);
        $this->assertSame($payload['sha256'], hash('sha256', $this->preMarkerBytes($marked)));
    }

    public function test_annual_correction_ignores_a_sent_month(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'annual', 2026, 5);

        $this->assertNull($document['month']);
        $this->assertNull(EaDocument::findOrFail($document['id'])->month);
        $this->assertSame('Jahresbericht-2026.pdf', $document['original_name']);
    }

    public function test_signed_annual_correction_is_accepted_and_downloadable(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'annual', 2026);
        $id = (int) $document['id'];

        $signedResponse = $this->postJson("/api/test/ea/sign-document/{$id}")->assertOk();
        $signed = $signedResponse->getContent();
        $this->assertIsString($signed);

        $this->uploadSigned($token, $id, $signed)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        $download = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$id}/signed/download");
        $download->assertOk();
        $this->assertSame($signed, $download->streamedContent());
        $this->assertStringContainsString('signierter-beleg-2026-00', $download->headers->get('content-disposition'));
    }

    public function test_annual_correction_rejects_a_foreign_marker_and_a_missing_signature(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'annual', 2026);
        $id = (int) $document['id'];
        $row = EaDocument::findOrFail($id);
        $marked = $this->storedBytes($row);
        $original = $this->preMarkerBytes($marked);

        $this->uploadSigned($token, $id, $marked."\n%FAKE-SIGNATURE%\n")
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Die hochgeladene PDF-Datei enthält keine gültige Signatur über unseren Beleg.');

        // Die Prüfung liest den Marker aus den *gespeicherten* Bytes, nicht aus
        // dem Upload. Deshalb den gespeicherten Marker in place durch einen
        // monthly/5-Marker über denselben Inhalt ersetzen: nur so wird die
        // annual/month=null-Bindung geprüft. Am Upload angehängt scheitert der
        // Fall am Content-Prefix, noch bevor die Bindung geprüft wird.
        $foreignMarker = app(EaPdfFingerprintService::class)->issueMarker(
            BrandRegistry::currentId(),
            'monthly',
            2026,
            5,
            hash('sha256', $original),
        );
        $foreignMarked = $original.$foreignMarker;
        app(BoundFileEncryption::class)->store(
            $row->storage_path,
            $foreignMarked,
            BrandRegistry::currentId(),
            (string) $id,
        );

        $this->uploadSigned($token, $id, $this->signedBytes($foreignMarked))
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_foreign')
            ->assertJsonPath('error', 'Der Beleg-Marker gehört zu einem anderen Beleg.');

        $this->assertSame('unsigned', EaDocument::findOrFail($id)->status);
        $this->assertNull(EaDocument::findOrFail($id)->signed_storage_path);
    }

    public function test_annual_correction_is_not_blocked_by_missing_receipts(): void
    {
        $token = $this->tokenFor();

        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 6,
            'day' => 3,
            'direction' => 'expense',
            'kind_type' => 'Material',
            'description' => 'Buchung ohne Beleg',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'OHNE-BELEG-1',
        ]);

        $document = $this->createCorrection($token, 'annual', 2026);

        $this->assertSame('unsigned', $document['status']);
        $this->assertNull($document['month']);
    }

    public function test_signed_upload_binds_the_content_and_leaves_the_original_row_untouched(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $row = EaDocument::findOrFail($document['id']);
        $original = $this->storedBytes($row);
        $signedBytes = $this->signedBytes($original);

        $this->uploadSigned($token, (int) $document['id'], $signedBytes)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed')
            ->assertJsonPath('document.signed_sha256', hash('sha256', $signedBytes))
            ->assertJsonPath('document.signed_mime_type', 'application/pdf')
            ->assertJsonPath('document.signed_size_bytes', strlen($signedBytes));

        $updated = EaDocument::findOrFail($document['id']);
        $this->assertSame($row->storage_path, $updated->storage_path);
        $this->assertSame($row->sha256, $updated->sha256);
        $this->assertSame((int) $row->size_bytes, (int) $updated->size_bytes);
        $this->assertSame($row->mime_type, $updated->mime_type);
        $this->assertSame($original, $this->storedBytes($updated));
        $this->assertNotNull($updated->signed_at);
        $this->assertNotNull($updated->signed_storage_path);

        $this->assertTrue(Storage::disk('local')->exists($updated->signed_storage_path));
        $this->assertTrue(FileEncrypter::isEncrypted(Storage::disk('local')->path($updated->signed_storage_path)));
        $this->assertSame($signedBytes, app(BoundFileEncryption::class)->read(
            $updated->signed_storage_path,
            BrandRegistry::currentId(),
            (string) $updated->id,
        ));

        $originalDownload = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$updated->id}/download");
        $originalDownload->assertOk();
        $this->assertSame($original, $originalDownload->streamedContent());

        $signedDownload = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$updated->id}/signed/download");
        $signedDownload->assertOk();
        $this->assertSame($signedBytes, $signedDownload->streamedContent());
        $this->assertStringContainsString('signierter-beleg-2026-05', $signedDownload->headers->get('content-disposition'));

        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'signed_uploaded', 'subject_type' => 'ea_document']);
    }

    /**
     * Issue #320: der klassische Upload-Pfad schließt denselben Monat über
     * dieselbe Regel, wenn die signierte Datei ein Monatsbericht ist.
     */
    public function test_signed_upload_of_a_monthly_report_closes_the_month(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $row = EaDocument::findOrFail($document['id']);
        $signed = $this->signedBytes($this->storedBytes($row));

        $this->uploadSigned($token, (int) $document['id'], $signed)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed')
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');

        $report = EaMonthlyReport::forCurrentBrand()->firstOrFail();
        $this->assertSame('closed', $report->status);
        $this->assertNotNull($report->closed_at);
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'signed_uploaded')->count());

        // Ein zweiter Upload bleibt 409 und erzeugt keinen zweiten Abschluss.
        $this->uploadSigned($token, (int) $document['id'], $signed)
            ->assertStatus(409)
            ->assertJsonPath('reason', 'already_signed');
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
    }

    /**
     * D-135: der klassische Pfad darf keine signierte Monatsbericht-Fassung
     * anlegen, solange im offenen Monat eine Prüfung offen ist.
     */
    public function test_failed_checks_reject_a_monthly_signed_upload_before_storing_the_signed_bytes(): void
    {
        $token = $this->tokenFor();
        $this->bookWithEmptyDescription('R-2026-005');

        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $id = (int) $document['id'];
        $signed = $this->signedBytes($this->storedBytes(EaDocument::findOrFail($id)));
        $filesBefore = Storage::disk('local')->allFiles();

        $response = $this->uploadSigned($token, $id, $signed)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'checks')
            ->assertJsonPath('error', 'Offene Prüfungen blockieren den Monatsabschluss: DESCRIPTION.')
            ->assertJsonPath('failed_checks.0.code', 'DESCRIPTION')
            ->assertJsonPath('count', 1);
        $this->assertStringContainsString('noch nicht abschließbar', (string) $response->json('action'));

        $row = EaDocument::findOrFail($id);
        $this->assertSame('unsigned', $row->status);
        $this->assertNull($row->signed_at);
        $this->assertNull($row->signed_sha256);
        $this->assertNull($row->signed_storage_path);
        $this->assertSame($filesBefore, Storage::disk('local')->allFiles());
        $this->assertSame(0, EaAuditLog::where('action', 'signed_uploaded')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertFalse(app(EaMonthLockService::class)->isClosed(2026, 5));
        $this->assertDatabaseCount('ea_monthly_reports', 0);
    }

    /**
     * D-124/D-135: ein bereits geschlossener Monat bleibt trotz offener
     * Prüfung über den klassischen Pfad signierbar — die Vorprüfung greift
     * nur bei offenen Monaten. D-118 lässt `close()` die Prüfung zwar weiter
     * melden, der Abschlusszeitpunkt bleibt aber unangetastet.
     */
    public function test_signing_a_monthly_report_in_a_closed_month_with_failed_checks_keeps_closed_at(): void
    {
        $token = $this->tokenFor();
        $this->bookWithEmptyDescription('R-2026-006');

        $this->signedMonthlyPdf(2026, 5);
        $closedAt = now()->subDay();
        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'status' => 'closed',
            'closed_at' => $closedAt,
        ]);

        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $id = (int) $document['id'];
        $signed = $this->signedBytes($this->storedBytes(EaDocument::findOrFail($id)));

        $this->uploadSigned($token, $id, $signed)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed')
            // Der Monat bleibt geschlossen; eine nachträglich offene Prüfung
            // darf die Upload-Antwort nicht als `closed:false` melden.
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed')
            ->assertJsonMissingPath('reason');

        $this->assertSame($closedAt->toIso8601String(), $report->fresh()->closed_at?->toIso8601String());
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'signed_uploaded')->count());
    }

    /** Issue #320: Nicht-Monatsberichte dürfen keinen Monat abschließen. */
    public function test_signed_upload_of_a_non_monthly_document_does_not_close_a_month(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'interne_ausgabe', 2026, 5);
        $row = EaDocument::findOrFail($document['id']);

        $response = $this->uploadSigned($token, (int) $document['id'], $this->signedBytes($this->storedBytes($row)))
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        $this->assertArrayNotHasKey('closed', $response->json());
        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }

    public function test_a_second_signed_upload_is_refused_and_only_a_correction_can_be_signed(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $id = (int) $document['id'];
        $original = $this->storedBytes(EaDocument::findOrFail($id));
        $signed = $this->signedBytes($original);

        $this->uploadSigned($token, $id, $signed)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        $first = EaDocument::findOrFail($id);
        $signedSha256 = $first->signed_sha256;
        $signedStoragePath = $first->signed_storage_path;
        $this->assertNotNull($signedSha256);
        $this->assertNotNull($signedStoragePath);

        $this->uploadSigned($token, $id, $signed)
            ->assertStatus(409)
            ->assertJsonPath('reason', 'already_signed')
            ->assertJsonPath('error', 'Dieser Beleg ist bereits signiert. Eine erneute Signatur ist nicht möglich.')
            ->assertJsonPath('action', 'Erstellen Sie eine Berichtigung über „Beleg berichtigen“, um eine neue signierbare Fassung zu erhalten.');

        $unchanged = EaDocument::findOrFail($id);
        $this->assertSame($signedSha256, $unchanged->signed_sha256);
        $this->assertSame($signedStoragePath, $unchanged->signed_storage_path);
        $this->assertSame($signed, app(BoundFileEncryption::class)->read(
            (string) $signedStoragePath,
            BrandRegistry::currentId(),
            (string) $id,
        ));

        // #280: eine Berichtigung hat noch keine signierte Fassung und darf
        // genau einmal signiert werden.
        $correction = $this->createCorrection($token, 'monthly', 2026, 5);
        $correctionId = (int) $correction['id'];
        $correctionRow = EaDocument::findOrFail($correctionId);
        $this->assertNull($correctionRow->signed_at);
        $this->assertNull($correctionRow->signed_sha256);
        $this->assertNull($correctionRow->signed_storage_path);

        $this->uploadSigned($token, $correctionId, $this->signedBytes($this->storedBytes($correctionRow)))
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');
    }

    public function test_test_only_route_produces_a_verifiable_signature(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $original = $this->storedBytes(EaDocument::findOrFail($document['id']));

        $response = $this->postJson("/api/test/ea/sign-document/{$document['id']}")->assertOk();
        $signed = $response->getContent();
        $this->assertIsString($signed);
        $this->assertTrue(app(EaPdfSignatureService::class)->verify($signed, $original));
    }

    public function test_upload_without_a_valid_pades_signature_is_rejected(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $original = $this->storedBytes(EaDocument::findOrFail($document['id']));

        $this->uploadSigned($token, (int) $document['id'], $original."\n%FAKE-SIGNATURE%\n")
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_signature')
            ->assertJsonPath('error', 'Die hochgeladene PDF-Datei enthält keine gültige Signatur über unseren Beleg.');

        $this->assertSame('unsigned', EaDocument::findOrFail($document['id'])->status);
        $this->assertNull(EaDocument::findOrFail($document['id'])->signed_storage_path);
    }

    public function test_a_new_file_with_a_copied_marker_is_rejected(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $marked = $this->storedBytes(EaDocument::findOrFail($document['id']));
        $forged = "%PDF-1.7 neu erzeugt\n%%EOF".$this->markerFrom($marked);

        $this->uploadSigned($token, (int) $document['id'], $forged)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_foreign');

        $this->assertSame('unsigned', EaDocument::findOrFail($document['id'])->status);
        $this->assertNull(EaDocument::findOrFail($document['id'])->signed_storage_path);
    }

    public function test_tampered_foreign_and_mismatched_markers_are_rejected(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $id = (int) $document['id'];
        $marked = $this->storedBytes(EaDocument::findOrFail($id));

        preg_match('/%EURDOC:([A-Za-z0-9_\.\-]+)%/', $marked, $matches, PREG_OFFSET_CAPTURE);
        [$jwt, $jwtOffset] = $matches[1];
        $last = substr($jwt, -1);
        $tampered = substr_replace($marked, $last === 'A' ? 'B' : 'A', $jwtOffset + strlen($jwt) - 1, 1);

        $this->uploadSigned($token, $id, $tampered)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_modified')
            ->assertJsonPath('error', 'Der Beleg-Marker wurde verändert und ist nicht mehr gültig.');
        $this->uploadSigned($token, $id, '%PDF-1.4 ohne marker')
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_missing')
            ->assertJsonPath('error', 'Der Beleg-Marker fehlt in der hochgeladenen Datei.');

        $originalBytes = $this->preMarkerBytes($marked);
        $foreignMarker = app(EaPdfFingerprintService::class)->issueMarker(
            self::OTHER_BRAND,
            'monthly',
            2026,
            5,
            hash('sha256', $originalBytes),
        );
        $this->uploadSigned($token, $id, $originalBytes.$foreignMarker)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_foreign')
            ->assertJsonPath('error', 'Der Beleg-Marker gehört zu einem anderen Beleg.');

        $wrongContext = app(EaPdfFingerprintService::class)->issueMarker(
            BrandRegistry::currentId(),
            'monthly',
            2025,
            5,
            hash('sha256', $originalBytes),
        );
        $this->uploadSigned($token, $id, $originalBytes.$wrongContext)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'marker_foreign');

        $this->assertSame('unsigned', EaDocument::findOrFail($id)->status);
        $this->assertNull(EaDocument::findOrFail($id)->signed_storage_path);
    }

    public function test_signed_upload_validates_mime_type_and_size(): void
    {
        $token = $this->tokenFor();
        $document = $this->createCorrection($token, 'monthly', 2026, 5);
        $id = (int) $document['id'];

        $this->withHeaders($this->uploadHeaders($token))
            ->post("/api/management/ea/documents/{$id}/signed", [
                'file' => UploadedFile::fake()->create('script.txt', 1, 'text/plain'),
            ])
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_file');

        $this->withHeaders($this->uploadHeaders($token))
            ->post("/api/management/ea/documents/{$id}/signed", [
                'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            ])
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_file');

        $this->assertNull(EaDocument::findOrFail($id)->signed_storage_path);
    }

    public function test_signed_routes_require_authentication_and_are_brand_scoped(): void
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

        $this->postJson('/api/management/ea/documents/corrections', [])->assertUnauthorized();
        $this->postJson("/api/management/ea/documents/{$foreign->id}/signed", [])->assertUnauthorized();
        $this->getJson("/api/management/ea/documents/{$foreign->id}/signed/download")->assertUnauthorized();

        $this->withHeaders($this->uploadHeaders($token))
            ->post("/api/management/ea/documents/{$foreign->id}/signed", [
                'file' => UploadedFile::fake()->createWithContent('fremd.pdf', '%PDF-1.4'),
            ])
            ->assertNotFound();
        $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$foreign->id}/signed/download")
            ->assertNotFound();
    }

    public function test_correction_validation_rejects_unknown_kind_year_and_missing_month(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/corrections', [
            'kind' => 'unknown', 'year' => 2026, 'month' => 5,
        ])->assertUnprocessable();
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/corrections', [
            'kind' => 'monthly', 'year' => 2025, 'month' => 5,
        ])->assertUnprocessable();
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/corrections', [
            'kind' => 'monthly', 'year' => 2026,
        ])->assertUnprocessable();

        $this->assertDatabaseCount('ea_documents', 0);
    }

    /** Belegpflichtige Buchung mit vollständiger Beleglage, aber offener Beschreibungsprüfung. */
    private function bookWithEmptyDescription(string $receiptNo, int $month = 5): void
    {
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => 4,
            'direction' => 'income',
            'kind_type' => 'Honorar',
            'category' => 'Honorar',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 50000,
            'business_amount_cents' => 50000,
            'receipt_no' => $receiptNo,
            'description' => '',
        ]);

        EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/test/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', $receiptNo),
            'status' => 'uploaded',
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function createCorrection(string $token, string $kind, int $year, ?int $month = null): array
    {
        $payload = ['kind' => $kind, 'year' => $year];

        if ($month !== null) {
            $payload['month'] = $month;
        }

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/corrections', $payload);
        $response->assertCreated();

        /** @var array<string, mixed> $document */
        $document = $response->json('document');

        return $document;
    }

    private function uploadSigned(string $token, int $id, string $bytes): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post("/api/management/ea/documents/{$id}/signed", [
            'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $bytes),
        ]);
    }

    private function storedBytes(EaDocument $document): string
    {
        return app(BoundFileEncryption::class)->read(
            $document->storage_path,
            BrandRegistry::currentId(),
            (string) $document->id,
        );
    }

    private function preMarkerBytes(string $markedBytes): string
    {
        preg_match('/%EURDOC:[A-Za-z0-9_\.\-]+%/', $markedBytes, $matches, PREG_OFFSET_CAPTURE);

        return substr($markedBytes, 0, $matches[0][1] - 1);
    }

    private function markerFrom(string $markedBytes): string
    {
        preg_match('/%EURDOC:[A-Za-z0-9_\.\-]+%/', $markedBytes, $matches);

        return "\n".$matches[0]."\n";
    }
}
