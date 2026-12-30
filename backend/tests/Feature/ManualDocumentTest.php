<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\OfferTokenService;
use App\Support\PdfRenderer;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Tests\Support\AuthTokenFactory;
use Tests\Support\UsesIsolatedTempDirectory;
use Tests\TestCase;

class ManualDocumentTest extends TestCase
{
    use RefreshDatabase;
    use UsesIsolatedTempDirectory;

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpIsolatedTempDirectory();
        // Erforderliche Stammdaten für den PDF-Header/Footer
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'TESTAT11']);
    }

    protected function tearDown(): void
    {
        $this->tearDownIsolatedTempDirectory();

        parent::tearDown();
    }

    public function test_super_admin_can_generate_manual_document_with_discounts()
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $payload = [
            'invoice_number' => 'R-2026-999',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'customer_name' => 'Test Customer',
            'items' => [
                ['type' => 'item', 'description' => 'Service A', 'qty' => 2, 'price' => 50], // = 100
                ['type' => 'discount_percent', 'description' => '10% Off', 'qty' => 1, 'price' => 10], // = -10
                ['type' => 'discount_fixed', 'description' => 'Bonus', 'qty' => 1, 'price' => 5], // = -5 -> Total: 85
            ],
        ];

        $res = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', $payload);

        $res->assertStatus(200);
        $res->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_manual_document_accepts_a_fractional_quantity()
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-2026-1000',
                'date' => '2026-04-14',
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'customer_name' => 'Test Customer',
                'items' => [[
                    'type' => 'item',
                    'description' => 'Teilstunde',
                    'qty' => 0.25,
                    'price' => 1000,
                ]],
            ])
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_manual_document_accepts_explicit_fixed_point_quarter_quantity(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-2026-1002',
                'date' => '2026-04-14',
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'customer_name' => 'Test Customer',
                'items' => [[
                    'type' => 'item',
                    'description' => 'Teilstunde',
                    'qty' => 25,
                    'quantity_scale' => 100,
                    'price' => 1000,
                ]],
            ])
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_manual_document_accepts_fixed_point_metadata_on_item_and_discount_lines(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-2026-1003',
                'date' => '2026-04-14',
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'customer_name' => 'Test Customer',
                'items' => [
                    [
                        'type' => 'item',
                        'description' => 'Teilstunde',
                        'qty' => 25,
                        'quantity_scale' => 100,
                        'price' => 1000,
                    ],
                    [
                        'type' => 'discount_percent',
                        'description' => '10% Off',
                        'qty' => 100,
                        'quantity_scale' => 100,
                        'price' => 1000,
                    ],
                    [
                        'type' => 'discount_fixed',
                        'description' => 'Bonus',
                        'qty' => 100,
                        'quantity_scale' => 100,
                        'price' => 25,
                    ],
                ],
            ])
            ->assertOk()
            ->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_manual_document_rejects_more_than_two_fractional_quantity_places(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-2026-1001',
                'date' => '2026-04-14',
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'customer_name' => 'Test Customer',
                'items' => [[
                    'type' => 'item',
                    'description' => 'Teilstunde',
                    'qty' => 0.125,
                    'price' => 1000,
                ]],
            ])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['items']);
    }

    public function test_normal_admin_cannot_generate_manual_document()
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));
        $token = AuthTokenFactory::forUser($admin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', [
                'invoice_number' => 'R-123',
                'date' => '2026-04-14',
                'due_date' => 'Sofort',
                'items' => [['type' => 'item', 'description' => 'A', 'qty' => 1, 'price' => 10]],
            ])
            ->assertStatus(403);
    }

    public function test_offer_jwt_can_be_generated_and_extracted()
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $payload = [
            'invoice_number' => 'A-2026-999',
            'date' => '2026-04-14',
            'due_date' => date('Y-m-d', strtotime('+30 days')),
            'type' => 'offer',
            'customer_name' => 'Smart Doc Tester',
            'customer_email' => 'smart@doc.test',
            'items' => [
                ['type' => 'item', 'description' => 'Consulting', 'qty' => 10, 'price' => 100],
                ['type' => 'discount_fixed', 'description' => 'Rabatt', 'qty' => 1, 'price' => 50],
            ],
            'terms_html' => '<p>Test Terms</p>',
        ];

        // 1. Generate Offer PDF
        $res = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', $payload);

        $res->assertStatus(200);
        $res->assertHeader('Content-Type', 'application/pdf');

        // Capture the streamed PDF content
        ob_start();
        $res->sendContent();
        $pdfContent = ob_get_clean();

        // Ensure the JWT marker is appended
        $this->assertStringContainsString('%OFFER_JWT:', $pdfContent);
        $this->assertStringNotContainsString('%SMART_DOC:', $pdfContent);

        // 2. Extract Offer
        $tempPath = $this->isolatedTempPath('test_offer_jwt_'.uniqid().'.pdf');
        if (! is_dir(dirname($tempPath))) {
            mkdir(dirname($tempPath), 0755, true);
        }
        file_put_contents($tempPath, $pdfContent);

        $uploadedFile = new UploadedFile(
            $tempPath,
            'Angebot.pdf',
            'application/pdf',
            null,
            true
        );

        $extractRes = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->post('/api/management/invoices/extract-offer', [
                'pdf' => $uploadedFile,
            ], ['Content-Type' => 'multipart/form-data']);

        $extractRes->assertStatus(200);
        $extractRes->assertJsonPath('customer_name', 'Smart Doc Tester');
        $extractRes->assertJsonPath('customer_email', 'smart@doc.test');
        $extractRes->assertJsonPath('items.0.description', 'Consulting');
        $extractRes->assertJsonPath('items.1.price', 50);

        @unlink($tempPath);
    }

    private function makeFakePdf(string $content): string
    {
        $realPdf = PdfRenderer::renderHtml('<p>Dummy</p>');

        return $realPdf."\n".$content."\n";
    }

    public function test_expired_offer_jwt_extraction_returns_400()
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $expiredJwt = app(OfferTokenService::class)
            ->issue(['customer_name' => 'Expired'], now()->subDay());
        $pdfContent = $this->makeFakePdf("%OFFER_JWT:{$expiredJwt}%");

        $tempPath = $this->isolatedTempPath('test_expired_offer_'.uniqid().'.pdf');
        if (! is_dir(dirname($tempPath))) {
            mkdir(dirname($tempPath), 0755, true);
        }
        file_put_contents($tempPath, $pdfContent);

        $uploadedFile = new UploadedFile(
            $tempPath,
            'Angebot.pdf',
            'application/pdf',
            null,
            true
        );

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->post('/api/management/invoices/extract-offer', ['pdf' => $uploadedFile], ['Content-Type' => 'multipart/form-data'])
            ->assertStatus(400)
            ->assertJsonPath('error', 'Angebot nicht auslesbar oder abgelaufen.');

        @unlink($tempPath);
    }

    public function test_malformed_canonical_offer_trailer_is_present_but_invalid(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);
        $pdfContent = $this->makeFakePdf('%OFFER_JWT:');

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->post('/api/management/invoices/extract-offer', [
                'pdf' => UploadedFile::fake()->createWithContent('Angebot.pdf', $pdfContent),
            ], ['Content-Type' => 'multipart/form-data'])
            ->assertStatus(400)
            ->assertJsonPath('error', 'Angebot nicht auslesbar oder abgelaufen.');
    }

    public function test_old_smart_doc_marker_is_no_longer_recognised()
    {
        // Clean break: an old %SMART_DOC% PDF must report no embedded offer.
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $pdfContent = $this->makeFakePdf('%SMART_DOC:legacy.legacy%');

        $tempPath = $this->isolatedTempPath('test_legacy_'.uniqid().'.pdf');
        if (! is_dir(dirname($tempPath))) {
            mkdir(dirname($tempPath), 0755, true);
        }
        file_put_contents($tempPath, $pdfContent);

        $uploadedFile = new UploadedFile(
            $tempPath,
            'Angebot.pdf',
            'application/pdf',
            null,
            true
        );

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->post('/api/management/invoices/extract-offer', ['pdf' => $uploadedFile], ['Content-Type' => 'multipart/form-data'])
            ->assertStatus(404)
            ->assertJsonPath('error', 'Kein eingebettetes Angebot in diesem PDF gefunden.');

        @unlink($tempPath);
    }
}
