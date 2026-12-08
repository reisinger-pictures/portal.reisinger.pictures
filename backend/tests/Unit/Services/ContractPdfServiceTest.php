<?php

namespace Tests\Unit\Services;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\ContractPdfService;
use App\Services\ManualInvoiceService;
use App\Services\OfferTokenService;
use App\Support\BrandRegistry;
use Barryvdh\DomPDF\Facade\Pdf;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

class ContractPdfServiceTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_pdf_view_data_carries_the_identity_audit_of_signed_signers(): void
    {
        [$contract] = $this->contractWithIdentityDocument();
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);
        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 identity');

        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertCount(2, $data['identityAudits']);
                $this->assertSame(['Anna Model', 'Ben Model'], array_column($data['identityAudits'], 'name'));
                $this->assertSame('Gültig', $data['identityAudits'][0]['result_label']);
                $this->assertSame('Ja', $data['identityAudits'][0]['name_label']);
                $this->assertStringContainsString('keine rechtsverbindliche Altersprüfung', $data['identityWarning']);
                $this->assertStringNotContainsString('storage_path', json_encode($data['identityAudits'], JSON_THROW_ON_ERROR));

                return true;
            }))
            ->andReturn($domPdfMock);

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_recipient_bound_pdf_only_carries_the_matching_signers_identity_page(): void
    {
        [$contract] = $this->contractWithIdentityDocument('anna@example.com');
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);

        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 scoped');

        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertCount(1, $data['identityAudits']);
                $this->assertSame('Ben Model', $data['identityAudits'][0]['name']);

                return true;
            }))
            ->andReturn($domPdfMock);

        app(ContractPdfService::class)->generate($contract, 'ben@example.com');
    }

    public function test_recipient_matching_folds_case_and_surrounding_whitespace(): void
    {
        [$contract] = $this->contractWithIdentityDocument('anna@example.com');
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);

        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 folded');

        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertCount(1, $data['identityAudits']);
                $this->assertSame('Ben Model', $data['identityAudits'][0]['name']);

                return true;
            }))
            ->andReturn($domPdfMock);

        app(ContractPdfService::class)->generate($contract, '  BEN@Example.COM ');
    }

    public function test_billing_recipient_without_a_signer_match_gets_the_base_pdf(): void
    {
        [$contract] = $this->contractWithIdentityDocument();
        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 base');

        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertSame([], $data['identityAudits']);

                return true;
            }))
            ->andReturn($domPdfMock);

        app(ContractPdfService::class)->generate($contract, 'billing@example.com');
    }

    public function test_foreign_brand_identity_document_is_not_rendered(): void
    {
        [$contract, $signer] = $this->contractWithIdentityDocument();
        $signer->identityDocuments()->update(['brand' => 'srp']);
        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 brand');

        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertSame([], $data['identityAudits']);

                return true;
            }))
            ->andReturn($domPdfMock);

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_identity_page_renders_audit_block_warning_and_no_storage_path(): void
    {
        [$contract, $signer] = $this->contractWithIdentityDocument();
        $document = $signer->identityDocuments()->sole();
        $document->update([
            'invalidated_at' => now(),
            'invalidated_reason' => 'document_incorrect',
        ]);
        $signer->unsetRelation('identityDocuments');

        $audit = app(ContractIdentityVerificationService::class)->identityAudit($signer);
        $this->assertNotNull($audit);

        $html = view('pdf.contract_signatures', [
            'contract' => $contract,
            'items' => [],
            'total' => 0,
            'bankHolder' => 'Bank',
            'bankIban' => 'AT00',
            'bankBic' => 'BIC',
            'signers' => $contract->signers,
            'offerMarker' => '',
            'pfx' => 'P-',
            'ageLabel' => null,
            'identityAudits' => [$audit],
            'identityWarning' => 'OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.',
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();

        $this->assertStringContainsString('Ausweisprüfung', $html);
        $this->assertStringContainsString('Anna Model', $html);
        $this->assertStringContainsString('Für ungültig erklärt', $html);
        $this->assertStringContainsString('Ausweisdokument unrichtig', $html);
        $this->assertStringContainsString('OCR ist keine rechtsverbindliche Altersprüfung — das Dokument ist manuell zu prüfen.', $html);
        $this->assertStringNotContainsString('storage_path', $html);
        $this->assertStringNotContainsString($document->storage_path, $html);
        // The audit payload is the only data source of the page; it must not
        // carry the storage location, OCR raw text or a birthdate (#346).
        $this->assertArrayNotHasKey('storage_path', $audit);
        $this->assertArrayNotHasKey('ocr_text', $audit);
        $this->assertArrayNotHasKey('birthdate', $audit);
    }

    public function test_generates_pdf_from_contract_data()
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => [
                'name' => 'Max Mustermann',
                'company' => 'Muster GmbH',
                'street' => 'Teststr. 1',
                'zip' => '12345',
                'city' => 'Berlin',
                'country' => 'Deutschland',
                'email' => 'max@muster.de',
                'uid' => 'ATU12345678',
            ],
            'items' => [
                ['type' => 'item', 'description' => 'Foto A', 'qty' => 1, 'price' => 5000],
            ],
            'discounts' => [],
            'terms_html' => '<p>Allgemeine Geschäftsbedingungen</p>',
        ]);

        $signer = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
        ]);

        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')
            ->once()
            ->andReturn('%PDF-1.4 test content');
        Pdf::shouldReceive('loadView')
            ->once()
            ->andReturn($domPdfMock);

        $result = app(ContractPdfService::class)->generate($contract);

        $this->assertStringContainsString('%PDF-1.4', $result);
    }

    public function test_pdf_uses_brand_colors_from_config()
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => ['name' => 'Test', 'email' => 'test@test.de'],
            'items' => [['type' => 'item', 'description' => 'Test', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);

        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
        ]);

        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 brand-colors');
        Pdf::shouldReceive('loadView')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function ($data) {
                $this->assertEquals('#1E5631', $data['primaryColor']);
                $this->assertEquals('#A4B494', $data['secondaryColor']);

                return true;
            }))
            ->andReturn($domPdfMock);

        $result = app(ContractPdfService::class)->generate($contract);

        $this->assertStringContainsString('%PDF-1.4', $result);
    }

    public function test_pdf_contains_offer_marker()
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => ['name' => 'Test', 'email' => 'test@test.de'],
            'items' => [['type' => 'item', 'description' => 'Test', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);

        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
        ]);

        $this->mockPdfDependencies();

        $domPdfMock = \Mockery::mock(\Barryvdh\DomPDF\PDF::class);
        $domPdfMock->shouldReceive('output')->once()->andReturn('%PDF-1.4 with OFFER_JWT:offer.jwt.123');
        Pdf::shouldReceive('loadView')->once()->andReturn($domPdfMock);

        $result = app(ContractPdfService::class)->generate($contract);

        $this->assertStringContainsString('OFFER_JWT:offer.jwt.123', $result);
    }

    /**
     * @return array{0: Contract, 1: ContractSigner}
     */
    private function contractWithIdentityDocument(string $signerEmail = 'anna@example.com'): array
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
            'items' => [['type' => 'item', 'description' => 'Test', 'notes' => '', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);

        $signer = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'name' => 'Anna Model',
            'email' => $signerEmail,
            'roles' => ['Model'],
        ]);
        $this->identityDocument($contract, $signer);

        return [$contract, $signer];
    }

    private function identityDocument(Contract $contract, ContractSigner $signer): ContractIdentityDocument
    {
        return ContractIdentityDocument::query()->create([
            'brand' => 'rp',
            'contract_id' => $contract->getKey(),
            'contract_signer_id' => $signer->getKey(),
            'storage_path' => 'contracts/rp/'.$contract->getKey().'/identity/'.$signer->getKey().'.png',
            'mime_type' => 'image/png',
            'size_bytes' => 1,
            'sha256' => str_repeat('a', 64),
            'status' => 'verified',
            'reason' => null,
            'name_matches' => true,
            'birthdate_valid' => true,
            'age_ok' => true,
            'checked_at' => now(),
        ]);
    }

    private function mockPdfDependencies(): void
    {
        $this->mock(ManualInvoiceService::class)
            ->shouldReceive('getBankDetails')
            ->once()
            ->andReturn(['holder' => 'Bank', 'iban' => 'DE00', 'bic' => 'BIC']);

        $this->mock(OfferTokenService::class)
            ->shouldReceive('issue')
            ->once()
            ->andReturn('test.jwt.payload');
    }
}
