<?php

declare(strict_types=1);

namespace Tests\Unit\Services;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Services\Contract\ContractIdentityImageService;
use App\Services\ContractPdfService;
use App\Services\ManualInvoiceService;
use App\Services\OfferTokenService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use App\Support\PdfRenderer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Facades\View;
use Tests\TestCase;

/**
 * Issue #355: the final contract PDF carries its own "Ausweisdokument" page
 * with a compressed raster of the encrypted identity document.
 */
final class ContractIdentityPdfTest extends TestCase
{
    use RefreshDatabase;

    /** @var array<string, mixed>|null */
    private ?array $capturedPdfViewData = null;

    private bool $pdfViewFactoryMocked = false;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_the_identity_image_page_appears_only_when_required_and_a_document_exists(): void
    {
        [$contract] = $this->contractWithSigner(false, false);
        $this->assertSame([], $this->pdfViewData($contract)['identityImages']);

        [$contract] = $this->contractWithSigner(true, false);
        $this->assertSame([], $this->pdfViewData($contract)['identityImages']);

        [$contract, $signer] = $this->contractWithSigner(true, true);
        $data = $this->pdfViewData($contract);
        $this->assertCount(1, $data['identityImages']);
        $this->assertSame('Anna Model', $data['identityImages'][0]['name']);
        $this->assertTrue($data['identityImages'][0]['failed'], 'the fixture has no encrypted file');

        $html = $this->renderedContract($contract, $data);
        $this->assertStringContainsString('Ausweisdokument', $html);
        $this->assertStringContainsString('Das Ausweisbild konnte nicht in das PDF eingebettet werden', $html);
    }

    public function test_the_management_pdf_is_complete_and_stable_without_a_recipient(): void
    {
        [$contract, $signer] = $this->contractWithSigner(true, true);
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);

        $admin = $this->pdfViewData($contract);
        $again = $this->pdfViewData($contract);

