<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Services\Ea\EaReceiptOcrService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use GdImage;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use RuntimeException;
use Symfony\Component\Process\Process;
use Tests\TestCase;
use Throwable;

/**
 * Issue #344: public token-scoped upload, local OCR and the hard signing gate.
 *
 * Most tests inject OCR as a fixed-text runner and stay deterministic without
 * a Tesseract binary; the opt-in real-OCR integration tests exercise the
 * original, the upscaled small-raster and the non-MRZ specimen fixtures.
 * Rejected uploads must leave neither a file nor a database row behind.
 */
final class ContractIdentityDocumentUploadTest extends TestCase
{
    use RefreshDatabase;

    private const TOKEN = 'identity-upload-token';

    private const NAME = 'Anna Müller';

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
        Storage::fake(BoundFileEncryption::DISK);
        config(['file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32))]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    public function test_sign_without_flag_and_without_document_is_unchanged(): void
    {
        [$contract] = $this->contractWithFlag(false);

        $response = $this->signRequest();

        $response->assertOk();
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
        $this->assertDatabaseCount('contract_identity_documents', 0);
        Mail::assertNothingSent();
    }

    public function test_upload_is_rejected_without_the_flag_and_signing_stays_open(): void
    {
        [$contract] = $this->contractWithFlag(false);
        $this->fakeOcr($this->validText());

        $upload = $this->uploadRequest($this->validPng());
        $upload->assertStatus(422);
        $upload->assertHeader('Cache-Control', 'private, no-store');
        $upload->assertJsonPath('reason', 'not_required');
        $this->assertDatabaseCount('contract_identity_documents', 0);

        $this->signRequest()->assertOk();
        Mail::assertNothingSent();
    }

    public function test_flag_on_sign_without_document_returns_422_and_keeps_the_signer_joined(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $auditsBefore = ContractAuditLog::query()->count();

        $response = $this->signRequest();

        $response->assertStatus(422);
        $response->assertJsonPath('error', 'Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.');
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'joined']);
        $this->assertSame($auditsBefore, ContractAuditLog::query()->count());
        Mail::assertNothingSent();
    }

