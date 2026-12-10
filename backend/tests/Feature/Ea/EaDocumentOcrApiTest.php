<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaDocument;
use App\Models\EaDocumentOcrAnalysis;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;
use RuntimeException;

/**
 * Portal #183: OCR beim Upload ausführen und die Analyse brand-scoped
 * speichern. Ein OCR-Fehler ist kein Upload-Fehler; die Analyse trägt den
 * typisierten Grund und der Beleg bleibt gespeichert.
 *
 * Der OCR-Lauf selbst wird über einen Test-Runner bzw. -Rasteriser ersetzt;
 * die echten Werkzeuge sind über #160/D-82 abgedeckt.
 */
class EaDocumentOcrApiTest extends EaBookkeepingTestCase
{
    /** Symfony 8 setzt bei Test-Uploads keinen Multipart-Content-Type mehr. */
    private function uploadHeaders(string $token): array
    {
        return array_merge($this->bearer($token), ['Content-Type' => 'multipart/form-data; boundary=eurboundary']);
    }

    protected function setUp(): void
    {
        parent::setUp();
        Storage::fake('local');
    }

    public function test_upload_with_ocr_creates_the_document_and_its_analysis(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr("Musterfirma\nRechnung Nr: INV-2026-7\n15.05.2026\nGesamt 1.234,56 €");

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-SV-1',
            'expected_amount_cents' => 123456,
            'expected_date' => '2026-05-15',
            'draft_kind' => 'sv',
        ]);

        $response->assertCreated();
        $response->assertJsonPath('document.receipt_no', 'R-SV-1');
        $response->assertJsonPath('document.ocr.status', 'ok');
        $response->assertJsonPath('document.ocr.amount_cents', 123456);
        $response->assertJsonPath('document.ocr.expected_amount_cents', 123456);
        $response->assertJsonPath('document.ocr.date', '2026-05-15');
        $response->assertJsonPath('document.ocr.external_receipt_no', 'INV-2026-7');
        $response->assertJsonPath('ocr.status', 'ok');
        $response->assertJsonPath('ocr.candidates.0.cents', 123456);
        $response->assertJsonPath('ocr.candidates.0.matches_draft', true);
        $response->assertJsonPath('ocr.candidates.0.role', 'total');

        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 1);
        $this->assertDatabaseHas('ea_document_ocr_analyses', [
            'brand' => BrandRegistry::currentId(),
            'status' => 'ok',
            'draft_kind' => 'sv',
            'amount_cents' => 123456,
        ]);

        // Beratend: keine Buchung, kein zusätzlicher Audit-Eintrag.
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    /**
     * Regression: der Browser sendet FormData und damit einen numerischen
     * String. `integer` akzeptiert ihn, der strikte ?int-Parameter des
     * OCR-Dienstes nicht — ohne Cast antwortet der Upload mit 500 (#180).
     */
    public function test_a_formdata_amount_string_is_cast_to_whole_cents(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr('Gesamt 42,50 €');

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-FORMDATA',
            'expected_amount_cents' => '4250',
            'draft_kind' => 'sv',
        ]);

        $response->assertCreated()
            ->assertJsonPath('ocr.status', 'ok')
            ->assertJsonPath('ocr.expected_amount_cents', 4250)
            ->assertJsonPath('document.ocr.expected_amount_cents', 4250);
    }

    public function test_a_wrong_file_type_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->create('notizen.txt', 1, 'text/plain'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-300-OCR',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Bitte laden Sie eine PDF-, PNG- oder JPEG-Datei hoch.');
        $this->assertStringContainsString('PDF-, PNG- oder JPEG', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 0);
    }

    public function test_an_oversized_file_is_rejected_with_a_german_message(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->create('gross.pdf', 10241, 'application/pdf'),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-300-OCR',
        ]);

        $response->assertUnprocessable()
            ->assertJsonPath('errors.file.0', 'Die Datei darf maximal 10 MB groß sein.');
        $this->assertStringContainsString('maximal 10 MB', (string) $response->json('errors.file.0'));
        $this->assertStringNotContainsString('The file field', (string) $response->json('message'));
        $this->assertStringNotContainsString('(and ', (string) $response->json('message'));
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 0);
    }

    public function test_the_stored_analysis_is_returned_by_the_document_list_after_a_reload(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr("Gesamt 42,50 €\n02.06.2026");

        $created = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-RELOAD',
            'expected_amount_cents' => 4250,
        ])->assertCreated();

        $id = (int) $created->json('document.id');

        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/documents?year=2026');
        $response->assertOk();

        $document = collect($response->json('documents'))->firstWhere('id', $id);
        $this->assertNotNull($document);
        $this->assertSame('ok', $document['ocr']['status']);
        $this->assertSame(4250, $document['ocr']['amount_cents']);
        $this->assertSame(4250, $document['ocr']['expected_amount_cents']);
        $this->assertNotNull($document['ocr']['checked_at']);
    }

    public function test_a_repeated_analysis_updates_the_same_row(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr('Gesamt 10,00 €');

        $id = (int) $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-WIEDER',
            'expected_amount_cents' => 1000,
        ])->assertCreated()->json('document.id');

        $first = EaDocumentOcrAnalysis::query()->firstOrFail();

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/documents/{$id}/ocr")
            ->assertOk()
            ->assertJsonPath('ocr.status', 'ok')
            // Ohne neuen Erwartungswert gilt der gespeicherte weiter.
            ->assertJsonPath('ocr.expected_amount_cents', 1000);

        $this->assertDatabaseCount('ea_document_ocr_analyses', 1);
        $this->assertSame($first->id, EaDocumentOcrAnalysis::query()->firstOrFail()->id);
        $this->assertSame(1, EaDocument::count());
    }

    public function test_a_deviation_names_both_amounts_and_is_not_a_booking(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr('Gesamt 99,00 €');

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-ABWEICHUNG',
            'expected_amount_cents' => 48192,
        ])
            ->assertCreated()
            ->assertJsonPath('ocr.status', 'deviation')
            ->assertJsonPath('ocr.amount_cents', 9900)
            ->assertJsonPath('ocr.expected_amount_cents', 48192);

        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_without_an_expectation_the_result_is_unclear_but_stored(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr('Gesamt 10,00 €');

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-OHNE-ERWARTUNG',
        ])
            ->assertCreated()
            ->assertJsonPath('ocr.status', 'unclear')
            ->assertJsonPath('ocr.reason', 'Kein Entwurf zum Vergleich hinterlegt.')
            ->assertJsonPath('ocr.amount_cents', 1000);
    }

    public function test_german_and_us_amounts_become_whole_cents(): void
    {
        $token = $this->tokenFor();

        $cases = [
            'Gesamt 1.234,56 €' => 123456,
            'Gesamt 1234,56' => 123456,
            'Gesamt 1 234,56' => 123456,
            'Gesamt 1,234.56' => 123456,
            'Rabatt -12,34' => -1234,
            'Rabatt 12,34-' => -1234,
            'Rabatt (12,34)' => -1234,
        ];

        foreach ($cases as $text => $cents) {
            $analysis = (new EaReceiptOcrService)->analysis($text, null, null);
            $this->assertSame($cents, $analysis['candidates'][0]['cents'] ?? null, $text);
        }

        // Ein Kandidat mit deutschem Format kommt auch durch den echten Pfad.
        $this->fakeImageOcr('Gesamt 1.234,56 €');
        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-CENT',
            'expected_amount_cents' => 123456,
        ])->assertCreated()->assertJsonPath('ocr.amount_cents', 123456);
    }

    /**
     * Jeder Fall ist ein eigener Testlauf: Laravel hält die Controller-Instanz
     * je Route für die Lebensdauer der Anwendung, ein Rebinding mitten im Test
     * käme also zu spät.
     *
     * @param  'raster'|'too_large'|'environment'|'no_text'  $reason
     */
    #[DataProvider('unsupportedReasons')]
    public function test_every_unsupported_reason_is_typed_and_keeps_the_document(string $reason, EaReceiptOcrService $service): void
    {
        Storage::fake('local');
        $token = $this->tokenFor();
        $this->app->instance(EaReceiptOcrService::class, $service);

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->createWithContent('beleg.pdf', '%PDF-1.4 '.$reason),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-GRUND-'.$reason,
            'expected_amount_cents' => 1000,
        ]);

        $response->assertCreated()
            ->assertJsonPath('ocr.status', 'unsupported')
            ->assertJsonPath('ocr.reason_code', $reason);
        $this->assertNotNull($response->json('ocr.reason'));

        // Der Beleg bleibt gespeichert — ein OCR-Fehler ist kein Upload-Fehler.
        $id = (int) $response->json('document.id');
        $this->assertNotNull(EaDocument::forCurrentBrand()->find($id));
        $this->assertDatabaseCount('ea_documents', 1);
        $this->assertDatabaseCount('ea_entries', 0);
    }

    /**
     * @return array<string, array{0: string, 1: EaReceiptOcrService}>
     */
    public static function unsupportedReasons(): array
    {
        $rasteriser = static fn (string $bytes): array => ['png' => "\x89PNG raster", 'failure' => null];

        return [
            'raster' => ['raster', new EaReceiptOcrService(
                static fn (string $bytes): string => 'unreachable',
                static fn (string $bytes): array => ['png' => null, 'failure' => 'raster'],
            )],
            'too_large' => ['too_large', new EaReceiptOcrService(
                static fn (string $bytes): string => 'unreachable',
                static fn (string $bytes): array => ['png' => null, 'failure' => 'too_large'],
            )],
            'environment' => ['environment', new EaReceiptOcrService(
                static fn (string $bytes): string => throw new RuntimeException('tesseract not installed'),
                $rasteriser,
            )],
            'no_text' => ['no_text', new EaReceiptOcrService(
                static fn (string $bytes): ?string => null,
                $rasteriser,
            )],
        ];
    }

    public function test_an_unsupported_mime_type_is_typed_instead_of_crashing(): void
    {
        $token = $this->tokenFor();

        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-MIME',
            'original_name' => 'beleg.webp',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/beleg.webp',
            'mime_type' => 'image/webp',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'webp'),
            'status' => 'uploaded',
        ]);
        app(BoundFileEncryption::class)->store(
            $document->storage_path,
            'webp',
            BrandRegistry::currentId(),
            (string) $document->id,
        );

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/documents/{$document->id}/ocr")
            ->assertOk()
            ->assertJsonPath('ocr.status', 'unsupported')
            ->assertJsonPath('ocr.reason_code', 'mime');
    }

    public function test_analyses_are_brand_scoped(): void
    {
        $token = $this->tokenFor();

        $foreign = EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'R-FREMD',
            'original_name' => 'fremd.pdf',
            'storage_path' => 'ea/'.self::OTHER_BRAND.'/fremd.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'fremd'),
            'status' => 'uploaded',
        ]);
        EaDocumentOcrAnalysis::create([
            'brand' => self::OTHER_BRAND,
            'ea_document_id' => $foreign->id,
            'status' => 'ok',
            'checked_at' => now(),
        ]);

        // Fremde Analyse erscheint nicht in der eigenen Liste.
        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')
            ->assertOk()
            ->assertJsonCount(0, 'documents');

        // Fremde Beleg-ID ist 404, auch für die erneute Prüfung.
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/documents/{$foreign->id}/ocr")
            ->assertNotFound();
    }

    public function test_the_upload_validation_is_the_same_as_store(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr('Gesamt 10,00 €');

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
        ])
            ->assertUnprocessable()
            ->assertJsonPath('missing', ['month', 'receipt_no']);

        $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => '   ',
        ])
            ->assertUnprocessable()
            ->assertJsonPath('missing', ['receipt_no']);

        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('ea_document_ocr_analyses', 0);
    }

    public function test_the_document_list_omits_the_recognised_text(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr("Musterfirma\nGesamt 42,50 €");

        $created = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 6,
            'receipt_no' => 'R-TEXT',
            'expected_amount_cents' => 4250,
        ])->assertCreated();

        // Die Upload-Antwort trägt den Text — er ist die Grundlage der
        // SV-Anzeige im Dialog.
        $created->assertJsonPath('ocr.text', "Musterfirma\nGesamt 42,50 €");
        $created->assertJsonPath('document.ocr.text', "Musterfirma\nGesamt 42,50 €");

        $id = (int) $created->json('document.id');

        // Die Liste rendert nur Badge und Kennzahlen und liefert keinen Text.
        $response = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/documents?year=2026');
        $response->assertOk();

        $document = collect($response->json('documents'))->firstWhere('id', $id);
        $this->assertNotNull($document);
        $this->assertArrayNotHasKey('text', $document['ocr']);
        $this->assertSame('ok', $document['ocr']['status']);
        $this->assertSame(4250, $document['ocr']['amount_cents']);
        $this->assertSame(4250, $document['ocr']['expected_amount_cents']);

        // Die Detail-/Wiederholungsantwort liefert den Text weiterhin.
        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/documents/{$id}/ocr")
            ->assertOk()
            ->assertJsonPath('ocr.text', "Musterfirma\nGesamt 42,50 €")
            ->assertJsonPath('document.ocr.text', "Musterfirma\nGesamt 42,50 €");
    }

    /**
     * Owner-Entscheidung 2026-12-10: Auch der gebündelte OCR-Upload darf
     * asset-gebunden ohne `receipt_no` laufen — der Beleg wird nummerlos
     * gespeichert, an das Gut gebunden und trotzdem geprüft.
     */
    public function test_an_asset_bound_ocr_upload_without_a_receipt_no_is_numberless_and_linked(): void
    {
        $token = $this->tokenFor();
        $this->fakeImageOcr("Musterfirma\nGesamt 42,50 €");
        $asset = EaAsset::create([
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

        $response = $this->withHeaders($this->uploadHeaders($token))->post('/api/management/ea/documents/ocr', [
            'file' => UploadedFile::fake()->image('beleg.png', 20, 20),
            'year' => 2026,
            'month' => 5,
            'asset_id' => $asset->id,
            'expected_amount_cents' => 4250,
        ]);

        $response->assertCreated()
            ->assertJsonPath('document.receipt_no', null)
            ->assertJsonPath('document.month', 5)
            ->assertJsonPath('document.year', 2026)
            ->assertJsonPath('ocr.status', 'ok')
            ->assertJsonPath('attached', true)
            ->assertJsonPath('already_linked', false);

        $this->assertDatabaseHas('ea_documents', [
            'id' => (int) $response->json('document.id'),
            'receipt_no' => null,
        ]);
        $this->assertDatabaseHas('ea_asset_documents', [
            'brand' => BrandRegistry::currentId(),
            'ea_asset_id' => $asset->id,
            'ea_document_id' => (int) $response->json('document.id'),
        ]);
    }

    private function fakeImageOcr(string $text): void
    {
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => $text,
        ));
    }
}