        // Without a recipient argument generate() stays the complete archive:
        // every management render carries every signer's identity pages.
        foreach (['identityAudits', 'identityImages'] as $key) {
            $this->assertSame(
                json_encode($admin[$key], JSON_THROW_ON_ERROR),
                json_encode($again[$key], JSON_THROW_ON_ERROR),
            );
        }
        $this->assertSame(
            ['Anna Model', 'Ben Model'],
            array_column($admin['identityAudits'], 'name'),
        );
        $this->assertSame(
            ['Anna Model', 'Ben Model'],
            array_column($admin['identityImages'], 'name'),
        );
        $this->assertSame($this->renderedContract($contract, $admin), $this->renderedContract($contract, $again));
    }

    public function test_a_recipient_pdf_contains_only_the_recipients_identity_page(): void
    {
        [$contract, $signer] = $this->contractWithSigner(true, true);
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);

        // Signer A's mail PDF carries A's audit and image marker, not B's.
        $anna = $this->pdfViewData($contract, 'anna@example.com');
        $this->assertSame(['Anna Model'], array_column($anna['identityAudits'], 'name'));
        $this->assertSame(['Anna Model'], array_column($anna['identityImages'], 'name'));

        $ben = $this->pdfViewData($contract, 'ben@example.com');
        $this->assertSame(['Ben Model'], array_column($ben['identityAudits'], 'name'));
        $this->assertSame(['Ben Model'], array_column($ben['identityImages'], 'name'));

        // The billing address is not a signer: no identity page at all.
        $billing = $this->pdfViewData($contract, 'billing@example.com');
        $this->assertSame([], $billing['identityAudits']);
        $this->assertSame([], $billing['identityImages']);
        $this->assertSame([], $billing['identityPages']);
    }

    public function test_a_signer_without_email_is_scoped_by_signer_id(): void
    {
        [$contract] = $this->contractWithSigner(true, true);
        $linkOnly = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Link Only',
            'email' => null,
        ]);
        $this->identityDocument($contract, $linkOnly);

        // A signer model is matched by id: the empty e-mail string must not
        // hide the party's own identity page (#509).
        $data = $this->pdfViewData($contract, $linkOnly);
        $this->assertEqualsCanonicalizing(['Anna Model', 'Link Only'], array_column($data['signers']->toArray(), 'name'));
        $this->assertSame(['Link Only'], array_column($data['identityAudits'], 'name'));
        $this->assertSame(['Link Only'], array_column($data['identityImages'], 'name'));

        // Scoped download: exactly the recipient's signer row, parties block
        // and identity audit stay - no co-signer row leaks by name or e-mail.
        $scoped = $this->pdfViewData($contract, $linkOnly, true);
        $this->assertSame(['Link Only'], array_column($scoped['signers']->toArray(), 'name'));
        $this->assertSame(['Link Only'], array_column($scoped['partySigners']->toArray(), 'name'));
        $this->assertSame(['Link Only'], array_column($scoped['identityAudits'], 'name'));
        $this->assertSame(['Link Only'], array_column($scoped['identityImages'], 'name'));

        // String callers keep the documented e-mail behaviour.
        $byEmail = $this->pdfViewData($contract, 'anna@example.com');
        $this->assertSame(['Anna Model'], array_column($byEmail['identityAudits'], 'name'));
    }

    public function test_a_recipient_scoped_confirmation_pdf_carries_no_co_signer_signature_audit_or_identity_page(): void
    {
        [$contract, $anna] = $this->contractWithSigner(true, true);
        $ben = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $ben);

        $scoped = $this->pdfViewData($contract, 'anna@example.com', true);

        $this->assertSame(['Anna Model'], array_column($scoped['signers']->toArray(), 'name'));
        $this->assertSame(['Anna Model'], array_column($scoped['identityAudits'], 'name'));
        $this->assertSame(['Anna Model'], array_column($scoped['identityImages'], 'name'));
        $html = $this->renderedContract($contract, $scoped);
        $this->assertStringContainsString('Anna Model', $html);
        $this->assertStringNotContainsString('Ben Model', $html);
        $this->assertStringNotContainsString('ben@example.com', $html);
    }

    public function test_a_raster_document_is_downscaled_and_encoded_as_jpeg_without_metadata(): void
    {
        $source = imagecreatetruecolor(2400, 1200);
        imagefill($source, 0, 0, imagecolorallocate($source, 40, 90, 50));
        ob_start();
        imagejpeg($source, null, 95);
        $original = (string) ob_get_clean();
        imagedestroy($source);

        [$contract, $signer] = $this->contractWithSigner(true, true);
        $document = $this->identityDocument($contract, $signer, $original, 'image/jpeg');

        $result = $this->imageService()->embed($document);

        $this->assertNotNull($result);
        $jpeg = base64_decode(substr($result['data_uri'], strlen('data:image/jpeg;base64,')), true);
        $this->assertIsString($jpeg);
        $size = getimagesizefromstring($jpeg);
        $this->assertNotFalse($size);
        $this->assertSame(IMAGETYPE_JPEG, $size[2]);
        $this->assertSame(1600, $size[0]);
        $this->assertSame(800, $size[1]);
        $this->assertSame(1600, $result['width']);
        $this->assertSame(800, $result['height']);
        $this->assertStringNotContainsString('Exif', $jpeg);
        $this->assertStringNotContainsString($document->storage_path, $jpeg);
        $this->assertStringNotContainsString('Anna Model', $jpeg);

        // The stored original stays byte-identical and encrypted; no plaintext
        // archive was created next to it.
        $this->assertSame($original, app(BoundFileEncryption::class)->read(
            (string) $document->storage_path,
            'rp',
            (string) $document->getKey(),
        ));
        $this->assertSame(
            [$document->storage_path],
            Storage::disk('local')->allFiles(dirname((string) $document->storage_path)),
        );
    }

    public function test_a_pdf_identity_document_is_rasterised_from_its_first_page(): void
    {
        $pdf = PdfRenderer::renderHtml('<h1>Ausweis Anna</h1>');
        $this->assertStringStartsWith('%PDF-', $pdf);

        [$contract, $signer] = $this->contractWithSigner(true, true);
        $document = $this->identityDocument($contract, $signer, $pdf, 'application/pdf', 'pdf');

        $result = $this->imageService()->embed($document);

        $this->assertNotNull($result);
        $jpeg = base64_decode(substr($result['data_uri'], strlen('data:image/jpeg;base64,')), true);
        $this->assertIsString($jpeg);
        $size = getimagesizefromstring($jpeg);
        $this->assertNotFalse($size);
        $this->assertSame(IMAGETYPE_JPEG, $size[2]);
        $this->assertLessThanOrEqual(1600, max($size[0], $size[1]));
        $this->assertGreaterThan(0, max($size[0], $size[1]));
    }

    public function test_a_real_pdf_embeds_the_identity_jpeg_without_the_storage_path(): void
    {
        $source = imagecreatetruecolor(320, 180);
        imagefill($source, 0, 0, imagecolorallocate($source, 30, 80, 60));
        ob_start();
        imagejpeg($source, null, 90);
        $original = (string) ob_get_clean();
        imagedestroy($source);

        [$contract, $signer] = $this->contractWithSigner(true, true);
        $document = $signer->identityDocuments()->sole();
        app(BoundFileEncryption::class)->store(
            (string) $document->storage_path,
            $original,
            'rp',
            (string) $document->getKey(),
        );

        $this->mock(ManualInvoiceService::class)
            ->shouldReceive('getBankDetails')
            ->andReturn(['holder' => 'Bank', 'iban' => 'AT00', 'bic' => 'BIC']);
        $this->mock(OfferTokenService::class)
            ->shouldReceive('issue')
            ->andReturn('test.jwt.payload');

        $pdf = app(ContractPdfService::class)->generate($contract);

        $this->assertStringStartsWith('%PDF-', $pdf);
        $this->assertStringContainsString('/DCTDecode', $pdf, 'the PDF must carry a JPEG image XObject');
        $this->assertStringNotContainsString($document->storage_path, $pdf);
        $this->assertStringNotContainsString('app/storage', $pdf);
    }

    public function test_pdf_rasterisation_uses_a_private_directory_and_leaves_no_raster_behind(): void
    {
        $root = sys_get_temp_dir().DIRECTORY_SEPARATOR.'contract-identity-raster-'.bin2hex(random_bytes(8));
        $this->assertTrue(@mkdir($root, 0700));
        config()->set('filesystems.temp_dir', $root);

        try {
            $service = $this->imageService();
            $create = new \ReflectionMethod($service, 'createRasterDirectory');
            $remove = new \ReflectionMethod($service, 'removeRasterDirectory');

            /** @var string $directory */
            $directory = $create->invoke($service);
            try {
                $this->assertSame(0700, fileperms($directory) & 0777);
                $this->assertStringStartsWith($root.DIRECTORY_SEPARATOR, $directory);

                $prefix = $directory.DIRECTORY_SEPARATOR.'page';
                file_put_contents($prefix.'.png', 'plaintext identity raster');

                $remove->invoke($service, $directory, $prefix);
                $this->assertDirectoryDoesNotExist($directory);
            } finally {
                $remove->invoke($service, $directory, $directory.DIRECTORY_SEPARATOR.'page');
            }

            // The real PDF path must leave no raster or operation directory.
            $pdf = PdfRenderer::renderHtml('<h1>Ausweis Anna</h1>');
            [$contract, $signer] = $this->contractWithSigner(true, true);
            $document = $signer->identityDocuments()->sole();
            app(BoundFileEncryption::class)->store(
                (string) $document->storage_path,
                $pdf,
                'rp',
                (string) $document->getKey(),
            );

            $this->assertNotNull($this->imageService()->embed($document));

            $remainingFiles = [];
            foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($root, \FilesystemIterator::SKIP_DOTS)) as $file) {
                if ($file->isFile()) {
                    $remainingFiles[] = $file->getFilename();
                }
            }
            $this->assertSame([], $remainingFiles, 'no plaintext raster may survive rasterisation');
        } finally {
            $this->cleanupTemporaryStorageRoot($root);
        }
    }

    public function test_a_missing_document_fails_closed_without_breaking_pdf_generation(): void
    {
        [$contract, $signer] = $this->contractWithSigner(true, true);

        $result = $this->imageService()->embed($signer->identityDocuments()->sole());
        $this->assertNull($result);

        $data = $this->pdfViewData($contract);
        $this->assertCount(1, $data['identityImages']);
        $this->assertTrue($data['identityImages'][0]['failed']);
        $this->assertNull($data['identityImages'][0]['data_uri']);
        $this->assertStringContainsString('Ausweisdokument', $this->renderedContract($contract, $data));
    }

    public function test_a_corrupt_document_fails_closed_without_embedding_plaintext(): void
    {
        [$contract, $signer] = $this->contractWithSigner(true, true);
        $document = $this->identityDocument($contract, $signer, 'not an image at all', 'image/jpeg');

        $this->assertNull($this->imageService()->embed($document));
        $this->assertStringNotContainsString('not an image', json_encode(
            $this->pdfViewData($contract)['identityImages'],
            JSON_THROW_ON_ERROR,
        ));
    }

    public function test_a_document_from_another_brand_is_never_embedded(): void
    {
        [$contract, $signer] = $this->contractWithSigner(true, true);
        $document = $signer->identityDocuments()->sole();
        $document->update(['brand' => 'foreign']);
        $signer->unsetRelation('identityDocuments');

        // The image service also refuses a bound file with a mismatched brand.
        $this->assertNull($this->imageService()->embed($document));
        $this->assertSame([], $this->pdfViewData($contract)['identityImages']);
    }

    private function imageService(): ContractIdentityImageService
    {
        return app(ContractIdentityImageService::class);
    }

    /** @return array{0: Contract, 1: ContractSigner} */
    private function contractWithSigner(bool $required, bool $withDocument): array
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'identity_document_required' => $required,
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
            'items' => [],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);
        $signer = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Model',
            'email' => 'anna@example.com',
            'roles' => ['Model'],
        ]);

        if ($withDocument) {
            $this->identityDocument($contract, $signer);
        }

        return [$contract, $signer];
    }

    private function identityDocument(
        Contract $contract,
        ContractSigner $signer,
        ?string $bytes = null,
        string $mime = 'image/png',
        string $extension = 'png',
    ): ContractIdentityDocument {
        $document = ContractIdentityDocument::query()->create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => '',
            'mime_type' => $mime,
            'size_bytes' => 0,
            'sha256' => str_repeat('a', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ]);

        $path = sprintf('contracts/rp/%s/identity/%s.%s', $contract->getKey(), $document->getKey(), $extension);
        $document->forceFill(['storage_path' => $path])->save();

        if ($bytes !== null) {
            app(BoundFileEncryption::class)->store($path, $bytes, 'rp', (string) $document->getKey());
        }

        $signer->unsetRelation('identityDocuments');

        return $document;
    }

    /** @return array<string, mixed> */
    private function pdfViewData(Contract $contract, string|ContractSigner|null $recipient = null, bool $scopeSignersToRecipient = false): array
    {
        $this->mock(ManualInvoiceService::class)
            ->shouldReceive('getBankDetails')
            ->andReturn(['holder' => 'Bank', 'iban' => 'AT00', 'bic' => 'BIC']);
        $this->mock(OfferTokenService::class)
            ->shouldReceive('issue')
            ->andReturn('test.jwt.payload');

        // renderedContract() renders the same view with the real factory, so
        // the facade mock delegates to it instead of swallowing the render.
        if (! $this->pdfViewFactoryMocked) {
            $viewFactory = app('view');
            View::shouldReceive('make')
                ->andReturnUsing(function (string $view, array $data = [], array $mergeData = []) use ($viewFactory) {
                    if ($view === 'pdf.contract_signatures') {
                        $this->capturedPdfViewData = $data;
                    }

                    return $viewFactory->make($view, $data, $mergeData);
                });
            $this->pdfViewFactoryMocked = true;
        }
        $this->fakePdfRenderer(output: '%PDF-1.4 identity');
        $this->capturedPdfViewData = null;

        app(ContractPdfService::class)->generate($contract, $recipient, scopeSignersToRecipient: $scopeSignersToRecipient);

        $this->assertIsArray($this->capturedPdfViewData);

        return $this->capturedPdfViewData;
    }

    /** @param array<string, mixed> $data */
    private function renderedContract(Contract $contract, array $data): string
    {
        return view('pdf.contract_signatures', array_merge($data, [
            'contract' => $contract,
        ]))->render();
    }
}
