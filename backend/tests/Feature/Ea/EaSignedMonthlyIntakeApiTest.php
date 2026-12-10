<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaMonthlyReportService;
use App\Services\Ea\EaPdfService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;

/**
 * #398 (Owner 2026-12-10): Die signierte Standard-Monats-PDF **ohne Marker**
 * wird vom Intake erkannt (Dateiname + Text-Zeitraum, CMS-Signatur und
 * Volltextbindung wie beim eigenständigen Monats-Upload, #311) und läuft
 * ohne Vorschau-Dialog in ein Dokument ihres erkannten Monats — nie in
 * eine Buchung. Mehrdeutige oder fehlende Zeiträume, unsignierte und
 * nicht-monatliche PDFs bleiben unverändert in der Vorschau.
 */
class EaSignedMonthlyIntakeApiTest extends EaBookkeepingTestCase
{
    private const CLASSIFY = '/api/management/ea/documents/intake/classify';

    private const MONTHLY_SIGNED = '/api/management/ea/documents/monthly-signed';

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

    public function test_a_signed_standard_monthly_pdf_without_marker_is_classified_without_side_effects(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $response = $this->classify($token, $signed, 'Monatsbericht-2026-11.pdf');

        $response->assertOk()
            ->assertJsonPath('kind', 'signed_monthly')
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 11)
            ->assertJsonPath('document_name', 'Monatsbericht-2026-11.pdf')
            ->assertJsonPath('similar_documents', []);
        // classify bleibt nebenwirkungsfrei: nur der gebuchte Beleg existiert.
        $this->assertSame(1, EaDocument::count());
        $this->assertSame(1, EaEntry::count());
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'signed_uploaded']);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /**
     * #398/#403: Eine signierte Monats-PDF mit einem ähnlichen vorhandenen
     * Beleg trägt dieselben `similar_documents` wie die Vorschau; der Client
     * interponiert dann die Gegenüberstellung statt des Auto-Uploads.
     * `classify` bleibt nebenwirkungsfrei — kein neues Dokument.
     */
    public function test_a_signed_monthly_pdf_with_a_similar_existing_document_carries_the_hits_without_side_effects(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $existing = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 11,
            'original_name' => 'Monatsbericht-2026-11.pdf',
            'storage_path' => 'ea/test/bestehende-monatsbericht-2026-11.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen($signed),
            'sha256' => hash('sha256', $signed),
            'status' => 'signed',
        ]);
        $documentsBefore = EaDocument::count();
        $entriesBefore = EaEntry::count();

        $response = $this->classify($token, $signed, 'Monatsbericht-2026-11.pdf');

        $response->assertOk()
            ->assertJsonPath('kind', 'signed_monthly')
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 11)
            ->assertJsonPath('document_name', 'Monatsbericht-2026-11.pdf');
        $hits = $response->json('similar_documents');
        $this->assertIsArray($hits);
        $this->assertNotEmpty($hits, 'Ein bytegleicher vorhandener Monatsbericht muss als Treffer gemeldet werden.');
        $hit = collect($hits)->firstWhere('id', (int) $existing->id);
        $this->assertNotNull($hit, 'Der vorhandene Monatsbericht muss in similar_documents stehen.');
        $this->assertSame('exact', $hit['similarity']);
        $this->assertContains('sha256', $hit['reasons']);
        $this->assertTrue($hit['sha256_match']);
        // classify bleibt nebenwirkungsfrei: kein neues Dokument, keine Buchung.
        $this->assertSame($documentsBefore, EaDocument::count());
        $this->assertSame($entriesBefore, EaEntry::count());
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'signed_uploaded']);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    public function test_the_auto_upload_creates_only_the_monthly_document_and_no_booking(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $signed = $this->signedBytes($this->standardPdf($token));

        $decision = $this->classify($token, $signed, 'Monatsbericht-2026-11.pdf')->assertOk();
        $entriesBefore = EaEntry::count();

        // Der Client-Auto-Upload (#398) ruft mit dem erkannten Zeitraum
        // denselben Endpunkt wie der explizite Monats-Dialog (#311).
        $this->withHeaders($this->uploadHeaders($token))->post(self::MONTHLY_SIGNED, [
            'year' => (string) $decision->json('year'),
            'month' => (string) $decision->json('month'),
            'file' => UploadedFile::fake()->createWithContent('Monatsbericht-2026-11.pdf', $signed),
        ])->assertOk()
            ->assertJsonPath('document.status', 'signed')
            ->assertJsonPath('document.original_name', 'Monatsbericht-2026-11.pdf')
            ->assertJsonPath('document.year', 2026)
            ->assertJsonPath('document.month', 11);

        $this->assertDatabaseHas('ea_documents', [
            'original_name' => 'Monatsbericht-2026-11.pdf',
            'brand' => BrandRegistry::currentId(),
        ]);
        $this->assertSame($entriesBefore, EaEntry::count(), 'Der Auto-Upload darf keine Buchung erzeugen.');
        $this->assertSame(2, EaDocument::count());
        $this->assertSame(1, EaDocument::where('original_name', 'Monatsbericht-2026-11.pdf')->count());
    }

    public function test_a_filename_text_period_mismatch_falls_back_to_preview(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $this->book('R-2026-DEC', 700, 12);
        // Dezember-Inhalt unter November-Dateinamen: nie raten.
        $december = $this->signedBytes($this->standardPdf($token, 2026, 12));

        $this->classify($token, $december, 'Monatsbericht-2026-11.pdf')
            ->assertOk()
            ->assertJsonPath('kind', 'preview');

        $this->assertSame(2, EaDocument::count());
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'signed_uploaded']);
    }

    public function test_an_unsigned_monthly_pdf_falls_back_to_preview(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');

        $this->classify($token, $this->standardPdf($token), 'Monatsbericht-2026-11.pdf')
            ->assertOk()
            ->assertJsonPath('kind', 'preview');

        $this->assertSame(1, EaDocument::count());
    }

    public function test_a_signed_non_monthly_pdf_stays_a_preview(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $annual = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/pdf/annual?year=2026')
            ->assertOk()
            ->getContent();
        $signedAnnual = $this->signedBytes((string) $annual);

        $this->classify($token, $signedAnnual, 'Jahresbericht-2026.pdf')
            ->assertOk()
            ->assertJsonPath('kind', 'preview');

        $this->assertSame(1, EaDocument::count());
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'signed_uploaded']);
    }

    public function test_a_signed_monthly_pdf_of_another_brand_falls_back_to_preview(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $this->book('R-FOREIGN-11', 99999, 11, self::OTHER_BRAND);

        try {
            BrandRegistry::set(new BrandConfig(self::OTHER_BRAND, 'SRP', 'rp', 'SRP', null, null));
            $foreignPdf = app(EaPdfService::class)->monthly(
                app(EaMonthlyReportService::class)->statement(2026, 11),
            );
        } finally {
            BrandRegistry::reset();
        }

        $signedForeign = $this->signedBytes($foreignPdf);

        $this->classify($token, $signedForeign, 'Monatsbericht-2026-11.pdf')
            ->assertOk()
            ->assertJsonPath('kind', 'preview');

        $this->assertSame(1, EaDocument::forCurrentBrand()->count());
        $this->assertDatabaseMissing('ea_audit_logs', ['action' => 'signed_uploaded']);
    }

    /** #398/Q9: asset-gebundene Uploads lehnen die Monats-PDF mit 422 ab. */
    public function test_an_asset_bound_signed_monthly_pdf_is_rejected_without_persisting_anything(): void
    {
        $token = $this->tokenFor();
        $this->book('R-2026-008');
        $asset = $this->makeAsset();
        $signed = $this->signedBytes($this->standardPdf($token));

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents', [
            'file' => UploadedFile::fake()->createWithContent('Monatsbericht-2026-11.pdf', $signed),
            'year' => 2026,
            'month' => 11,
            'asset_id' => $asset->id,
        ])->assertUnprocessable()
            ->assertJsonPath('message', 'Diese Datei kann nicht mit einem Anlagegut verknüpft werden.')
            ->assertJsonPath('error', 'Das ist eine signierte Monatsbericht-PDF; bitte laden Sie sie im Belege-Bereich hoch, damit sie dem richtigen Monat zugeordnet wird.')
            ->assertJsonPath('reason_code', 'signed_monthly')
            ->assertJsonMissingPath('document');

        $this->assertSame(1, EaDocument::count(), 'Nur der gebuchte Beleg bleibt; kein Monats-Dokument, kein Pivot.');
        $this->assertDatabaseCount('ea_asset_documents', 0);
        $this->assertSame([], Storage::disk('local')->allFiles());
    }

    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    private function classify(string $token, string $bytes, string $filename): TestResponse
    {
        return $this->withHeaders($this->uploadHeaders($token))->post(self::CLASSIFY, [
            'file' => UploadedFile::fake()->createWithContent($filename, $bytes),
        ]);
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
        return (string) $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/pdf/month?year={$year}&month={$month}")
            ->assertOk()
            ->getContent();
    }

    private function makeAsset(): EaAsset
    {
        return EaAsset::create([
            'brand' => BrandRegistry::currentId(),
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
