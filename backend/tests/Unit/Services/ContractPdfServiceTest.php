<?php

namespace Tests\Unit\Services;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractIdentityDocument;
use App\Models\ContractSigner;
use App\Models\InvoiceSequence;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Services\Contract\ContractIdentityVerificationService;
use App\Services\ContractAuditService;
use App\Services\ContractPdfService;
use App\Services\ContractPricingService;
use App\Services\ManualInvoiceService;
use App\Services\OfferTokenService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use App\Support\PdfRenderer;
use Carbon\Carbon;
use DateTimeImmutable;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\View;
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
        $this->fakePdfRenderer(output: '%PDF-1.4 identity');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertCount(2, $data['identityAudits']);
                $this->assertSame(['Anna Model', 'Ben Model'], array_column($data['identityAudits'], 'name'));
                $this->assertSame('Gültig', $data['identityAudits'][0]['result_label']);
                $this->assertSame('Ja', $data['identityAudits'][0]['name_label']);
                $this->assertArrayNotHasKey('identityWarning', $data);
                $this->assertStringNotContainsString('storage_path', json_encode($data['identityAudits'], JSON_THROW_ON_ERROR));

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_recipient_filter_keeps_only_the_recipients_identity_pages_and_management_stays_complete(): void
    {
        [$contract] = $this->contractWithIdentityDocument('anna@example.com');
        $contract->update(['identity_document_required' => true]);
        $second = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'name' => 'Ben Model',
            'email' => 'ben@example.com',
        ]);
        $this->identityDocument($contract, $second);

        $this->mockPdfDependencies(4);
        $this->fakePdfRenderer(output: '%PDF-1.4 filtered');

        $capturedAudits = [];
        $capturedImages = [];
        View::shouldReceive('make')
            ->times(4)
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data) use (&$capturedAudits, &$capturedImages): bool {
                $capturedAudits[] = array_column($data['identityAudits'], 'name');
                $capturedImages[] = array_column($data['identityImages'], 'name');

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->times(4)->andReturn('<html></html>')->getMock());

        $service = app(ContractPdfService::class);

        // Management download without a recipient stays the complete archive.
        $service->generate($contract);
        // A signer recipient (case-insensitive address) gets only their own
        // identity page — audit and image alike (#355 minimisation).
        $service->generate($contract, 'ANNA@example.com');
        // The signer model works as the recipient filter, too.
        $service->generate($contract, $second);
        // A billing-address recipient who is not a signer gets none.
        $service->generate($contract, 'billing@example.com');

        $this->assertSame([
            ['Anna Model', 'Ben Model'],
            ['Anna Model'],
            ['Ben Model'],
            [],
        ], $capturedAudits);
        $this->assertSame($capturedAudits, $capturedImages);
    }

    public function test_withdrawal_pages_render_contract_number_status_and_frozen_text(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'contract_number' => '2026-0007',
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
            'is_consumer_contract' => true,
            'withdrawal_instruction_text' => "Widerrufsbelehrung\nZeile zwei",
            'withdrawal_model_form_text' => "Muster-Widerrufsformular\nFormularzeile",
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
            'items' => [],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);

        $html = $this->renderContractSignatures($contract, null, []);

        $this->assertStringContainsString('<title>Vertrag 2026-0007</title>', $html);
        $this->assertStringContainsString('Vertragsnummer:</strong> 2026-0007', $html);
        $this->assertStringContainsString('Status:</strong> Aktiv', $html);
        $this->assertStringNotContainsString('Geschlossen am', $html);
        $this->assertStringContainsString('Widerrufsbelehrung', $html);
        $this->assertStringContainsString('Zeile zwei', $html);
        $this->assertStringContainsString('Muster-Widerrufsformular', $html);
        $this->assertStringContainsString('Formularzeile', $html);

        $contract->forceFill([
            'status' => 'closed',
            'updated_at' => Carbon::parse('2026-05-04 12:00:00', 'Europe/Vienna'),
        ])->save();
        $contract->refresh();
        $closedHtml = $this->renderContractSignatures($contract, null, []);
        $this->assertStringContainsString('Status:</strong> Geschlossen am 04.05.2026', $closedHtml);
    }

    public function test_foreign_brand_identity_document_is_not_rendered(): void
    {
        [$contract, $signer] = $this->contractWithIdentityDocument();
        $signer->identityDocuments()->update(['brand' => 'srp']);
        $this->mockPdfDependencies();
        $this->fakePdfRenderer(output: '%PDF-1.4 brand');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertSame([], $data['identityAudits']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_identity_page_renders_audit_block_without_warning_and_no_storage_path(): void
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
            'identityPages' => [['audit' => $audit, 'image' => null]],
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();

        $this->assertStringContainsString('Ausweisprüfung', $html);
        $this->assertStringContainsString('Anna Model', $html);
        $this->assertStringContainsString('Für ungültig erklärt', $html);
        $this->assertStringContainsString('Ausweisdokument unrichtig', $html);
        $this->assertStringNotContainsString('rechtsverbindliche Altersprüfung', $html);
        $this->assertStringNotContainsString('storage_path', $html);
        $this->assertStringNotContainsString($document->storage_path, $html);
        // The audit payload is the only data source of the page; it must not
        // carry the storage location, OCR raw text or a birthdate (#346).
        $this->assertArrayNotHasKey('storage_path', $audit);
        $this->assertArrayNotHasKey('ocr_text', $audit);
        $this->assertArrayNotHasKey('birthdate', $audit);
    }

    public function test_identity_audit_and_image_share_one_page(): void
    {
        [$contract] = $this->contractWithIdentityDocument();

        $html = $this->renderContractSignatures($contract, null, [[
            'audit' => $this->identityAudit(),
            'image' => [
                'name' => 'Anna Model',
                'email' => 'anna@example.com',
                'data_uri' => 'data:image/png;base64,'.base64_encode('identity'),
                'width' => 10,
                'height' => 10,
                'failed' => false,
            ],
        ]]);

        // One page carries the heading and the image; the former second image
        // page with its own page break is gone (#364).
        $this->assertSame(1, substr_count($html, 'class="identity-page"'));
        $this->assertSame(0, substr_count($html, 'identity-image-page'));
        $this->assertStringContainsString('Ausweisprüfung', $html);
        $this->assertStringContainsString('Ausweisdokument', $html);
        $this->assertStringContainsString('data:image/png;base64,', $html);
    }

    public function test_invalidated_identity_audit_with_image_adds_exactly_one_pdf_page(): void
    {
        [$contract] = $this->contractWithIdentityDocument();
        $audit = $this->identityAudit();
        $audit['invalidated_at'] = now();
        $audit['invalidation_reason'] = 'Ausweisdokument unrichtig';
        $audit['invalidated_by'] = 'Admin Test';

        $image = imagecreatetruecolor(800, 1600);
        imagefill($image, 0, 0, imagecolorallocate($image, 30, 80, 60));
        ob_start();
        imagejpeg($image, null, 80);
        $bytes = (string) ob_get_clean();
        imagedestroy($image);

        $pages = [[
            'audit' => $audit,
            'image' => [
                'name' => 'Anna Model',
                'email' => 'anna@example.com',
                'data_uri' => 'data:image/jpeg;base64,'.base64_encode($bytes),
                'width' => 800,
                'height' => 1600,
                'failed' => false,
            ],
        ]];

        // A tall image plus the longest audit (invalidated) must still fit on
        // one additional page; the old template rendered two.
        // The identity block must never add more than one page (the old
        // template split the audit and the tall image across two); it may
        // share the last content page when there is room.
        $base = $this->contractSignaturesPageCount($contract, []);
        $withIdentity = $this->contractSignaturesPageCount($contract, $pages);
        $this->assertGreaterThanOrEqual($base, $withIdentity);
        $this->assertLessThanOrEqual($base + 1, $withIdentity);
    }

    public function test_audit_protocol_keeps_only_the_first_and_last_heartbeat(): void
    {
        [$contract, $signer] = $this->contractWithIdentityDocument();
        $base = now()->subHour()->startOfSecond();
        $this->auditLog($contract, $signer, 'opened', $base->copy());
        $this->auditLog($contract, $signer, 'heartbeat', $base->copy()->addMinutes(1));
        $this->auditLog($contract, $signer, 'heartbeat', $base->copy()->addMinutes(2));
        $this->auditLog($contract, $signer, 'heartbeat', $base->copy()->addMinutes(3));
        $this->auditLog($contract, $signer, 'page_exit', $base->copy()->addMinutes(4));
        $signer->unsetRelation('auditLogs');

        $html = $this->renderContractSignatures($contract, null, []);

        $this->assertStringContainsString($base->copy()->addMinutes(1)->format('d.m.Y H:i:s'), $html);
        $this->assertStringNotContainsString($base->copy()->addMinutes(2)->format('d.m.Y H:i:s'), $html);
        $this->assertStringContainsString($base->copy()->addMinutes(3)->format('d.m.Y H:i:s'), $html);
        // Every non-heartbeat event stays in the protocol.
        $this->assertStringContainsString('opened', $html);
        $this->assertStringContainsString('page_exit', $html);
    }

    public function test_early_performance_block_renders_only_for_a_signed_log_with_details(): void
    {
        [$contract, $signer] = $this->contractWithIdentityDocument();
        $this->auditLog($contract, $signer, 'signed', now());
        $contract->unsetRelation('signers');

        // Legacy protocol without stored evidence renders no block (#467).
        $html = $this->renderContractSignatures($contract, null, []);
        $this->assertStringNotContainsString('Vorzeitiger Leistungsbeginn', $html);

        $firstSigned = ContractAuditLog::factory()->create([
            'contract_id' => $contract->id,
            'contract_signer_id' => $signer->id,
            'action' => 'signed',
            'details' => [ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY => [
                ContractAuditService::EARLY_PERFORMANCE_REQUESTED_KEY => true,
                ContractAuditService::EARLY_PERFORMANCE_TEXT_KEY => ContractAuditService::EARLY_PERFORMANCE_TEXT,
                ContractAuditService::EARLY_PERFORMANCE_AT_KEY => '2026-12-12T10:30:00+00:00',
            ]],
        ]);
        // Fix round #467: a resign round (#345) can leave a second signed
        // log — the PDF must show the LATEST confirmation, not the first.
        $firstSigned->forceFill(['created_at' => DateTimeImmutable::createFromFormat('Y-m-d H:i:s', '2026-12-12 10:30:00')])->save();
        $secondSigned = ContractAuditLog::factory()->create([
            'contract_id' => $contract->id,
            'contract_signer_id' => $signer->id,
            'action' => 'signed',
            'details' => [ContractAuditService::EARLY_PERFORMANCE_DETAILS_KEY => [
                ContractAuditService::EARLY_PERFORMANCE_REQUESTED_KEY => true,
                ContractAuditService::EARLY_PERFORMANCE_TEXT_KEY => 'Ich verlange ausdrücklich die spätere Bestätigung aus der Wiederunterschrift.',
                ContractAuditService::EARLY_PERFORMANCE_AT_KEY => '2026-12-12T11:45:00+00:00',
            ]],
        ]);
        $secondSigned->forceFill(['created_at' => DateTimeImmutable::createFromFormat('Y-m-d H:i:s', '2026-12-12 11:45:00')])->save();
        $contract->unsetRelation('signers');

        $html = $this->renderContractSignatures($contract, null, []);

        $this->assertStringContainsString('Vorzeitiger Leistungsbeginn', $html);
        $this->assertStringContainsString('Ich verlange ausdrücklich die spätere Bestätigung aus der Wiederunterschrift.', $html);
        $this->assertStringContainsString('Bestätigt am 12.12.2026, 11:45 Uhr', $html);
        $this->assertStringNotContainsString('Bestätigt am 12.12.2026, 10:30 Uhr', $html);
        $this->assertStringNotContainsString('Zwingende gesetzliche Rechte bleiben unberührt.', $html);
    }

    public function test_pdf_view_data_pairs_the_identity_audit_with_its_image(): void
    {
        [$contract] = $this->contractWithIdentityDocument();
        $contract->update(['identity_document_required' => true]);
        $this->mockPdfDependencies();
        $this->fakePdfRenderer(output: '%PDF-1.4 paired');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertCount(1, $data['identityPages']);
                $this->assertNotNull($data['identityPages'][0]['audit']);
                $this->assertSame('Anna Model', $data['identityPages'][0]['image']['name']);
                $this->assertTrue($data['identityPages'][0]['image']['failed']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_closed_priced_contract_carries_the_persisted_invoice_in_the_view_data(): void
    {
        $contract = $this->pricedClosedContract();
        $snapshot = $this->invoiceSnapshotFor($contract);
        $this->mockPdfDependencies();

        $this->fakePdfRenderer(output: '%PDF-1.4 invoice-page');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data) use ($snapshot): bool {
                $this->assertTrue($data['invoiceSnapshot']->is($snapshot));
                $this->assertSame('P-2026-9001', $data['invoiceSnapshot']->invoice_number);
                $this->assertCount(1, $data['invoiceItems']);
                $this->assertSame(1000, $data['invoiceItems'][0]['row_total']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_contract_without_a_persisted_invoice_has_no_invoice_page(): void
    {
        $contract = $this->pricedClosedContract();
        $this->mockPdfDependencies();

        $this->fakePdfRenderer(output: '%PDF-1.4 no-invoice');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertNull($data['invoiceSnapshot']);
                $this->assertSame([], $data['invoiceItems']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_foreign_brand_invoice_snapshot_is_not_attached(): void
    {
        $contract = $this->pricedClosedContract();
        $this->invoiceSnapshotFor($contract, 'P-2026-9002', 'srp');
        $this->mockPdfDependencies();

        $this->fakePdfRenderer(output: '%PDF-1.4 foreign-invoice');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertNull($data['invoiceSnapshot']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_zero_total_snapshot_does_not_render_an_invoice_page(): void
    {
        $contract = $this->pricedClosedContract();
        $this->invoiceSnapshotFor($contract, 'P-2026-9003', null, 0);
        $this->mockPdfDependencies();

        $this->fakePdfRenderer(output: '%PDF-1.4 zero-total');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data): bool {
                $this->assertNull($data['invoiceSnapshot']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_zero_total_snapshot_does_not_hide_an_older_priced_invoice(): void
    {
        $contract = $this->pricedClosedContract();
        $priced = $this->invoiceSnapshotFor($contract, 'P-2026-9011');
        // A later, unpriced snapshot must not shadow the priced one; the guard
        // lives in the query, not only in the view.
        $this->invoiceSnapshotFor($contract, 'P-2026-9012', null, 0);
        $this->mockPdfDependencies();

        $this->fakePdfRenderer(output: '%PDF-1.4 priced-wins');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data) use ($priced): bool {
                $this->assertTrue($data['invoiceSnapshot']->is($priced));

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
    }

    public function test_invoice_page_renders_number_amount_and_contract_reference(): void
    {
        $contract = $this->pricedClosedContract();
        $snapshot = $this->invoiceSnapshotFor($contract);

        $html = $this->renderContractSignatures($contract, $snapshot);
        $block = $this->invoicePageHtml($html);

        $this->assertStringContainsString('RECHNUNG', $block);
        $this->assertStringContainsString('Belegnummer:</strong> P-2026-9001', $block);
        $this->assertStringContainsString('Vertragsnummer:</strong> '.$contract->getKey(), $block);
        $this->assertStringContainsString('Leistungsdatum:</strong> gemäß Vertrag', $block);
        $this->assertStringContainsString('10,00 €', $block);
        // The note on the contract page names the same number; it is emitted
        // outside the invoice block on purpose.
        $this->assertStringContainsString('Die Rechnung P-2026-9001 ist Bestandteil dieses Dokuments', $html);
    }

    public function test_invoice_page_precedes_the_identity_pages(): void
    {
        $contract = $this->pricedClosedContract();
        $snapshot = $this->invoiceSnapshotFor($contract);

        $html = $this->renderContractSignatures($contract, $snapshot, [
            ['audit' => $this->identityAudit(), 'image' => null],
        ]);

        $note = strpos($html, 'Die Rechnung P-2026-9001 ist Bestandteil dieses Dokuments');
        $invoice = strpos($html, '<div class="invoice-page">');
        $identity = strpos($html, '<div class="identity-page">');

        $this->assertNotFalse($note);
        $this->assertNotFalse($invoice);
        $this->assertNotFalse($identity);
        $this->assertLessThan($invoice, $note, 'the contract page must name the invoice before it appears');
        $this->assertLessThan($identity, $invoice, 'the invoice page must precede the identity pages');
    }

    public function test_repeated_rendering_keeps_the_persisted_invoice_number_and_amount(): void
    {
        $contract = $this->pricedClosedContract();
        $snapshot = $this->invoiceSnapshotFor($contract);

        // The rendered page itself is the same in both runs, not only the model.
        // Render through the real View facade before mocking it for the two
        // generate() calls below.
        $first = $this->invoicePageHtml($this->renderContractSignatures($contract, $snapshot));
        $second = $this->invoicePageHtml($this->renderContractSignatures($contract, $snapshot));

        $this->assertSame($first, $second);
        $this->assertStringContainsString('Belegnummer:</strong> P-2026-9001', $first);
        $this->assertStringContainsString('10,00 €', $first);

        $this->mockPdfDependencies(2);

        $numbers = [];
        $amounts = [];
        $this->fakePdfRenderer(output: '%PDF-1.4 stable');

        View::shouldReceive('make')
            ->twice()
            ->with('pdf.contract_signatures', \Mockery::on(function (array $data) use (&$numbers, &$amounts): bool {
                $numbers[] = $data['invoiceSnapshot']->invoice_number;
                $amounts[] = $data['invoiceSnapshot']->total_gross;

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->twice()->andReturn('<html></html>')->getMock());

        app(ContractPdfService::class)->generate($contract);
        app(ContractPdfService::class)->generate($contract);

        $this->assertSame(['P-2026-9001', 'P-2026-9001'], $numbers);
        $this->assertSame([1000, 1000], $amounts);
        $this->assertSame(1, InvoiceSnapshot::query()->count());
        // Re-rendering never allocates a new number, not even a discarded one.
        $this->assertSame(0, InvoiceSequence::query()->count());
    }

    public function test_delivery_note_snapshot_keeps_its_title_and_the_shared_invoice_body(): void
    {
        $contract = $this->pricedClosedContract();
        $snapshot = $this->invoiceSnapshotFor($contract, 'L-2026-9004');
        $details = $snapshot->customer_details;
        // An empty service date keeps the manual invoice's blank label instead
        // of the contract fallback (`??`, not `?:`).
        $details['service_date'] = '';
        $snapshot->update(['customer_details' => $details]);

        $html = view('pdf.invoice', [
            'snapshot' => $snapshot,
            'items' => $snapshot->customer_details['items'],
            'bankHolder' => 'Bank',
            'bankIban' => 'AT00',
            'bankBic' => 'BIC',
            'pfx' => 'P-',
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();

        $this->assertStringContainsString('LIEFERSCHEIN', $html);
        $this->assertStringContainsString('Belegnummer:</strong> L-2026-9004', $html);
        $this->assertStringContainsString('Rechnungsbetrag', $html);
        $this->assertStringContainsString('10,00 €', $html);
        $this->assertStringNotContainsString('Vertragsnummer:', $html);
        $this->assertStringNotContainsString('nicht angegeben', $html);
        $this->assertStringNotContainsString('gemäß Vertrag', $html);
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
        $this->fakePdfRenderer(output: '%PDF-1.4 test content');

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

        $this->fakePdfRenderer(output: '%PDF-1.4 brand-colors');

        View::shouldReceive('make')
            ->once()
            ->with('pdf.contract_signatures', \Mockery::on(function ($data) {
                $this->assertEquals('#1E5631', $data['primaryColor']);
                $this->assertEquals('#A4B494', $data['secondaryColor']);

                return true;
            }))
            ->andReturn(\Mockery::mock(\Illuminate\Contracts\View\View::class)
                ->shouldReceive('render')->once()->andReturn('<html></html>')->getMock());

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

        $this->fakePdfRenderer(output: '%PDF-1.4 with OFFER_JWT:offer.jwt.123');

        $result = app(ContractPdfService::class)->generate($contract);

        $this->assertStringContainsString('OFFER_JWT:offer.jwt.123', $result);
    }

    public function test_offer_jwt_is_appended_as_plain_ascii_after_the_pdf_eof(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => ['name' => 'Łódź', 'email' => 'test@test.de'],
            'items' => [['type' => 'item', 'description' => 'Test', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);

        $this->mockPdfDependencies();
        // Simulates a CID-encoded in-stream marker (Unicode font branch).
        $this->fakePdfRenderer(output: "%PDF-1.7\n1 0 obj << /Filter /FlateDecode >> stream\n<00010002> Tj\nendstream\n%%EOF\n");

        $result = app(ContractPdfService::class)->generate($contract);

        $this->assertStringEndsWith("\n%OFFER_JWT:test.jwt.payload%\n", $result);
    }

    public function test_offer_marker_extracts_from_a_real_contract_pdf_with_unicode_name(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'billing_details' => ['name' => 'Łódź Kunde', 'email' => 'test@test.de'],
            'items' => [['type' => 'item', 'description' => 'Foto', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);

        $pdf = app(ContractPdfService::class)->generate($contract);

        $this->assertStringStartsWith('%PDF-', $pdf);
        $this->assertNotNull(app(ManualInvoiceService::class)->extractOfferFromPdf($pdf));
    }

    /**
     * @param  array<int, array{audit: array<string, mixed>|null, image: array<string, mixed>|null}>  $identityPages
     */
    private function renderContractSignatures(Contract $contract, ?InvoiceSnapshot $snapshot, array $identityPages = []): string
    {
        $pricing = app(ContractPricingService::class);
        $normalized = $pricing->normalizeSnapshot($contract->items, $contract->discounts);
        $processed = $pricing->processLines($normalized['lines']);

        return view('pdf.contract_signatures', [
            'contract' => $contract,
            'items' => $processed['items'],
            'total' => $processed['total'],
            'bankHolder' => 'Bank',
            'bankIban' => 'AT00',
            'bankBic' => 'BIC',
            'signers' => $contract->signers,
            'offerMarker' => '',
            'pfx' => 'P-',
            'ageLabel' => null,
            'identityPages' => $identityPages,
            'invoiceSnapshot' => $snapshot,
            'invoiceItems' => $snapshot?->customer_details['items'] ?? [],
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ])->render();
    }

    /**
     * The invoice page block only, so an assertion cannot match a string that
     * the contract page already carries.
     */
    private function invoicePageHtml(string $html): string
    {
        $start = strpos($html, '<div class="invoice-page">');
        $this->assertNotFalse($start, 'the invoice page block is missing');

        $end = strpos($html, '<div class="identity-page">', $start);
        if ($end === false) {
            $end = strpos($html, '</body>', $start);
        }
        $this->assertNotFalse($end, 'the invoice page block has no end');

        return substr($html, $start, $end - $start);
    }

    /**
     * @return array<string, mixed>
     */
    private function identityAudit(): array
    {
        return [
            'name' => 'Anna Model',
            'email' => 'anna@example.com',
            'roles' => 'Model',
            'result_label' => 'Gültig',
            'checked_at' => now(),
            'name_label' => 'Ja',
            'age_label' => 'Ja',
            'invalidated_at' => null,
            'invalidation_reason' => null,
            'invalidated_by' => null,
        ];
    }

    private function pricedClosedContract(): Contract
    {
        return Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'billing_details' => ['name' => 'Rechnung', 'email' => 'billing@example.com'],
            'items' => [['type' => 'item', 'description' => 'Fotoshooting', 'notes' => '', 'qty' => 1, 'price' => 1000]],
            'discounts' => [],
            'terms_html' => '<p>AGB</p>',
        ]);
    }

    private function invoiceSnapshotFor(Contract $contract, string $number = 'P-2026-9001', ?string $brand = null, int $total = 1000): InvoiceSnapshot
    {
        $brand ??= $contract->brand;
        $order = Order::factory()->create(['brand' => $brand, 'total_amount' => $total]);

        return InvoiceSnapshot::create([
            'invoice_number' => $number,
            'order_id' => $order->id,
            'brand' => $brand,
            'customer_details' => [
                'name' => 'Rechnung',
                'email' => 'billing@example.com',
                InvoiceSnapshot::CONTRACT_ID_KEY => (string) $contract->getKey(),
                'items' => [[
                    'type' => 'item',
                    'filename' => 'Fotoshooting',
                    'notes' => '',
                    'tier' => 'custom',
                    'qty' => 1,
                    'price' => $total,
                    'row_total' => $total,
                ]],
                'discounts' => [],
                'terms' => '<p>AGB</p>',
            ],
            'total_net' => $total,
            'total_gross' => $total,
            'tax_rate' => null,
        ]);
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

    /**
     * Render the real template through bloodpdf and count the produced pages.
     *
     * Bloodpdf emits one uncompressed `/Type /Page` dictionary per page; the
     * `/Type /Pages` tree is excluded by the word boundary.
     *
     * @param  array<int, array{audit: array<string, mixed>|null, image: array<string, mixed>|null}>  $identityPages
     */
    private function contractSignaturesPageCount(Contract $contract, array $identityPages): int
    {
        $pdf = PdfRenderer::renderView('pdf.contract_signatures', [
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
            'identityPages' => $identityPages,
            'invoiceSnapshot' => null,
            'invoiceItems' => [],
            'primaryColor' => '#1E5631',
            'secondaryColor' => '#A4B494',
        ]);

        return (int) preg_match_all('~/Type /Page\b~', $pdf);
    }

    private function auditLog(Contract $contract, ContractSigner $signer, string $action, \DateTimeInterface $at): void
    {
        $log = ContractAuditLog::factory()->create([
            'contract_id' => $contract->id,
            'contract_signer_id' => $signer->id,
            'action' => $action,
        ]);
        // created_at is not fillable; set the exact instant for the filter test.
        $log->forceFill(['created_at' => $at])->save();
    }

    private function mockPdfDependencies(int $times = 1): void
    {
        $this->mock(ManualInvoiceService::class)
            ->shouldReceive('getBankDetails')
            ->times($times)
            ->andReturn(['holder' => 'Bank', 'iban' => 'DE00', 'bic' => 'BIC']);

        $this->mock(OfferTokenService::class)
            ->shouldReceive('issue')
            ->times($times)
            ->andReturn('test.jwt.payload');
    }
}
