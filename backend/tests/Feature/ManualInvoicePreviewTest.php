<?php

declare(strict_types=1);

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\EaInvoicePreparation;
use App\Models\InvoiceSnapshot;
use App\Models\ManualInvoiceNumberReservation;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\Ea\EaInvoiceMarkerService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * RE-16: die PDF-Vorschau ist nebenwirkungsfrei — gleiche Validierung
 * und Preisberechnung wie das Erzeugen, aber keine Reservierung, kein
 * Zählerverbrauch und für Rechnungen kein fiskalischer Marker.
 */
class ManualInvoicePreviewTest extends TestCase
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

    private function preview(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/management/invoices/manual/preview', $this->payload($overrides));
    }

    private function generate(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->postJson('/api/management/invoices/manual', $this->payload($overrides));
    }

    private function streamedBytes(TestResponse $response): string
    {
        ob_start();
        $response->sendContent();

        return (string) ob_get_clean();
    }

    public function test_invoice_preview_renders_pdf_without_reservation_sequence_advance_or_marker(): void
    {
        $token = $this->actingAsSuperAdmin();

        $response = $this->preview($token);

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');
        $this->assertStringContainsString('Vorschau-R-2026-0007.pdf', (string) $response->headers->get('content-disposition'));

        $content = $this->streamedBytes($response);
        $this->assertStringStartsWith('%PDF-', $content);
        $this->assertStringNotContainsString('%EAINVOICE:', $content);
        $this->assertNull(app(EaInvoiceMarkerService::class)->extract($content));

        $this->assertSame(0, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->assertSame(0, InvoiceSnapshot::count());

        // Die Vorschau verbraucht nichts: das Erzeugen reserviert danach
        // dieselbe Nummer weiterhin einmalig.
        $this->generate($token)->assertOk();
        $this->assertSame(1, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
        ]);
    }

    public function test_preview_of_a_taken_manually_typed_number_gets_422_without_reservation(): void
    {
        $token = $this->actingAsSuperAdmin();
        ManualInvoiceNumberReservation::create([
            'brand' => 'rp',
            'invoice_number' => 'R-2026-0007',
            'payload_hash' => str_repeat('a', 64),
            'amount_cents' => 100,
            'invoice_date' => '2026-04-14',
        ]);

        $this->preview($token)
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );

        $this->assertSame(1, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }

    public function test_preview_of_a_number_taken_by_a_preparation_gets_422(): void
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

        $this->preview($token)
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );

        $this->assertSame(0, ManualInvoiceNumberReservation::count());
    }

    public function test_suggested_number_renders_as_is_in_preview_without_renumbering_or_reservation(): void
    {
        $token = $this->actingAsSuperAdmin();

        // Erste Erzeugung belegt die Vorschau-Nummer R-2026-0007.
        $this->generate($token, ['invoice_number_is_suggestion' => true])->assertOk();

        // Zweite Sitzung mit derselben Vorschau: die Vorschau rendert die
        // Nummer unverändert (keine Umnummerierung, kein Verbrauch) —
        // die Erzeugung würde erst dort auf die nächste freie Nummer gehen.
        $response = $this->preview($token, ['invoice_number_is_suggestion' => true, 'customer_name' => 'Zweite Sitzung']);

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');
        $this->assertStringContainsString('Vorschau-R-2026-0007.pdf', (string) $response->headers->get('content-disposition'));
        $this->assertSame(1, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
        ]);
    }

    public function test_offer_preview_keeps_the_offer_payload_and_stays_stateless(): void
    {
        $token = $this->actingAsSuperAdmin();

        $response = $this->preview($token, [
            'type' => 'offer',
            'invoice_number' => 'A-2026-0007',
        ]);

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');
        $content = $this->streamedBytes($response);

        $this->assertStringStartsWith('%PDF-', $content);
        $this->assertStringContainsString('%OFFER_JWT:', $content);
        $this->assertStringNotContainsString('%EAINVOICE:', $content);
        $this->assertSame(0, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
    }

    public function test_preview_of_an_identical_retry_stays_printable_without_a_second_reservation(): void
    {
        $token = $this->actingAsSuperAdmin();

        // Erzeugen belegt die Nummer; die Vorschau desselben Payloads findet
        // dieselbe Reservierung per Payload-Hash und bleibt druckbar.
        $this->generate($token)->assertOk();
        $this->assertSame(1, ManualInvoiceNumberReservation::count());

        $response = $this->preview($token);

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');
        $this->assertStringStartsWith('%PDF-', $this->streamedBytes($response));
        $this->assertSame(1, ManualInvoiceNumberReservation::count());
        $this->assertDatabaseHas('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026, 'current_value' => 7,
        ]);
        // Manuelle Dokumente persistieren keinen Snapshot (weder Erzeugen
        // noch Vorschau); der Beweis „keine zweite Reservierung“ läuft
        // über Reservierungs-Count und unveränderten Zähler.
        $this->assertSame(0, InvoiceSnapshot::count());

        // Ein abweichender Payload mit derselben manuell getippten Nummer
        // ist kein Retry und wird auch in der Vorschau abgewiesen.
        $this->preview($token, ['customer_name' => 'Andere Sitzung'])
            ->assertStatus(422)
            ->assertJsonPath(
                'errors.invoice_number.0',
                'Die Rechnungsnummer R-2026-0007 ist bereits vergeben. Bitte eine andere Nummer verwenden.',
            );
    }

    public function test_regular_user_cannot_preview_a_manual_document(): void
    {
        $user = User::factory()->create();
        $token = AuthTokenFactory::forUser($user);

        $this->preview($token)->assertForbidden();

        $this->assertSame(0, ManualInvoiceNumberReservation::count());
        $this->assertSame(0, InvoiceSnapshot::count());
    }
}
