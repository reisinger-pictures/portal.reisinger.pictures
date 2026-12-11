<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetGroupYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaCorrectionAuditService;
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

    private function signedReport(
        string $name,
        CarbonInterface $signedAt,
        int $year = 2026,
        int $month = 5,
    ): EaDocument {
        return EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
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
        return $this->rawAudit('ea_entry', $action, array_merge([
            'year' => 2026,
            'month' => 5,
            'direction' => 'income',
            'amount_cents' => 100,
            'business_share' => 100,
            'receipt_no' => $receiptNo,
        ], $payload), $createdAt, 1, $brand);
    }

    /**
     * @param  array<string, mixed>  $payload
     */
    private function rawAudit(
        string $subjectType,
        string $action,
        array $payload,
        CarbonInterface $createdAt,
        int $subjectId = 1,
        string $brand = Brand::B2B->value,
    ): EaAuditLog {
        $log = EaAuditLog::create([
            'brand' => $brand,
            'user_id' => null,
            'action' => $action,
            'subject_type' => $subjectType,
            'subject_id' => $subjectId,
            'payload' => $payload,
        ]);

        // created_at liegt nicht in `$fillable`: nur forceFill schreibt die
        // Zeit des Audit-Eintrags statt der aktuellen Uhrzeit.
        $log->forceFill(['created_at' => $createdAt, 'updated_at' => $createdAt])->save();

        return $log;
    }

    private function berichtigungHtml(string $token, int $year, int $month): string
    {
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

        $this->createCorrection($token, 'berichtigung', $year, $month)->assertCreated();

        $html = $capturedHtml;
        $this->assertIsString($html);

        return $html;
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

    /**
     * #451: die Dokumentenliste liefert je Monat dieselben Voraussetzungen,
     * die `createCorrection` für die Berichtigung ablehnt — signierte
     * Monats-PDF vorhanden und Änderungen seit dem letzten Nachweis.
     */
    public function test_the_document_list_reports_berichtigung_readiness_per_month(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subDay();

        // Mai: signiert und danach geändert — die Berichtigung ist erlaubt.
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt, 2026, 5);
        $this->auditChange('R-NEU', [], $signedAt->copy()->addHour());

        // Juni: signiert, aber keine Änderung — weiterhin gesperrt.
        $this->signedReport('Monatsbericht-2026-06.pdf', $signedAt, 2026, 6);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk();

        $readiness = (array) $response->json('berichtigung_readiness');
        $this->assertCount(12, $readiness);
        $byMonth = [];
        foreach ($readiness as $entry) {
            $byMonth[(int) $entry['month']] = $entry;
        }

        $this->assertSame(
            ['month' => 5, 'signed_pdf' => true, 'has_changes' => true, 'allowed' => true],
            $byMonth[5] ?? null,
        );
        $this->assertSame(
            ['month' => 6, 'signed_pdf' => true, 'has_changes' => false, 'allowed' => false],
            $byMonth[6] ?? null,
        );
        $this->assertSame(
            ['month' => 7, 'signed_pdf' => false, 'has_changes' => false, 'allowed' => false],
            $byMonth[7] ?? null,
        );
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
        $this->assertStringContainsString('Letzter wirksamer Nachweis (Signatur) vom', $html);
        $this->assertStringContainsString('seit der Signatur', $html);
        $this->assertStringContainsString('alle steuerlich relevanten Änderungen', $html);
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
        // Auch Anteilsänderungen eines fremden Brands dürfen nicht auftauchen.
        $this->rawAudit('ea_asset', 'updated', [
            'year' => 2026,
            'month' => 5,
            'affected_months' => [['year' => 2026, 'month' => 12]],
            'previous_business_share' => 25,
            'business_share' => 40,
            'amount_cents' => 999,
            'receipt_no' => 'FREMDE-ANTEILE',
            'description' => 'Fremde Anteilsänderung',
        ], $signedAt->copy()->addMinute(), 77, self::OTHER_BRAND);

        $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine Änderungen seit der Signatur.');

        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
    }

    /**
     * D-136 superseded die D-124-Klausel: die signierte Berichtigung ist der
     * neue wirksame Nachweis und schließt den Monat beim Upload atomar. Der
     * alte Monatsbericht bleibt nur historisch; sein Entfernen öffnet den
     * Monat nicht wieder.
     */
    public function test_signed_berichtigung_closes_the_month_and_becomes_the_new_proof(): void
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

        $reportRow = EaMonthlyReport::forCurrentBrand()->where('year', 2026)->where('month', 5)->firstOrFail();
        $this->assertSame('closed', (string) $reportRow->status);
        $this->assertNotNull($reportRow->closed_at);
        $closed = EaAuditLog::forCurrentBrand()->where('action', 'month_closed')->firstOrFail();
        $this->assertSame('berichtigung', $closed->payload['proof_kind']);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('report.dirty', false)
            ->assertJsonPath('signature.required', null);

        // Der alte Nachweis bleibt als Zeile erhalten; wird er entfernt, bleibt
        // die Berichtigung der wirksame Nachweis und der Monat geschlossen.
        $this->assertDatabaseHas('ea_documents', ['id' => $report->id, 'status' => 'signed']);
        $report->delete();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/month?year=2026&month=5')
            ->assertOk()
            ->assertJsonPath('report.status', 'closed')
            ->assertJsonPath('report.dirty', false);
    }

    /**
     * D-136: das Berichtigungs-PDF nennt den letzten wirksamen Nachweis. Nach
     * einer signierten Berichtigung ist das deren Signaturzeitpunkt, nicht der
     * der ursprünglichen Monats-PDF.
     */
    public function test_berichtigung_uses_the_latest_signed_correction_as_proof(): void
    {
        $token = $this->tokenFor();
        $monthlyAt = now()->subHours(3);
        $correctionAt = $monthlyAt->copy()->addHour();
        $this->signedReport('Monatsbericht-2026-05.pdf', $monthlyAt);
        $this->signedReport('Berichtigung-2026-05.pdf', $correctionAt);
        $this->auditChange('NACH-BERICHTIGUNG', [
            'amount_cents' => 4200,
        ], $correctionAt->copy()->addMinute());

        $html = $this->berichtigungHtml($token, 2026, 5);

        $this->assertStringContainsString(
            'Letzter wirksamer Nachweis (Signatur) vom '.$correctionAt->format('d.m.Y H:i'),
            $html,
        );
        $this->assertStringNotContainsString(
            'Letzter wirksamer Nachweis (Signatur) vom '.$monthlyAt->format('d.m.Y H:i'),
            $html,
        );
    }

    public function test_berichtigung_lists_a_private_share_change_with_december_effect(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subDay();
        $this->signedReport('Monatsbericht-2026-12.pdf', $signedAt, 2026, 12);

        $this->rawAudit('ea_asset', 'updated', [
            'year' => 2026,
            'month' => 12,
            'affected_months' => [['year' => 2026, 'month' => 12]],
            'previous_business_share' => 25,
            'business_share' => 40,
            'amount_cents' => 12345,
            'receipt_no' => 'ANG-2026-0007',
            'description' => 'Privater Anteil geändert, AfA am 31.12. neu berechnet.',
        ], $signedAt->copy()->addMinute(), 42);

        $html = $this->berichtigungHtml($token, 2026, 12);

        $this->assertStringContainsString('Anlagegut geändert', $html);
        $this->assertStringContainsString('von 25 % auf 40 %', $html);
        $this->assertStringContainsString('123,45 €', $html);
        $this->assertStringContainsString('ANG-2026-0007', $html);
        $this->assertStringContainsString('Anteilsänderung', $html);
        $this->assertStringContainsString('Privater Anteil geändert, AfA am 31.12. neu berechnet.', $html);
    }

    public function test_berichtigung_lists_a_business_av_share_change_with_january_effect(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subDay();
        $this->signedReport('Monatsbericht-2027-01.pdf', $signedAt, 2027, 1);

        $this->rawAudit('ea_asset_group', 'group_updated', [
            'affected_months' => [['year' => 2027, 'month' => 1]],
            'previous_business_share' => 60,
            'business_share' => 80,
            'amount_delta_cents' => -98765,
            'receipt_no' => 'GR-9',
            'description' => 'Betriebsanteil im AV erhöht, AfA des Vorjahrs im Januar korrigiert.',
        ], $signedAt->copy()->addMinute(), 9);

        $html = $this->berichtigungHtml($token, 2027, 1);

        $this->assertStringContainsString('Anlagegruppe geändert', $html);
        $this->assertStringContainsString('von 60 % auf 80 %', $html);
        $this->assertStringContainsString('-987,65 €', $html);
        $this->assertStringContainsString('GR-9', $html);
        $this->assertStringContainsString('Betriebsanteil im AV erhöht, AfA des Vorjahrs im Januar korrigiert.', $html);
    }

    public function test_one_change_with_several_affected_months_appears_in_each_correction(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subDay();
        $this->signedReport('Monatsbericht-2026-12.pdf', $signedAt, 2026, 12);
        $this->signedReport('Monatsbericht-2027-01.pdf', $signedAt, 2027, 1);

        $this->rawAudit('ea_asset', 'updated', [
            'affected_months' => [
                ['year' => 2026, 'month' => 12],
                ['year' => 2027, 'month' => 1],
            ],
            'previous_business_share' => 30,
            'business_share' => 70,
            'amount_delta_cents' => 5000,
            'receipt_no' => 'ANG-2026-0010',
            'description' => 'Anteilswechsel mit Dezember- und Januarwirkung.',
        ], $signedAt->copy()->addMinute(), 43);

        $captured = [];
        $domPdf = Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdf->shouldReceive('setPaper')->andReturnSelf();
        $domPdf->shouldReceive('setWarnings')->andReturnSelf();
        $domPdf->shouldReceive('setOption')->andReturnSelf();
        $domPdf->shouldReceive('output')->andReturn('%PDF-1.4 berichtigung');
        Pdf::shouldReceive('loadHTML')
            ->twice()
            ->with(Mockery::on(static function (mixed $html) use (&$captured): bool {
                if (is_string($html)) {
                    $captured[] = $html;

                    return true;
                }

                return false;
            }))
            ->andReturn($domPdf);

        $this->createCorrection($token, 'berichtigung', 2026, 12)->assertCreated();
        $this->createCorrection($token, 'berichtigung', 2027, 1)->assertCreated();

        $this->assertCount(2, $captured);
        foreach ($captured as $html) {
            $this->assertStringContainsString('ANG-2026-0010', $html);
            $this->assertStringContainsString('von 30 % auf 70 %', $html);
            $this->assertStringContainsString('50,00 €', $html);
        }
    }

    public function test_document_position_action_uses_the_owning_document_month(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subDay();
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);

        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'original_name' => 'Beleg-Positionen.pdf',
            'storage_path' => 'ea/test/positionen.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'positionen'),
            'status' => 'unsigned',
        ]);

        // Kein `year`/`month` im Payload: nur der Beleg bestimmt den Monat.
        $this->rawAudit('ea_document', 'positions_created', [
            'count' => 2,
            'allocated_cents' => 1000,
            'receipt_no' => 'POS-1',
        ], $signedAt->copy()->addMinute(), (int) $document->id);

        $html = $this->berichtigungHtml($token, 2026, 5);

        $this->assertStringContainsString('Beleg positioniert', $html);
        $this->assertStringContainsString('POS-1', $html);
    }

    public function test_signed_berichtigung_becomes_the_new_proof_boundary(): void
    {
        $token = $this->tokenFor();
        $signedAt = now()->subHours(2);
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);

        $this->auditChange('ALT', ['amount_cents' => 1000], $signedAt->copy()->addMinute());
        // Hier muss ein echtes PDF entstehen: der Test-Signierdienst liest die
        // gespeicherten Bytes, um die signierte Fassung zu erzeugen.
        $this->createCorrection($token, 'berichtigung', 2026, 5)->assertCreated();

        $berichtigung = EaDocument::forCurrentBrand()
            ->where('original_name', 'Berichtigung-2026-05.pdf')
            ->firstOrFail();
        $id = (int) $berichtigung->id;
        $signed = $this->postJson("/api/test/ea/sign-document/{$id}")->assertOk()->getContent();
        $this->assertIsString($signed);
        $this->withHeaders(array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']))
            ->post("/api/management/ea/documents/{$id}/signed", [
                'file' => UploadedFile::fake()->createWithContent('signiert.pdf', $signed),
            ])
            ->assertOk()
            ->assertJsonPath('document.status', 'signed');

        $berichtigungAt = $berichtigung->fresh()->signed_at;
        $this->assertNotNull($berichtigungAt);

        // Dieselben alten Zeilen erzeugen nach der neuen Nachweisgrenze keine
        // weitere Berichtigung; erst eine spätere Änderung tut es wieder.
        $this->createCorrection($token, 'berichtigung', 2026, 5)
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Keine Änderungen seit der Signatur.');
        $this->assertSame(2, EaDocument::forCurrentBrand()->count());

        $this->auditChange('NEU', ['amount_cents' => 2000], $berichtigungAt->copy()->addMinute());
        $this->createCorrection($token, 'berichtigung', 2026, 5)->assertCreated();

        /** @var EaCorrectionAuditService $service */
        $service = app(EaCorrectionAuditService::class);
        $receipts = array_column($service->changesAfterSignature(2026, 5), 'receipt_no');
        $this->assertContains('NEU', $receipts);
        $this->assertNotContains('ALT', $receipts);
        // Ein übergebener alter Grenzwert bleibt kompatibel, verliert aber
        // gegenüber der später signierten Berichtigung.
        $this->assertSame($receipts, array_column($service->changesAfterSignature(2026, 5, $signedAt), 'receipt_no'));
    }

    public function test_a_booked_group_share_change_is_listed_in_the_december_berichtigung(): void
    {
        $this->travelTo('2027-02-15 10:00:00');
        $token = $this->tokenFor();

        $assetResponse = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Gruppen-Gut', 'invoice_no' => 'GG-1', 'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15', 'cost_cents' => 240000,
            'useful_life_years' => 3, 'business_share' => 25, 'method' => 'linear',
        ])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $assetResponse->json('asset.id'));

        $groupResponse = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => 'Private Gruppe', 'business_share' => 25,
        ])->assertCreated();
        $groupId = (int) $groupResponse->json('group.id');
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
            ->assertOk();

        $groupYear = EaAssetGroupYear::forCurrentBrand()
            ->where('ea_asset_group_id', $groupId)->where('year', 2026)->firstOrFail();
        $cents = (int) $groupYear->nutzungseinlage_beleg_cents;
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12, 'day' => 31,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA',
            'description' => 'Jahresabschluss Private Gruppe (Nutzungseinlage)',
            'e1a_code' => '9130', 'business_share' => 100,
            'amount_cents' => $cents, 'business_amount_cents' => $cents,
            'receipt_no' => (string) $groupYear->nutzungseinlage_beleg_no,
        ]);
        $groupYear->forceFill(['ea_entry_id' => $entry->id, 'status' => 'booked', 'booked_at' => now()])->save();
        $groupYearBefore = $groupYear->fresh()->toArray();
        $entryBefore = $entry->fresh()->toArray();

        $this->signedReport('Monatsbericht-2026-12.pdf', now()->subDay(), 2026, 12);
        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12,
            'status' => 'closed', 'closed_at' => now()->subDay(),
        ]);

        // Reine Anteilsänderung trotz gebuchtem Jahr: 2xx statt 422.
        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'Private Gruppe', 'business_share' => 40,
            ])
            ->assertOk()
            ->assertJsonPath('group.business_share', 40);

        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->firstOrFail();
        $this->assertSame(25, $audit->payload['previous_business_share']);
        $this->assertSame(40, $audit->payload['business_share']);
        $this->assertContains(['year' => 2026, 'month' => 12], $audit->payload['affected_months']);
        $this->assertContains(['year' => 2027, 'month' => 12], $audit->payload['affected_months']);
        $this->assertSame(2027, $audit->payload['change_year']);
        $this->assertSame(2, $audit->payload['change_month']);
        $this->assertSame(36000, (int) $audit->payload['amount_delta_cents']);
        $this->assertStringContainsString('von 25 % auf 40 %', (string) $audit->payload['description']);

        // Der Dezember wird durch die Änderung automatisch dirty.
        $this->assertSame('open', $report->fresh()->status);
        $this->assertNull($report->fresh()->closed_at);
        $dirty = EaAuditLog::where('action', 'month_dirtied')
            ->where('subject_type', 'ea_monthly_report')
            ->where('subject_id', $report->id)->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 12], $dirty->payload['affected_months']);

        // Gebuchte Zeile und gebuchte Buchung bleiben byte-identisch.
        $this->assertSame($groupYearBefore, $groupYear->fresh()->toArray());
        $this->assertSame($entryBefore, $entry->fresh()->toArray());

        $html = $this->berichtigungHtml($token, 2026, 12);
        $this->assertStringContainsString('Anlagegruppe geändert', $html);
        $this->assertStringContainsString('von 25 % auf 40 %', $html);
        $this->assertStringContainsString('360,00 €', $html);
        $this->assertStringContainsString('GR-'.$groupId, $html);
    }

    public function test_a_business_group_share_change_dirties_january_and_not_december(): void
    {
        $this->travelTo('2027-02-15 10:00:00');
        $token = $this->tokenFor();

        $assetResponse = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'AV-Gut', 'invoice_no' => 'AV-1', 'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15', 'cost_cents' => 240000,
            'useful_life_years' => 3, 'business_share' => 60, 'method' => 'linear',
        ])->assertCreated();
        $asset = EaAsset::forCurrentBrand()->findOrFail((int) $assetResponse->json('asset.id'));

        $groupResponse = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => 'AV-Gruppe', 'business_share' => 60,
        ])->assertCreated();
        $groupId = (int) $groupResponse->json('group.id');
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
            ->assertOk();

        // Gebuchte AfA im Dezember 2026: die Buchungswirkung einer
        // AV-Anteilsänderung liegt im Januar des Folgejahres, nicht im
        // Dezember der Buchung selbst.
        $bookedYear = $asset->years()->where('year', 2026)->firstOrFail();
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12, 'day' => 31,
            'direction' => 'expense', 'kind_type' => 'AfA', 'category' => 'AfA',
            'description' => 'Jahresabschluss AV-Gut', 'e1a_code' => '9130',
            'business_share' => 100, 'amount_cents' => 48000, 'business_amount_cents' => 48000,
            'receipt_no' => 'AV-1-2026',
        ]);
        $bookedYear->forceFill([
            'ea_entry_id' => $entry->id, 'status' => 'booked', 'booked_at' => now()->subDays(2),
        ])->save();
        $this->assertNotNull($bookedYear->fresh()->ea_entry_id);

        $december = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026, 'month' => 12,
            'status' => 'closed', 'closed_at' => now()->subDay(),
        ]);
        $january = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2027, 'month' => 1,
            'status' => 'closed', 'closed_at' => now()->subDay(),
        ]);
        $this->signedReport('Monatsbericht-2026-12.pdf', now()->subDay(), 2026, 12);
        $this->signedReport('Monatsbericht-2027-01.pdf', now()->subDay(), 2027, 1);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/asset-groups/{$groupId}", [
                'name' => 'AV-Gruppe', 'business_share' => 70,
            ])
            ->assertOk()
            ->assertJsonPath('group.business_share', 70);

        $audit = EaAuditLog::where('action', 'group_updated')
            ->where('subject_id', $groupId)->firstOrFail();
        $this->assertContains(['year' => 2027, 'month' => 1], $audit->payload['affected_months']);
        $this->assertNotContains(['year' => 2026, 'month' => 12], $audit->payload['affected_months']);

        // Januar wird dirty, Dezember bleibt trotz gültigem Nachweis geschlossen.
        $this->assertSame('open', $january->fresh()->status);
        $this->assertNull($january->fresh()->closed_at);
        $this->assertSame('closed', $december->fresh()->status);
        $this->assertNotNull($december->fresh()->closed_at);

        $dirty = EaAuditLog::where('action', 'month_dirtied')
            ->where('subject_type', 'ea_monthly_report')
            ->where('subject_id', $january->id)->firstOrFail();
        $this->assertSame('api.management.ea.asset-groups.update', $dirty->payload['cause']);
        $this->assertSame('ea_asset_group', $dirty->payload['subject_type']);
        $this->assertContains(['year' => 2027, 'month' => 1], $dirty->payload['affected_months']);
        $this->assertNotContains(['year' => 2026, 'month' => 12], $dirty->payload['affected_months']);
        $this->assertSame(0, EaAuditLog::where('action', 'month_dirtied')
            ->where('subject_type', 'ea_monthly_report')
            ->where('subject_id', $december->id)->count());

        // Die Berichtigung des Januar enthält genau diese Anteilsänderung.
        $html = $this->berichtigungHtml($token, 2027, 1);
        $this->assertStringContainsString('Anlagegruppe geändert', $html);
        $this->assertStringContainsString('von 60 % auf 70 %', $html);
        $this->assertStringContainsString('GR-'.$groupId, $html);
    }

    public function test_an_audit_id_boundary_finds_changes_written_in_the_same_second(): void
    {
        $signedAt = Carbon::parse('2026-05-05 11:00:00');
        $this->signedReport('Monatsbericht-2026-05.pdf', $signedAt);

        // PostgreSQL speichert hier keine Mikrosekunden: Nachweis und Folge-
        // änderung können in derselben Sekunde liegen und sind zeitlich nicht
        // mehr unterscheidbar.
        $sameSecond = Carbon::parse('2026-05-05 12:00:00');
        $first = $this->rawAudit('ea_entry', 'created', [
            'year' => 2026, 'month' => 5, 'receipt_no' => 'ALT',
        ], $sameSecond);
        $second = $this->rawAudit('ea_entry', 'created', [
            'year' => 2026, 'month' => 5, 'receipt_no' => 'NEU',
        ], $sameSecond);
        $this->assertSame(
            $first->created_at->format('Y-m-d H:i:s.u'),
            $second->created_at->format('Y-m-d H:i:s.u'),
        );

        /** @var EaCorrectionAuditService $service */
        $service = app(EaCorrectionAuditService::class);

        // Ohne ID bleibt die bestehende Zeitgrenze unverändert: beide Zeilen
        // liegen nach der Signatur.
        $receipts = static fn (?int $afterLogId): array => array_column(
            $service->changesAfterSignature(2026, 5, $signedAt, $afterLogId),
            'receipt_no',
        );
        $this->assertSame(['ALT', 'NEU'], $receipts(null));

        // Mit ID ist die ID die strikte Grenze: nur die spätere Zeile zählt,
        // obwohl beide created_at in derselben Sekunde liegen.
        $this->assertSame(['NEU'], $receipts($first->id));
        $this->assertSame([], $receipts($second->id));
    }
}