    public function test_upload_with_a_name_mismatch_leaves_no_row_and_no_file(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr("Bernd Schmidt\nGeburtsdatum: 15.05.1990");

        $response = $this->uploadRequest($this->validPng());

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'name_mismatch');
        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    public function test_upload_under_18_is_rejected_without_storage(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr($this->textWithBirthdate(date('d.m.Y', strtotime('-17 years'))));

        $response = $this->uploadRequest($this->validPng());

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'underage');
        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    public function test_upload_without_a_recognizable_birthdate_is_rejected(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr(self::NAME."\nAusweis ohne Datum");

        $response = $this->uploadRequest($this->validPng());

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'birthdate_invalid');
        $this->assertDatabaseCount('contract_identity_documents', 0);
    }

    public function test_valid_upload_is_encrypted_and_unlocks_signing(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());
        $plain = $this->validPng();

        $upload = $this->uploadRequest($plain);

        $upload->assertCreated()->assertHeader('Cache-Control', 'private, no-store');
        $this->assertSame(
            ['id', 'status', 'checked_at', 'name_matches', 'birthdate_valid', 'age_ok'],
            array_keys($upload->json('document')),
        );
        $upload->assertJsonPath('document.status', 'verified');
        $upload->assertJsonPath('document.name_matches', true);
        $upload->assertJsonPath('document.birthdate_valid', true);
        $upload->assertJsonPath('document.age_ok', true);
        $this->assertStringNotContainsString('storage_path', $upload->getContent());

        $document = ContractIdentityDocument::query()->sole();
        $this->assertSame('verified', $document->status);
        $this->assertSame(hash('sha256', $plain->getContent()), $document->sha256);
        $binding = app(BoundFileEncryption::class);
        $this->assertTrue($binding->isBound($document->storage_path));
        $this->assertSame(
            $plain->getContent(),
            $binding->read($document->storage_path, $contract->brand->value, (string) $document->getKey()),
        );

        $this->signRequest()->assertOk();
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
        Mail::assertNothingSent();
    }

    /**
     * Opt-in real-OCR integration test: uses the synthetic specimen fixture and
     * the real Tesseract `deu` model (no fake OCR binding). Skipped when the
     * language data is absent; CI's portal-base and local runs with
     * TESSDATA_PREFIX set to the pinned best model provide it.
     */
    public function test_real_ocr_on_specimen_fixture_verifies_and_unlocks_signing(): void
    {
        $this->requireRealOcr();

        [, $signer] = $this->contractWithFlag(true, 'Max Mustermann');
        app()->forgetInstance(EaReceiptOcrService::class);

        $path = __DIR__.'/../../Fixtures/identity/max-mustermann.jpg';
        self::assertFileExists($path);
        $upload = $this->uploadRequest(new UploadedFile($path, 'max-mustermann.jpg', 'image/jpeg', null, true));

        $upload->assertCreated();
        $upload->assertJsonPath('document.status', 'verified');
        $upload->assertJsonPath('document.name_matches', true);
        $upload->assertJsonPath('document.birthdate_valid', true);
        $upload->assertJsonPath('document.age_ok', true);
        $this->assertSame(1, ContractIdentityDocument::query()->count());

        $this->signRequest()->assertOk();
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
    }

    /**
     * Opt-in real-OCR integration test for the bounded GD upscale path: the
     * synthetic specimen fixture is downscaled below 2000 px long edge, so
     * Tesseract receives a grayscaled 2× upscaled raster before scoring.
     */
    public function test_real_ocr_on_downscaled_specimen_fixture_uses_the_upscale_path_and_unlocks_signing(): void
    {
        $this->requireRealOcr();
        if (! function_exists('imagecreatefromjpeg') || ! function_exists('imagecopyresampled')
            || ! function_exists('imagejpeg') || ! function_exists('imagecreatetruecolor')) {
            self::markTestSkipped('GD with JPEG support not available');
        }

        [, $signer] = $this->contractWithFlag(true, 'Max Mustermann');
        app()->forgetInstance(EaReceiptOcrService::class);

        $fixture = __DIR__.'/../../Fixtures/identity/max-mustermann.jpg';
        self::assertFileExists($fixture);
        $source = imagecreatefromjpeg($fixture);
        self::assertInstanceOf(GdImage::class, $source);
        $scaled = imagecreatetruecolor(1000, 630);
        self::assertInstanceOf(GdImage::class, $scaled);
        imagecopyresampled($scaled, $source, 0, 0, 0, 0, 1000, 630, imagesx($source), imagesy($source));

        $path = tempnam(sys_get_temp_dir(), 'identity-upscale-');
        self::assertIsString($path);
        try {
            self::assertTrue(imagejpeg($scaled, $path, 90));
            $upload = $this->uploadRequest(new UploadedFile($path, 'max-mustermann-small.jpg', 'image/jpeg', null, true));

            $upload->assertCreated();
            $upload->assertJsonPath('document.status', 'verified');
            $upload->assertJsonPath('document.name_matches', true);
            $upload->assertJsonPath('document.birthdate_valid', true);
            $upload->assertJsonPath('document.age_ok', true);
            $this->assertSame(1, ContractIdentityDocument::query()->count());

            $this->signRequest()->assertOk();
            $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
        } finally {
            @unlink($path);
        }
    }

    /**
     * Opt-in real-OCR integration test without any MRZ: the synthetic specimen
     * fixture is cropped above the MRZ box, so Tesseract must recognize the
     * visible name and birthdate alone (no fake OCR binding).
     */
    public function test_real_ocr_on_non_mrz_specimen_fixture_verifies_and_unlocks_signing(): void
    {
        $this->requireRealOcr();

        [, $signer] = $this->contractWithFlag(true, 'Max Mustermann');
        app()->forgetInstance(EaReceiptOcrService::class);

        $path = __DIR__.'/../../Fixtures/identity/max-mustermann-ohne-mrz.jpg';
        self::assertFileExists($path);
        $upload = $this->uploadRequest(new UploadedFile($path, 'max-mustermann-ohne-mrz.jpg', 'image/jpeg', null, true));

        $upload->assertCreated();
        $upload->assertJsonPath('document.status', 'verified');
        $upload->assertJsonPath('document.name_matches', true);
        $upload->assertJsonPath('document.birthdate_valid', true);
        $upload->assertJsonPath('document.age_ok', true);
        $this->assertSame(1, ContractIdentityDocument::query()->count());

        $this->signRequest()->assertOk();
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'signed']);
    }

    public function test_a_store_failure_after_writing_removes_the_file_and_leaves_no_row(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());

        // The encryption service writes the file and then fails, which is the
        // observable shape of a rolled-back transaction attempt: the bytes exist
        // but no row ever commits.
        $this->app->instance(BoundFileEncryption::class, new class
        {
            public function store(string $path, string $contents, string $tenantId, string $documentId): void
            {
                Storage::disk(BoundFileEncryption::DISK)->put($path, $contents);

                throw new RuntimeException('store failed after write');
            }
        });

        $response = $this->uploadRequest($this->validPng());

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'environment');
        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertCount(0, Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
        $this->signRequest()->assertStatus(422);
    }

    public function test_a_second_upload_creates_its_own_document_and_keeps_the_gate(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());

        $this->uploadRequest($this->validPng())->assertCreated();
        $this->uploadRequest($this->validPng())->assertCreated();

        // Re-upload keeps history instead of replacing: both documents are
        // bound to the signer, both files stay encrypted under their own id.
        $this->assertSame(2, ContractIdentityDocument::query()->count());
        $this->assertCount(2, Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
        $binding = app(BoundFileEncryption::class);
        foreach (ContractIdentityDocument::query()->get() as $document) {
            $this->assertTrue($binding->isBound($document->storage_path));
        }

        $this->signRequest()->assertOk();
    }

    public function test_a_document_older_than_24_hours_does_not_unlock_signing(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $signer = ContractSigner::query()->where('personal_token', self::TOKEN)->sole();
        ContractIdentityDocument::query()->create([
            'brand' => $contract->brand->value,
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => 'unused',
            'mime_type' => 'image/png',
            'size_bytes' => 1,
            'sha256' => str_repeat('0', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now()->subHours(25),
        ]);

        $response = $this->signRequest();

        $response->assertStatus(422);
        $response->assertJsonPath('error', 'Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.');
        $this->assertDatabaseHas('contract_signers', ['personal_token' => self::TOKEN, 'status' => 'joined']);
    }

    public function test_wrong_mime_and_oversized_uploads_are_rejected_before_ocr(): void
    {
        [$contract] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());

        $wrongMime = $this->uploadRequest(UploadedFile::fake()->createWithContent('ausweis.pdf', 'Das ist kein PDF'));
        $wrongMime->assertStatus(422);
        $wrongMime->assertJsonPath('reason', 'mime');

        $tooLarge = $this->uploadRequest(UploadedFile::fake()->create('ausweis.png', 11000, 'image/png'));
        $tooLarge->assertStatus(422);
        $tooLarge->assertJsonPath('reason', 'too_large');

        $this->assertDatabaseCount('contract_identity_documents', 0);
        $this->assertSame([], Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    public function test_unknown_token_is_404_and_sign_payload_never_exposes_a_storage_path(): void
    {
        [, $signer] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());
        ContractIdentityDocument::query()->create([
            'brand' => $signer->contract->brand->value,
            'contract_id' => $signer->contract_id,
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => 'contracts/secret/path.png',
            'mime_type' => 'image/png',
            'size_bytes' => 1,
            'sha256' => str_repeat('0', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ]);

        $this->withHeaders($this->uploadHeaders())
            ->post('/api/contracts/sign/unknown-token/identity-document', [
                'document' => $this->validPng(),
            ])->assertStatus(404);

        $content = $this->getJson('/api/contracts/sign/'.self::TOKEN);
        $content->assertOk();
        $this->assertStringNotContainsString('storage_path', $content->getContent());
        $this->assertStringNotContainsString('contracts/secret/path.png', $content->getContent());
    }

    public function test_upload_is_scoped_to_the_token_owner(): void
    {
        [, $signer] = $this->contractWithFlag(true);
        $this->fakeOcr($this->validText());
        $this->uploadRequest($this->validPng())->assertCreated();

        ContractSigner::factory()->create([
            'contract_id' => $signer->contract_id,
            'name' => 'Andere Person',
            'personal_token' => 'other-token',
            'status' => 'joined',
        ]);

        $response = $this->withHeaders($this->uploadHeaders())->post('/api/contracts/sign/other-token/identity-document', [
            'document' => $this->validPng(),
        ]);

        $response->assertStatus(422);
        $response->assertJsonPath('reason', 'name_mismatch');
        $this->assertSame(1, ContractIdentityDocument::query()->count());
        $uploaded = ContractIdentityDocument::query()->sole();
        $this->assertSame(self::TOKEN, $uploaded->signer->personal_token);
        $this->assertCount(1, Storage::disk(BoundFileEncryption::DISK)->allFiles('contracts'));
    }

    private function requireRealOcr(): void
    {
        try {
            $process = (new Process(['tesseract', '--list-langs']))->mustRun();
        } catch (Throwable) {
            self::markTestSkipped('Tesseract deu not installed');
        }

        $langs = array_map('trim', preg_split('/\R/u', trim($process->getOutput())) ?: []);
        if (! in_array('deu', $langs, true)) {
            self::markTestSkipped('Tesseract deu not installed');
        }
    }

    /**
     * @return array{0: Contract, 1: ContractSigner}
     */
    private function contractWithFlag(bool $required, string $name = self::NAME, string $token = self::TOKEN): array
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'closes_at' => null,
            'identity_document_required' => $required,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => $name,
            'personal_token' => $token,
            'status' => 'joined',
        ]);

        return [$contract, $signer];
    }

    private function fakeOcr(string $text): void
    {
        $this->app->instance(EaReceiptOcrService::class, new EaReceiptOcrService(
            static fn (string $bytes): string => $text,
        ));
    }

    private function validText(): string
    {
        return $this->textWithBirthdate('15.05.1990');
    }

    private function textWithBirthdate(string $date): string
    {
        return self::NAME."\nGeburtsdatum: ".$date."\n";
    }

    private function validPng(): UploadedFile
    {
        return UploadedFile::fake()->image('ausweis.png', 20, 20);
    }

    /** @return array<string, string> */
    private function uploadHeaders(): array
    {
        // Symfony 8 does not set a multipart content type for test uploads.
        return ['Content-Type' => 'multipart/form-data; boundary=identityboundary'];
    }

    private function uploadRequest(UploadedFile $file, string $token = self::TOKEN)
    {
        return $this->withHeaders($this->uploadHeaders())
            ->post('/api/contracts/sign/'.$token.'/identity-document', ['document' => $file]);
    }

    private function signRequest(string $token = self::TOKEN)
    {
        $contract = Contract::query()->where('brand', Brand::B2B)->sole();

        return $this->postJson('/api/contracts/sign/'.$token, [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);
    }
}
