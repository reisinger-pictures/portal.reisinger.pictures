<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaSignature;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\Support\UsesIsolatedTempDirectory;
use ZipArchive;

/**
 * Issue #317: authentifizierte, brand-scoped Export-Pakete für Monat und Jahr.
 *
 * Die Tests benutzen dieselben Helfer wie die Signatur-Upload-Tests: `book()`
 * erzeugt eine vollständige Beleglage, `signedBytes()` eine echte PAdES-Fassung
 * und `uploadHeaders()` den Multipart-Upload über den regulären Endpunkt.
 */
class EaExportPackageApiTest extends EaBookkeepingTestCase
{
    use UsesIsolatedTempDirectory;

    /** @var list<string> */
    private array $zipPaths = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpIsolatedTempDirectory();

        Storage::fake('local');
        config([
            'file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32)),
        ]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    protected function tearDown(): void
    {
        foreach ($this->zipPaths as $path) {
            if (is_file($path)) {
                @unlink($path);
            }
        }
        $this->tearDownIsolatedTempDirectory();
        parent::tearDown();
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

    /** Belegzeile ohne Buchung — für fremde Marken und weitere Jahre. */
    private function createDocument(
        string $receiptNo,
        int $month,
        ?string $brand = null,
        int $year = 2026,
    ): EaDocument {
        return EaDocument::create([
            'brand' => $brand ?? BrandRegistry::currentId(),
            'year' => $year,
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

    private function storeBytes(EaDocument $document, string $bytes, ?string $brand = null): void
    {
        app(BoundFileEncryption::class)->store(
            (string) $document->storage_path,
            $bytes,
            $brand ?? BrandRegistry::currentId(),
            (string) $document->id,
        );
    }

    private function signDocument(EaDocument $document, string $bytes, ?string $brand = null): void
    {
        $brand = $brand ?? BrandRegistry::currentId();
        $path = sprintf('ea/test/signed-%d.pdf', (int) $document->id);
        app(BoundFileEncryption::class)->store($path, $bytes, $brand, (string) $document->id);

        $document->update([
            'signed_storage_path' => $path,
            'signed_sha256' => hash('sha256', $bytes),
            'signed_mime_type' => 'application/pdf',
            'signed_size_bytes' => strlen($bytes),
            'signed_at' => now(),
            'status' => 'signed',
        ]);
    }

    /** Signierte Berichtsdokumentzeile ohne den Upload-Weg des Monatsberichts. */
    private function signedReportDocument(
        int $year,
        ?int $month,
        string $originalName,
        string $bytes,
        ?string $brand = null,
    ): EaDocument {
        $brand = $brand ?? BrandRegistry::currentId();
        $document = EaDocument::create([
            'brand' => $brand,
            'year' => $year,
            'month' => $month,
            'original_name' => $originalName,
            'storage_path' => sprintf('ea/test/report-%s.pdf', bin2hex(random_bytes(6))),
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen($bytes),
            'sha256' => hash('sha256', $bytes),
            'status' => 'signed',
        ]);
        $this->storeBytes($document, $bytes, $brand);
        $this->signDocument($document, $bytes, $brand);

        return $document;
    }

    private function standardPdf(string $token, int $year = 2026, int $month = 11): string
    {
        return (string) $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/pdf/month?year={$year}&month={$month}")
            ->assertOk()
            ->getContent();
    }

    private function uploadSignedMonthly(string $token, string $bytes, int $year = 2026, int $month = 11): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/monthly-signed', [
            'year' => (string) $year,
            'month' => (string) $month,
            'file' => UploadedFile::fake()->createWithContent('Monatsbericht.pdf', $bytes),
        ]);
    }

    private function zipFrom(TestResponse $response): ZipArchive
    {
        $path = $this->isolatedTempPath('ea-export-'.bin2hex(random_bytes(6)).'.zip');
        $directory = dirname($path);
        if (! is_dir($directory)) {
            mkdir($directory, 0755, true);
        }
        file_put_contents($path, $response->streamedContent());
        $this->zipPaths[] = $path;

        $zip = new ZipArchive;
        $this->assertTrue($zip->open($path) === true, 'Das Export-ZIP ist korrupt.');

        return $zip;
    }

    /** @return list<string> */
    private function zipNames(ZipArchive $zip): array
    {
        $names = [];
        for ($index = 0; $index < $zip->numFiles; $index++) {
            $name = $zip->getNameIndex($index);
            if ($name !== false) {
                $names[] = $name;
            }
        }

        return $names;
    }

    /** @return list<string> */
    private function namesContaining(ZipArchive $zip, string $needle): array
    {
        return array_values(array_filter(
            $this->zipNames($zip),
            static fn (string $name): bool => str_contains($name, $needle),
        ));
    }

    public function test_scope_signed_without_a_signed_pdf_returns_a_german_409_without_a_fallback(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $this->storeBytes(
            EaDocument::forCurrentBrand()->where('receipt_no', 'R-2026-008')->firstOrFail(),
            '%PDF-1.4 unsigniert',
        );

        // Ein manueller Eintrag — auch mit Testanbieter — ist keine PDF-Fassung.
        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 11,
            'provider' => 'test-provider',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        // Auch eine vorhandene, aber unsignierte Berichtsdokumentzeile darf nicht
        // als signierte Fassung durchgereicht werden.
        $unsigned = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 11,
            'original_name' => 'Monatsbericht-2026-11.pdf',
            'storage_path' => 'ea/test/unsigned-report.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 14,
            'sha256' => hash('sha256', '%PDF-1.4 unsigniert'),
            'status' => 'unsigned',
        ]);
        $this->storeBytes($unsigned, '%PDF-1.4 unsigniert');

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=signed')
            ->assertStatus(409)
            ->assertJsonPath('message', 'Für 11/2026 liegt noch keine signierte PDF vor. Bitte zuerst den Monatsbericht signieren und hochladen.')
            ->assertJsonPath('reason', 'missing_signed_pdf');

        $this->assertStringNotContainsString('%PDF', (string) $response->getContent());
    }

