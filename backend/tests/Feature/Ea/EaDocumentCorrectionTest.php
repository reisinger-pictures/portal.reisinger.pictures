<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Services\OfferTokenService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Barryvdh\DomPDF\Facade\Pdf;
use Carbon\Carbon;
use Carbon\CarbonInterface;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Mockery;

/**
 * EAR · Berichtigungs-PDF (Issue #268): eigene PDF-Art für Änderungen an
 * Buchungen eines bereits signierten Monats, aus dem Auditlog. Alle Requests
 * laufen über die brand-scoped API; die Namen der Regeldokumente sind hier
 * ebenfalls vertraglich festgehalten.
 */
class EaDocumentCorrectionTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function createCorrection(string $token, string $kind, int $year, ?int $month = null): TestResponse
    {
        $payload = ['kind' => $kind, 'year' => $year];

        if ($month !== null) {
            $payload['month'] = $month;
        }

        return $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/corrections', $payload);
    }

    private function signedReport(string $name, CarbonInterface $signedAt): EaDocument
    {
        return EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'original_name' => $name,
            'storage_path' => 'ea/test/'.$name,
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'unsigned-'.$name),
            'status' => 'signed',
            'signed_storage_path' => 'ea/test/signed-'.$name,
            'signed_sha256' => hash('sha256', 'signed-'.$name),
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => 10,
            'signed_at' => $signedAt,
        ]);
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function auditChange(
        string $receiptNo,
        array $payload,
        CarbonInterface $createdAt,
        string $action = 'created',
        string $brand = Brand::B2B->value,
    ): EaAuditLog {
        $log = EaAuditLog::create([
            'brand' => $brand,
            'user_id' => null,
            'action' => $action,
            'subject_type' => 'ea_entry',
            'subject_id' => 1,
            'payload' => array_merge([
                'year' => 2026,
                'month' => 5,
                'direction' => 'income',
                'amount_cents' => 100,
                'business_share' => 100,
                'receipt_no' => $receiptNo,
            ], $payload),
        ]);

        // created_at liegt nicht in `$fillable`: nur forceFill schreibt die
        // Zeit des Audit-Eintrags statt der aktuellen Uhrzeit.
        $log->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();

        return $log;
    }

    /**
     * Echter Signierweg: Monatsbericht erzeugen, extern signieren und über
     * `/documents/{id}/signed` einliefern. Die Uhrzeit steht auf `signedAt`,
     * damit `signed_at` mit Mikrosekunden aus dem Request kommt.
     */
    private function signMonthlyViaEndpoint(string $token, CarbonInterface $signedAt): EaDocument
    {
        Carbon::setTestNow($signedAt);

        $document = $this->createCorrection($token, 'monthly', 2026, 5)
            ->assertCreated()
            ->json('document');
        $this->assertIsArray($document);
        $id = (int) $document['id'];

        $signed = $this->postJson("/api/test/ea/sign-document/{$id}")->assertOk()->getContent();
        $this->assertIsString($signed);

        $this->withHeaders(array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']))
            ->post("/api/management/ea/documents/{$id}/signed", [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signed),
            ])
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        return EaDocument::findOrFail($id);
    }

    public function test_correction_filenames_name_the_document_not_the_signature_flow(): void
    {
        $token = $this->tokenFor();

        $expected = [
            'monthly' => 'Monatsbericht-2026-05.pdf',
            'annual' => 'Jahresbericht-2026.pdf',
            'assets' => 'Anlagenverzeichnis-2026.pdf',
            'interne_ausgabe' => 'Eigenbeleg-2026-05.pdf',
        ];

        foreach ($expected as $kind => $name) {
            $month = in_array($kind, ['monthly', 'interne_ausgabe'], true) ? 5 : null;

            $this->createCorrection($token, $kind, 2026, $month)
                ->assertCreated()
                ->assertJsonPath('document.original_name', $name);
        }
    }

    public function test_berichtigung_requires_a_signed_monthly_report(): void
    {
        $token = $this->tokenFor();

        $response = $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine signierte Monatsbericht-PDF für 05/2026.');

        $this->assertStringContainsString('signierte Fassung des Monatsberichts', (string) $response->json('message'));
        $this->assertStringContainsString('Monatsbericht-2026-05.pdf', (string) $response->json('message'));
        $this->assertSame(0, EaDocument::forCurrentBrand()->count());
    }

    public function test_berichtigung_requires_changes_after_the_signature(): void
    {
        $token = $this->tokenFor();
        $this->signedReport('Monatsbericht-2026-05.pdf', now()->subDay());

        $response = $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine Änderungen seit der Signatur.');

        $this->assertStringContainsString('Seit der Signatur', (string) $response->json('message'));
        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }

    public function test_berichtigung_lists_only_changes_after_the_signature(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subHour();
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);

        $before = $signedAt->copy()->subMinute();
        $after = $signedAt->copy()->addMinute();
        $this->auditChange('VOR-SIGNATUR', [
            'amount_cents' => 999,
            'description' => 'Vor der Signatur',
        ], $before);
        $this->auditChange('NACH-SIGNATUR', [
            'direction' => 'expense',
            'amount_cents' => 123456,
            'business_share' => 60,
            'description' => 'Kamera nach Signatur',
        ], $after);
        $this->auditChange('GEAENDERT', [
            'direction' => 'expense',
            'amount_cents' => 2500,
            'description' => 'Korrekturpreis',
        ], $after->copy()->addSecond(), 'updated');
        $this->auditChange('GELOESCHT', [
            'direction' => 'expense',
            'amount_cents' => 300,
            'description' => 'Stornierte Buchung',
        ], $after->copy()->addSeconds(2), 'deleted');
        // Andere Monate und Aktionen zählen nicht, auch wenn sie später liegen.
        $this->auditChange('ANDERER-MONAT', [
            'year' => 2026,
            'month' => 6,
            'amount_cents' => 500,
        ], $after);
        EaAuditLog::create([
            'brand' => Brand::B2B->value,
            'action' => 'signed_uploaded',
            'subject_type' => 'ea_entry',
            'subject_id' => 2,
            'payload' => ['year' => 2026, 'month' => 5],
        ])->forceFill(['created_at' => $after, 'updated_at' => $after])->save();

        $capturedHtml = null;
        $domPdf = Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdf->shouldReceive('setPaper')->andReturnSelf();
        $domPdf->shouldReceive('setWarnings')->andReturnSelf();
        $domPdf->shouldReceive('setOption')->andReturnSelf();
        $domPdf->shouldReceive('output')->andReturn('%PDF-1.4 berichtigung');
        Pdf::shouldReceive('loadHTML')
            ->once()
            ->with(Mockery::on(static function (mixed $html) use (&$capturedHtml): bool {
                $capturedHtml = $html;

                return is_string($html);
            }))
            ->andReturn($domPdf);

        $response = $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertCreated()
            ->assertJsonPath('document.original_name', 'Berichtigung-2026-05.pdf')
            ->assertJsonPath('document.status', 'unsigned');

        $html = $capturedHtml;
        $this->assertIsString($html);
        $this->assertStringContainsString('NACH-SIGNATUR', $html);
        $this->assertStringContainsString('1.234,56 €', $html);
        $this->assertStringContainsString('Erstellt', $html);
        $this->assertStringContainsString('Geändert', $html);
        $this->assertStringContainsString('Gelöscht', $html);
        $this->assertStringContainsString('Ausgabe', $html);
        $this->assertStringContainsString('60 %', $html);
        $this->assertStringContainsString('Kamera nach Signatur', $html);
        $this->assertStringContainsString('Signierter Monatsbericht vom', $html);
        $this->assertStringContainsString('nach der Signatur', $html);
        $this->assertStringNotContainsString('VOR-SIGNATUR', $html);
        $this->assertStringNotContainsString('ANDERER-MONAT', $html);

        // Der Marker bindet die neue Art wie bei den anderen Korrekturen.
        $document = EaDocument::findOrFail((int) $response->json('document.id'));
        $marked = app(BoundFileEncryption::class)->read(
            (string) $document->storage_path,
            BrandRegistry::currentId(),
            (string) $document->id,
        );
        preg_match('/%EURDOC:([A-Za-z0-9_\.\-]+)%/', $marked, $matches);
        $this->assertNotSame([], $matches);
        $payload = app(OfferTokenService::class)->verify($matches[1]);
        $this->assertIsArray($payload);
        $this->assertSame('berichtigung', $payload['kind']);
        $this->assertSame(5, $payload['month']);
    }

    public function test_berichtigung_detects_booking_microseconds_after_signature(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->addSecond()->startOfSecond()->addMicroseconds(400);
        $report = $this->signMonthlyViaEndpoint($token, $signedAt);
        $this->assertSame(400, $report->signed_at?->micro);

        $afterAt = $signedAt->copy()->addMicroseconds(300);
        Carbon::setTestNow($afterAt);
        $after = $this->auditChange('NACH-SIGNATUR-MIKRO', ['amount_cents' => 123456], $afterAt);
        $this->assertSame(700, $after->fresh()?->created_at?->micro);

        $capturedHtml = null;
        $domPdf = Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdf->shouldReceive('setPaper')->andReturnSelf();
        $domPdf->shouldReceive('setWarnings')->andReturnSelf();
        $domPdf->shouldReceive('setOption')->andReturnSelf();
        $domPdf->shouldReceive('output')->andReturn('%PDF-1.4 berichtigung');
        Pdf::shouldReceive('loadHTML')
            ->once()
            ->with(Mockery::on(static function (mixed $html) use (&$capturedHtml): bool {
                $capturedHtml = $html;

                return is_string($html);
            }))
            ->andReturn($domPdf);

        $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertCreated()
            ->assertJsonPath('document.original_name', 'Berichtigung-2026-05.pdf');

        $html = $capturedHtml;
        $this->assertIsString($html);
        $this->assertStringContainsString('NACH-SIGNATUR-MIKRO', $html);
        $this->assertStringContainsString('1.234,56 €', $html);
    }

    public function test_berichtigung_excludes_booking_microseconds_before_signature(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->addSecond()->startOfSecond()->addMicroseconds(500);
        $report = $this->signMonthlyViaEndpoint($token, $signedAt);
        $this->assertSame(500, $report->signed_at?->micro);

        $before = $this->auditChange('VOR-SIGNATUR-MIKRO', ['amount_cents' => 999], $signedAt->copy()->subMicroseconds(300));
        $this->assertSame(200, $before->fresh()?->created_at?->micro);

        $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine Änderungen seit der Signatur.');

        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }

    public function test_berichtigung_ignores_changes_from_another_brand(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subHour();
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);

        $this->auditChange('FREMDER-BRAND', [
            'amount_cents' => 700,
        ], $signedAt->copy()->addMinute(), 'created', self::OTHER_BRAND);

        $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine Änderungen seit der Signatur.');

        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }

    public function test_signed_berichtigung_alone_does_not_unlock_the_month(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subHour();
        $report = $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);
        $this->auditChange('NACH-SIGNATUR-2', [
            'amount_cents' => 2500,
        ], $signedAt->copy()->addMinute());

        $document = $this->createCorrection($token, 'berichtigung', 2026, 5)->assertCreated()->json('document');
        $this->assertIsArray($document);
        $id = (int) $document['id'];
        $signed = $this->postJson("/api/test/ea/sign-document/{$id}")->assertOk()->getContent();
        $this->assertIsString($signed);

        $this->withHeaders(array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']))
            ->post("/api/management/ea/documents/{$id}/signed", [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signed),
            ])
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('signature.signed_pdf', true);

        // Ohne die signierte Monatsbericht-PDF bleibt der Abschluss gesperrt —
        // auch wenn eine signierte Berichtigung vorliegt (D-124).
        $report->delete();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('signature.signed_pdf', false)
            ->assertJsonPath('close.blockers.0.code', 'SIGNED_PDF');
    }
}
