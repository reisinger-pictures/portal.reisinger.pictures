<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\ManualInvoiceNumberReservation;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * RE-10 (Owner-Entscheidung 2026-12-10, „Beim Erzeugen reservieren“):
 * die auf einem manuellen Rechnungs-PDF gedruckte Nummer wird beim
 * Erzeugen serverseitig je Marke reserviert. Die Vorschau (`peek`)
 * reserviert weiterhin nichts; erst die Erzeugung verbraucht die
 * Nummer — zweite Belegung 422, identischer Retry ohne Verbrauch.
 */
class ManualInvoiceNumberReservationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        Setting::updateOrCreate(['key' => 'bank_holder', 'brand' => 'rp'], ['value' => 'Test Holder']);
        Setting::updateOrCreate(['key' => 'bank_iban', 'brand' => 'rp'], ['value' => 'AT123456789']);
        Setting::updateOrCreate(['key' => 'bank_bic', 'brand' => 'rp'], ['value' => 'TESTAT11']);
    }

    private function actingAsSuperAdmin(): string
    {
        // `null` ist der markenübergreifende Super-Admin-Akteur; der
        // Marken-Isolationstest setzt den Kontext je Anfrage selbst.
        $superAdmin = User::factory()->create(['brand' => null]);
        $superAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));

        return AuthTokenFactory::forUser($superAdmin);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'invoice_number' => 'R-2026-0007',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'type' => 'invoice',
            'customer_name' => 'Test Customer',
            'items' => [
                ['type' => 'item', 'description' => 'Service A', 'qty' => 1, 'price' => 100],
            ],
        ], $overrides);
    }

    private function generate(string $token, array $overrides = [])
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/management/invoices/manual', $this->payload($overrides));
    }

    public function test_second_generation_with_manually_typed_number_and_different_payload_gets_422_and_no_document(): void
    {
        $token = $this->actingAsSuperAdmin();

        $this->generate($token)->assertStatus(200)->assertHeader('Content-Type', 'application/pdf');

        $second = $this->generate($token, ['customer_name' => 'Anderer Kunde']);

        $second->assertStatus(422)
            ->assertJsonValidationErrors('invoice_number')
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );
        $this->assertNotSame('application/pdf', $second->headers->get('Content-Type'));
        $this->assertSame(1, ManualInvoiceNumberReservation::count());
    }

    public function test_generation_reserves_and_the_next_preview_returns_a_higher_number(): void
    {
        $token = $this->actingAsSuperAdmin();

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/ea/invoice-preparations/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-001');
        // Die Vorschau (`peek`) verbraucht nichts — die Reservierung
        // entsteht erst mit der PDF-Erzeugung (Owner 2026-12-10).
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->assertSame(0, ManualInvoiceNumberReservation::count());

        $this->generate($token)->assertStatus(200);

        $this->assertDatabaseHas('manual_invoice_number_reservations', [
            'brand' => 'rp',
            'invoice_number' => 'R-2026-0007',
            'amount_cents' => 100,
            'invoice_date' => '2026-04-14',
        ]);
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/ea/invoice-preparations/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-008');
    }

    public function test_retry_of_the_identical_request_does_not_consume_a_second_number(): void
    {
        $token = $this->actingAsSuperAdmin();

        // Die Nummer kommt aus der Vorschau desselben Formulars.
        $this->generate($token, ['invoice_number_is_suggestion' => true])->assertStatus(200);
        $this->generate($token, ['invoice_number_is_suggestion' => true])->assertStatus(200);

        $this->assertSame(1, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/ea/invoice-preparations/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-008');
    }

    public function test_a_racing_suggested_number_uses_the_next_free_number(): void
    {
        $token = $this->actingAsSuperAdmin();

        // Erste Sitzung erzeugt mit der Vorschau-Nummer.
        $this->generate($token, ['invoice_number_is_suggestion' => true])->assertStatus(200);

        // Zweite Sitzung hatte dieselbe Vorschau, andere Anfrage: keine
        // 422, sondern die nächste freie Nummer — im Dateinamen sichtbar.
        $racing = $this->generate($token, [
            'invoice_number_is_suggestion' => true,
            'customer_name' => 'Zweite Sitzung',
        ]);

        $racing->assertStatus(200);
        $this->assertStringContainsString('R-2026-008', (string) $racing->headers->get('content-disposition'));
        $this->assertSame(2, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 8,
        ]);

        // Retry mit der tatsächlich gedruckten Nummer: kein Verbrauch.
        $this->generate($token, [
            'invoice_number' => 'R-2026-008',
            'customer_name' => 'Zweite Sitzung',
        ])->assertStatus(200);

        $this->assertSame(2, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 8,
        ]);
    }

    public function test_a_suggested_number_taken_by_a_preparation_uses_the_next_free_number(): void
    {
        $token = $this->actingAsSuperAdmin();
        EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-0007',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
        ]);

        $response = $this->generate($token, ['invoice_number_is_suggestion' => true]);

        $response->assertStatus(200);
        $this->assertStringContainsString('R-2026-008', (string) $response->headers->get('content-disposition'));
        $this->assertDatabaseHas('manual_invoice_number_reservations', [
            'brand' => 'rp',
            'invoice_number' => 'R-2026-008',
        ]);
    }

    public function test_a_reserved_number_is_never_suggested_again(): void
    {
        $token = $this->actingAsSuperAdmin();
        ManualInvoiceNumberReservation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-0007',
            'payload_hash' => str_repeat('a', 64),
            'amount_cents' => 100,
            'invoice_date' => '2026-04-14',
        ]);

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/ea/invoice-preparations/next-number?year=2026')
            ->assertOk()
            ->assertJsonPath('invoice_number', 'R-2026-008');
    }

    public function test_the_same_number_in_another_brand_is_independent(): void
    {
        $this->withoutMiddleware(BrandContextMiddleware::class);
        $token = $this->actingAsSuperAdmin();
        $setBrand = static function (string $id): void {
            BrandRegistry::set(new BrandConfig(
                id: $id,
                name: $id,
                theme: 'rp',
                portalName: $id,
                impressumUrl: null,
                logoPath: null,
            ));
        };

        try {
            $setBrand('rp');
            $this->generate($token)->assertStatus(200);

            $setBrand('srp');
            $this->generate($token)->assertStatus(200);

            $this->assertSame(2, ManualInvoiceNumberReservation::count());
            $this->assertDatabaseHas('ea_number_sequences', [
                'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
            ]);
            $this->assertDatabaseHas('ea_number_sequences', [
                'brand' => 'srp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
            ]);

            // Gleiche Marke, gleiche Nummer, abweichende Anfrage: 422.
            $setBrand('srp');
            $this->generate($token, ['customer_name' => 'Anderer Kunde'])
                ->assertStatus(422)
                ->assertJsonPath(
                    'errors.invoice_number.0',
                    'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
                );
        } finally {
            BrandRegistry::set(Brand::B2B);
        }
    }

    public function test_a_number_of_an_invoice_preparation_is_rejected(): void
    {
        $token = $this->actingAsSuperAdmin();
        EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-0007',
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
        ]);

        $this->generate($token)
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );

        $this->assertSame(0, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }

    public function test_a_booked_invoice_number_is_rejected(): void
    {
        $token = $this->actingAsSuperAdmin();
        EaEntry::create([
            'brand' => 'rp', 'year' => 2026, 'month' => 5, 'day' => 4,
            'direction' => 'income', 'kind_type' => 'Honorar', 'category' => 'Honorar',
            'e1a_code' => '9040', 'business_share' => 100,
            'amount_cents' => 11900, 'business_amount_cents' => 11900,
            'receipt_no' => 'R-2026-0007',
            'external_id' => 'invoice-preparation:4711',
        ]);

        $this->generate($token)
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );

        $this->assertSame(0, ManualInvoiceNumberReservation::count());
    }

    public function test_the_closing_preparation_continues_after_a_printed_manual_number(): void
    {
        $token = $this->actingAsSuperAdmin();

        $this->generate($token)->assertStatus(200);

        $preparation = EaInvoicePreparation::create([
            'brand' => 'rp',
            'invoice_number' => null,
            'year' => 2026,
            'month' => 5,
            'day' => 4,
            'amount_cents' => 11900,
        ]);

        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.r', 1);

        $this->assertSame('R-2026-008', EaInvoicePreparation::findOrFail($preparation->id)->invoice_number);
    }

    public function test_a_free_form_number_is_reserved_without_touching_the_r_circle(): void
    {
        $token = $this->actingAsSuperAdmin();

        $this->generate($token, ['invoice_number' => 'RE-4711'])->assertStatus(200);
        $this->generate($token, ['invoice_number' => 'RE-4711', 'customer_name' => 'Anderer Kunde'])
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer RE-4711 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );

        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }
}