    public function test_scope_signed_delivers_exactly_the_bytes_of_download_signed(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $documentId = (int) $this->uploadSignedMonthly($token, $signed)
            ->assertOk()
            ->json('document.id');
        $document = EaDocument::forCurrentBrand()->findOrFail($documentId);

        $export = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=signed')
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf')
            ->assertHeader('Content-Disposition', 'attachment; filename=Monatsbericht-2026-11.pdf');
        $exportedBytes = $export->streamedContent();

        $download = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$document->id}/signed/download")
            ->assertOk();

        $this->assertSame($signed, $exportedBytes);
        $this->assertSame($download->streamedContent(), $exportedBytes);
    }

    public function test_scope_all_contains_the_report_and_all_documents_of_the_period(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-011A');
        $this->storeBytes(EaDocument::forCurrentBrand()->where('receipt_no', 'R-2026-011A')->firstOrFail(), '%PDF-1.4 Beleg A');
        $second = $this->book('R-2026-011B', 2000);
        $secondDocument = EaDocument::forCurrentBrand()->where('receipt_no', 'R-2026-011B')->firstOrFail();
        $this->storeBytes($secondDocument, '%PDF-1.4 Beleg B');
        $this->signDocument($secondDocument, '%PDF-1.4 signierter Beleg B');

        $december = $this->book('R-2026-012', 700, 12);
        $this->storeBytes(EaDocument::forCurrentBrand()->where('receipt_no', $december->receipt_no)->firstOrFail(), '%PDF-1.4 Dezember');
        $this->book('R-FOREIGN', 99999, 11, self::OTHER_BRAND);
        $foreignDocument = $this->createDocument('R-FOREIGN', 11, self::OTHER_BRAND);
        $this->storeBytes($foreignDocument, '%PDF-1.4 fremde Marke', self::OTHER_BRAND);

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=all')
            ->assertOk()
            ->assertHeader('Content-Type', 'application/zip')
            ->assertHeader('Content-Disposition', 'attachment; filename=EA-Monat-2026-11.zip');
        $zip = $this->zipFrom($response);

        $reportNames = $this->namesContaining($zip, 'Monatsbericht-2026-11.pdf');
        $this->assertCount(1, $reportNames);
        $this->assertStringStartsWith('%PDF-', (string) $zip->getFromName($reportNames[0]));

        $firstNames = $this->namesContaining($zip, 'R-2026-011A');
        $secondNames = $this->namesContaining($zip, 'R-2026-011B');
        $this->assertCount(1, $firstNames);
        $this->assertCount(2, $secondNames);
        $this->assertSame('%PDF-1.4 Beleg A', $zip->getFromName($firstNames[0]));
        $signedNames = array_values(array_filter($secondNames, static fn (string $name): bool => str_contains($name, 'signiert')));
        $this->assertCount(1, $signedNames);
        $this->assertSame('%PDF-1.4 signierter Beleg B', $zip->getFromName($signedNames[0]));

        $this->assertSame([], $this->namesContaining($zip, 'R-FOREIGN'));
        $this->assertSame([], $this->namesContaining($zip, 'R-2026-012'));
        $zip->close();
    }

    public function test_duplicate_receipt_names_get_distinct_zip_entries(): void
    {
        $token = $this->tokenFor();
        $bytes = ['%PDF-1.4 erster Beleg', '%PDF-1.4 zweiter Beleg'];

        foreach ($bytes as $index => $contents) {
            $document = EaDocument::create([
                'brand' => BrandRegistry::currentId(),
                'year' => 2026,
                'month' => 11,
                'receipt_no' => 'R-DUP',
                'original_name' => 'Beleg.pdf',
                'storage_path' => 'ea/test/duplicate-'.$index.'.pdf',
                'mime_type' => 'application/pdf',
                'size_bytes' => strlen($contents),
                'sha256' => hash('sha256', $contents),
                'status' => 'uploaded',
            ]);
            $this->storeBytes($document, $contents);
        }

        $zip = $this->zipFrom($this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=all')
            ->assertOk());
        $names = $this->namesContaining($zip, 'R-DUP');

        $this->assertCount(2, $names);
        $this->assertNotSame($names[0], $names[1]);
        $this->assertEqualsCanonicalizing($bytes, [
            $zip->getFromName($names[0]),
            $zip->getFromName($names[1]),
        ]);
        $zip->close();
    }

    public function test_authentication_year_month_and_scope_are_enforced_with_german_422(): void
    {
        $this->get('/api/management/ea/export/month?year=2026&month=11&scope=all')->assertUnauthorized();

        $token = $this->tokenFor();
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2025&month=11&scope=all')
            ->assertUnprocessable()
            ->assertJsonPath('errors.year.0', 'Buchungsjahre ab 2026; 2025 wird nicht als Buchungsjahr akzeptiert.');
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=13&scope=all')
            ->assertUnprocessable()
            ->assertJsonPath('errors.month.0', 'Der Monat muss zwischen 1 und 12 liegen.');
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=unknown')
            ->assertUnprocessable()
            ->assertJsonPath('errors.scope.0', 'Der Export-Umfang muss "signed" oder "all" sein.');
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/year?year=2026&scope=unknown')
            ->assertUnprocessable()
            ->assertJsonPath('errors.scope.0', 'Der Export-Umfang muss "signed" oder "all" sein.');
    }

    public function test_foreign_brand_data_is_never_exported(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $this->signedReportDocument(2026, 11, 'Monatsbericht-2026-11.pdf', '%PDF-1.4 fremd signiert', self::OTHER_BRAND);
        $this->book('R-FOREIGN', 99999, 11, self::OTHER_BRAND);
        $foreignDocument = $this->createDocument('R-FOREIGN', 11, self::OTHER_BRAND);
        $this->storeBytes($foreignDocument, '%PDF-1.4 fremde Marke', self::OTHER_BRAND);

        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=signed')
            ->assertStatus(409)
            ->assertJsonPath('reason', 'missing_signed_pdf');

        $zip = $this->zipFrom($this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=all')
            ->assertOk());
        $this->assertSame([], $this->namesContaining($zip, 'R-FOREIGN'));
        $reportNames = $this->namesContaining($zip, 'Monatsbericht-2026-11.pdf');
        $this->assertNotSame('%PDF-1.4 fremd signiert', $zip->getFromName($reportNames[0]));
        $zip->close();
    }

    public function test_an_incomplete_month_is_rejected_with_the_same_422_as_the_month_pdf(): void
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

        $pdf = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/month?year=2026&month=11')
            ->assertUnprocessable();
        $export = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=11&scope=all')
            ->assertUnprocessable();

        $this->assertSame($pdf->json('message'), $export->json('message'));
        $this->assertSame($pdf->json('error'), $export->json('error'));
        $this->assertSame($pdf->json('missing_receipts'), $export->json('missing_receipts'));
        $this->assertSame(['R-OHNE-BELEG'], $export->json('missing_receipts'));
    }

    public function test_year_scope_uses_only_the_signed_annual_report(): void
    {
        $token = $this->tokenFor();
        $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/year?year=2026&scope=signed')
            ->assertStatus(409)
            ->assertJsonPath('message', 'Für das Jahr 2026 liegt noch keine signierte PDF vor. Bitte zuerst den Jahresbericht signieren und hochladen.');

        $signed = '%PDF-1.4 Jahresbericht signiert';
        $this->signedReportDocument(2026, null, 'Jahresbericht-2026.pdf', $signed);
        // Ein signierter Monatsbericht ist kein Jahresbericht.
        $this->signedReportDocument(2026, 11, 'Monatsbericht-2026-11.pdf', '%PDF-1.4 Monat signiert');

        $export = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/year?year=2026&scope=signed')
            ->assertOk()
            ->assertHeader('Content-Disposition', 'attachment; filename=Jahresbericht-2026.pdf');
        $this->assertSame($signed, $export->streamedContent());
    }

    public function test_year_package_includes_month_null_documents_but_no_other_years(): void
    {
        $token = $this->tokenFor();
        $annual = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => null,
            'receipt_no' => 'R-JAHR',
            'original_name' => 'Anlagenverzeichnis-2026.pdf',
            'storage_path' => 'ea/test/R-JAHR.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'R-JAHR'),
            'status' => 'uploaded',
        ]);
        $this->storeBytes($annual, '%PDF-1.4 Anlagenverzeichnis');
        $monthly = $this->book('R-2026-011A');
        $this->storeBytes(EaDocument::forCurrentBrand()->where('receipt_no', $monthly->receipt_no)->firstOrFail(), '%PDF-1.4 Beleg A');
        $later = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2027,
            'month' => 11,
            'receipt_no' => 'R-2027-X',
            'original_name' => 'R-2027-X.pdf',
            'storage_path' => 'ea/test/R-2027-X.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'R-2027-X'),
            'status' => 'uploaded',
        ]);
        $this->storeBytes($later, '%PDF-1.4 anderes Jahr');

        $zip = $this->zipFrom($this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/year?year=2026&scope=all')
            ->assertOk()
            ->assertHeader('Content-Disposition', 'attachment; filename=EA-Jahr-2026.zip'));

        $this->assertCount(1, $this->namesContaining($zip, 'Jahresbericht-2026.pdf'));
        $this->assertCount(1, $this->namesContaining($zip, 'R-JAHR'));
        $this->assertCount(1, $this->namesContaining($zip, 'R-2026-011A'));
        $this->assertSame([], $this->namesContaining($zip, 'R-2027-X'));
        $zip->close();
    }
}
