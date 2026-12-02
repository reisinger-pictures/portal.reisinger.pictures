<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\Ea\EaInvoiceMarkerService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ManualInvoiceMarkerTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        // Erforderliche Stammdaten für den PDF-Header/Footer
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'TESTAT11']);
    }

    public function test_invoice_pdf_carries_a_valid_marker_with_the_whole_cent_total(): void
    {
        $content = $this->generateDocument([
            'invoice_number' => 'R-2026-2910',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'customer_name' => 'Test Customer',
            'items' => [
                ['type' => 'item', 'description' => 'Service A', 'qty' => 2, 'price' => 5000],
                ['type' => 'discount_fixed', 'description' => 'Rabatt', 'qty' => 1, 'price' => 500],
            ],
        ]);

        $this->assertStringContainsString('%EAINVOICE:', $content);
        $this->assertStringNotContainsString('%OFFER_JWT:', $content);

        $payload = app(EaInvoiceMarkerService::class)->extract($content);

        $this->assertIsArray($payload);
        $this->assertSame('manual_invoice', $payload['doc_type']);
        $this->assertSame(BrandRegistry::currentId(), $payload['brand']);
        $this->assertSame('R-2026-2910', $payload['invoice_number']);
        $this->assertSame('2026-04-14', $payload['date']);
        $this->assertSame(9500, $payload['amount_cents']);
        $this->assertIsInt($payload['amount_cents']);
        $this->assertIsString($payload['jti']);

        $this->assertNotNull(
            app(EaInvoiceMarkerService::class)->extractForBrand($content, BrandRegistry::currentId())
        );
    }

    public function test_non_canonical_dates_yield_a_marker_with_canonical_date(): void
    {
        foreach ([
            ['2026-4-14', 'R-2026-2912'],
            ['14.04.2026', 'R-2026-2913'],
            ['2026-04-14 10:00:00', 'R-2026-2914'],
        ] as [$date, $invoiceNumber]) {
            $content = $this->generateDocument([
                'invoice_number' => $invoiceNumber,
                'date' => $date,
                'due_date' => 'Zahlbar sofort.',
                'type' => 'invoice',
                'items' => [['type' => 'item', 'description' => 'A', 'qty' => 1, 'price' => 2500]],
            ]);

            $payload = app(EaInvoiceMarkerService::class)->extract($content);

            $this->assertIsArray($payload);
            $this->assertSame('2026-04-14', $payload['date']);
            $this->assertSame($invoiceNumber, $payload['invoice_number']);
            $this->assertSame(2500, $payload['amount_cents']);
        }
    }

    public function test_zero_cent_invoice_is_rejected_in_german_without_a_pdf(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->postJson('/api/management/invoices/manual', [
            'invoice_number' => 'R-2026-2915',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'items' => [['type' => 'item', 'description' => 'Gratis', 'qty' => 1, 'price' => 0]],
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('items');
        $this->assertStringContainsString('mindestens 0,01 €', (string) $response->json('errors.items.0'));

        $content = (string) $response->getContent();
        $this->assertStringNotContainsString('%PDF-', $content);
        $this->assertStringNotContainsString('%EAINVOICE:', $content);
        $this->assertStringNotContainsString('%OFFER_JWT:', $content);
    }

    public function test_offer_pdf_has_only_the_offer_marker(): void
    {
        $content = $this->generateDocument([
            'invoice_number' => 'A-2026-2911',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'offer',
            'customer_name' => 'Angebotskunde',
            'items' => [
                ['type' => 'item', 'description' => 'Beratung', 'qty' => 1, 'price' => 1000],
            ],
        ]);

        $this->assertStringContainsString('%OFFER_JWT:', $content);
        $this->assertStringNotContainsString('%EAINVOICE:', $content);
        $this->assertNull(app(EaInvoiceMarkerService::class)->extract($content));
    }

    public function test_invalid_invoice_number_is_reported_in_german(): void
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->postJson('/api/management/invoices/manual', [
            'invoice_number' => 'ungültige Nummer',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'items' => [['type' => 'item', 'description' => 'A', 'qty' => 1, 'price' => 100]],
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('invoice_number');
        $this->assertStringStartsWith('Ungültige Rechnungsnummer.', (string) $response->json('errors.invoice_number.0'));
    }

    /** @param  array<string, mixed>  $payload */
    private function generateDocument(array $payload): string
    {
        $superAdmin = User::factory()->create();
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($superAdmin);

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson('/api/management/invoices/manual', $payload);

        $response->assertOk();
        $response->assertHeader('Content-Type', 'application/pdf');

        ob_start();
        $response->sendContent();

        return (string) ob_get_clean();
    }
}
