<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Services\Ea\EaMonthLockService;
use App\Services\Ea\EaMonthlyReportService;
use App\Services\Ea\EaPdfService;
use App\Services\Ea\EaPdfTextService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * Issue #311: die signierte Monats-PDF kommt aus dem normalen
 * `GET /ea/pdf/month`-Download, trägt keinen Marker und wird über ihren Text
 * an den aktuellen Monatsbericht gebunden. Alle Signaturen sind echte
 * CMS-/PAdES-Signaturen aus dem vorhandenen Test-Helfer, ohne Trust-Prüfung.
 */
class EaMonthlySignedPdfUploadApiTest extends EaBookkeepingTestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        Storage::fake('local');
        config([
            'file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32)),
        ]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    private function book(string $receiptNo, int $cents = 50000, int $month = 11, ?string $brand = null): EaEntry
    {
        $entry = EaEntry::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => 4,
            'direction' => 'income',
            'kind_type' => 'Honorar',
            'category' => 'Honorar',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => $cents,
            'business_amount_cents' => $cents,
            'receipt_no' => $receiptNo,
            'description' => 'Monatsbericht '.$receiptNo,
        ]);

        if ($brand === null) {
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

        return $entry;
    }

    private function standardPdf(string $token, int $year = 2026, int $month = 11): string
    {
        $response = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/pdf/month?year={$year}&month={$month}")
            ->assertOk();

        return (string) $response->getContent();
    }

    private function upload(string $token, string $bytes, int $year = 2026, int $month = 11): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/monthly-signed', [
            'year' => (string) $year,
            'month' => (string) $month,
            'file' => UploadedFile::fake()->createWithContent('Monatsbericht.pdf', $bytes),
        ]);
    }

    public function test_rendering_the_same_statement_twice_gives_identical_normalized_text(): void
    {
        $this->book('R-2026-008');
        $service = app(EaMonthlyReportService::class);
        $text = app(EaPdfTextService::class);
        $pdf = app(EaPdfService::class);

        $first = $text->normalize($text->extractText($pdf->monthly($service->statement(2026, 11))));
        $second = $text->normalize($text->extractText($pdf->monthly($service->statement(2026, 11))));

        $this->assertNotSame('', $first);
        $this->assertSame($first, $second, 'The extracted report text must be stable across renderings.');
        $this->assertStringContainsString('Monatsbericht', $first);
        $this->assertStringContainsString('Zeitraum: 11/2026', $first);
        $this->assertStringContainsString('R-2026-008', $first);
    }

    public function test_valid_signed_standard_monthly_pdf_is_accepted_and_locks_the_month(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $response = $this->upload($token, $signed)
            ->assertOk()
            ->assertJsonPath('document.status', 'signed')
            ->assertJsonPath('document.original_name', 'Monatsbericht-2026-11.pdf')
            ->assertJsonPath('document.year', 2026)
            ->assertJsonPath('document.month', 11)
            ->assertJsonPath('document.sha256', hash('sha256', $signed))
            ->assertJsonPath('document.signed_sha256', hash('sha256', $signed))
            ->assertJsonPath('document.signed_size_bytes', strlen($signed))
            // Issue #320: der gespeicherte Nachweis schließt den Monat.
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');

        $document = EaDocument::forCurrentBrand()->findOrFail($response->json('document.id'));
        $this->assertNotNull($document->signed_at);
        $this->assertSame($document->storage_path, $document->signed_storage_path);
        $this->assertTrue(Storage::disk('local')->exists((string) $document->signed_storage_path));
        // Kein unsigned Dokument und kein Marker: nur der Beleg und die eine
        // signierte Monatszeile existieren; letztere trägt die Bytes einmal.
        $this->assertSame(2, EaDocument::count());
        $this->assertSame(1, EaDocument::where('original_name', 'Monatsbericht-2026-11.pdf')->count());
        $this->assertFalse(EaDocument::where('status', 'unsigned')->exists());
        $this->assertStringNotContainsString('%EURDOC:', app(BoundFileEncryption::class)->read(
            (string) $document->storage_path,
            BrandRegistry::currentId(),
            (string) $document->id,
        ));
        $this->assertTrue(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 11));
        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'signed_uploaded', 'subject_type' => 'ea_document']);

        $report = EaMonthlyReport::forCurrentBrand()->firstOrFail();
        $this->assertSame('closed', $report->status);
        $this->assertNotNull($report->closed_at);
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'signed_uploaded')->count());

        $download = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/signed/download")
            ->assertOk();
        $this->assertSame($signed, $download->streamedContent());
    }

    public function test_bookings_changed_after_the_download_reject_the_stale_signed_pdf(): void
    {
        $token = $this->tokenFor();
        $entry = $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        // Der Monat bleibt vollständig; nur der Betrag ändert sich nach dem
        // Signieren. Genau das darf der Inhaltsvergleich erkennen.
        $entry->update(['amount_cents' => 60000, 'business_amount_cents' => 60000]);

        $this->upload($token, $signed)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'stale_content')
            ->assertJsonPath('error', 'Die hochgeladene PDF entspricht nicht dem aktuellen Monatsbericht für 11/2026.')
            ->assertJsonPath('action', 'Erzeugen Sie den Monatsbericht neu, signieren Sie die aktuelle Fassung und laden Sie sie erneut hoch.');

        $this->assertSame(1, EaDocument::count(), 'The rejected upload must not create a document.');
        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 11));
    }

    public function test_a_new_booking_after_the_download_rejects_the_stale_signed_pdf(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $this->book('R-2026-009', 1200);

        $this->upload($token, $signed)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'stale_content');
    }

    public function test_unsigned_and_appended_junk_pdfs_are_rejected(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $standard = $this->standardPdf($token);

        $this->upload($token, $standard)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_signature')
            ->assertJsonPath('error', 'Die hochgeladene PDF-Datei enthält keine gültige Signatur über ihren eigenen Inhalt.');

        // Angehängter Text außerhalb der Seitenströme ändert den sichtbaren
        // Inhalt nicht; er scheitert daher an der Signatur, nicht am Inhalt.
        $this->upload($token, $standard."\n%FAKE-SIGNATURE%\n")
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_signature');

        $this->assertSame(1, EaDocument::count());
    }

    public function test_a_signed_pdf_of_another_month_or_brand_is_rejected(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $this->book('R-FOREIGN', 99999, 11, self::OTHER_BRAND);
        $this->book('R-2026-DEC', 700, 12);

        $december = $this->signedBytes($this->standardPdf($token, 2026, 12));
        $this->upload($token, $december)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'stale_content');

        $foreign = $this->signedBytes($this->standardPdf($token, 2026, 11));
        // Die fremde Buchung erscheint nicht im eigenen Bericht: dieselben
        // owned Bytes sind gültig, eine fremde Fassung wäre es nicht.
        $this->upload($token, $foreign)->assertOk();
        $this->assertTrue(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 11));
        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 12));
        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2025, 11));
    }

    public function test_a_second_upload_for_a_signed_month_is_refused(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $this->upload($token, $signed)->assertOk();
        $first = EaDocument::forCurrentBrand()->firstOrFail();

        $this->upload($token, $signed)
            ->assertStatus(409)
            ->assertJsonPath('reason', 'already_signed')
            ->assertJsonPath('error', 'Für diesen Monat liegt bereits eine signierte Monatsbericht-PDF vor.');

        $this->assertSame(2, EaDocument::count());
        $this->assertSame($first->signed_sha256, $first->fresh()->signed_sha256);
        // Ein zweiter Upload ist 409 und schreibt weder eine zweite Signatur
        // noch einen zweiten Abschluss-Audit.
        $this->assertSame(1, EaAuditLog::where('action', 'signed_uploaded')->count());
        $this->assertSame(1, EaAuditLog::where('action', 'month_closed')->count());
    }

    /**
     * D-135: offene Prüfungen blockieren den Upload, bevor irgendeine
     * signierte Fassung entsteht. Die alte Antwort 200 mit `closed: false`
     * war ein Dead End — die gespeicherte PDF verhinderte den zweiten Upload
     * als `already_signed` (409), ohne den Monat zu schließen.
     */
    public function test_failed_checks_reject_the_signed_upload_before_storing_any_bytes(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $broken = $this->book('R-2026-009');
        $broken->update(['description' => '']);

        $signed = $this->signedBytes($this->standardPdf($token));
        $filesBefore = Storage::disk('local')->allFiles();

        $response = $this->upload($token, $signed)
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'checks')
            ->assertJsonPath('error', 'Offene Prüfungen blockieren den Monatsabschluss: DESCRIPTION.')
            ->assertJsonPath('failed_checks.0.code', 'DESCRIPTION')
            ->assertJsonPath('count', 1);

        $this->assertStringContainsString(
            'Der Monat 11/2026 ist noch nicht abschließbar: 1 Prüfung(en) sind offen (DESCRIPTION).',
            (string) $response->json('action'),
        );
        $this->assertSame($filesBefore, Storage::disk('local')->allFiles(), 'Die Ablehnung darf keine signierten Bytes schreiben.');
        $this->assertSame(0, EaDocument::where('original_name', 'Monatsbericht-2026-11.pdf')->count());
        $this->assertTrue(EaDocument::whereNotNull('signed_storage_path')->doesntExist());
        $this->assertDatabaseCount('ea_monthly_reports', 0);
        $this->assertFalse(app(EaMonthLockService::class)->isClosed(2026, 11));
        $this->assertFalse(app(EaMonthLockService::class)->hasSignedMonthPdf(2026, 11));
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
        $this->assertSame(0, EaAuditLog::where('action', 'signed_uploaded')->count());

        // Nach der Korrektur ist derselbe Upload wieder möglich: kein Dead End.
        $broken->update(['description' => 'Monatsbericht R-2026-009']);

        $this->upload($token, $this->signedBytes($this->standardPdf($token)))
            ->assertOk()
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');
    }

    /**
     * Issue #320: ein Altbestand mit `closed` wird nicht erneut geschlossen —
     * der Abschlusszeitpunkt bleibt und es entsteht kein zweiter Audit.
     */
    public function test_uploading_for_an_already_closed_month_preserves_closed_at_and_audit(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $closedAt = now()->subDay();
        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 11,
            'status' => 'closed',
            'closed_at' => $closedAt,
        ]);

        $signed = $this->signedBytes($this->standardPdf($token));

        $this->upload($token, $signed)
            ->assertOk()
            ->assertJsonPath('closed', true)
            ->assertJsonPath('report.status', 'closed');

        $this->assertSame($closedAt->toIso8601String(), $report->fresh()->closed_at?->toIso8601String());
        $this->assertSame(0, EaAuditLog::where('action', 'month_closed')->count());
    }

    public function test_an_incomplete_month_is_rejected_with_the_pdf_endpoint_message(): void
    {
        $token = $this->tokenFor();
        EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 11,
            'day' => 4,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'R-OHNE-BELEG',
            'description' => 'unvollständig',
        ]);

        $this->upload($token, '%PDF-1.4')
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'missing_receipts')
            ->assertJsonPath('error', 'Unvollständige Beleglage: 1 Beleg(e) ohne Dokument.')
            ->assertJsonPath('missing_receipts.0', 'R-OHNE-BELEG');

        $this->assertSame(0, EaDocument::count());
    }

    public function test_file_validation_year_month_and_authentication_are_enforced(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');

        $this->postJson('/api/management/ea/documents/monthly-signed', [])->assertUnauthorized();

        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/monthly-signed', [
                'year' => '2026',
                'month' => '11',
                'file' => UploadedFile::fake()->create('script.txt', 1, 'text/plain'),
            ])
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_file');

        $this->withHeaders($this->uploadHeaders($token))
            ->post('/api/management/ea/documents/monthly-signed', [
                'year' => '2026',
                'month' => '11',
                'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            ])
            ->assertUnprocessable()
            ->assertJsonPath('reason', 'invalid_file');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/monthly-signed', [
            'year' => 2025,
            'month' => 11,
        ])->assertUnprocessable()->assertJsonPath('reason', 'invalid_request');
        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/documents/monthly-signed', [
            'year' => 2026,
            'month' => 13,
        ])->assertUnprocessable()->assertJsonPath('errors.month.0', 'Der Monat muss zwischen 1 und 12 liegen.');

        $this->assertSame(1, EaDocument::count());
    }
}
