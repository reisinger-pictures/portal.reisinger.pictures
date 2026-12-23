<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Exceptions\ContractBillingRecipientException;
use App\Mail\ContractClosedMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\Role;
use App\Models\User;
use App\Services\ContractCloseService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use ReflectionMethod;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * #510: the invoice recipient is a customer party of the contract. The
 * photographer is never billed; legacy snapshots stay billable only while they
 * do not address the photographer.
 */
final class ContractBillingRecipientTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
    }

    public function test_close_derives_the_recipient_from_the_customer_party(): void
    {
        $customerUser = User::factory()->create(['email' => 'kunde@example.com', 'brand' => Brand::B2B]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'Kunde Firma',
            'company' => 'Kunde GmbH',
            'email' => 'kunde@example.com',
            'street' => 'Kundenstraße 7',
            'zip' => '1010',
            'city' => 'Wien',
            'country' => 'Österreich',
            'uid' => 'ATU99999999',
        ]);
        $contract = $this->pricedContract();
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Kunde Signer',
            'email' => 'kunde@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'customer_id' => $customer->id,
        ]);

        $result = app(ContractCloseService::class)->close($contract);

        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);
        $stored = $contract->fresh()->billing_details;
        $this->assertSame('Kunde Signer', $stored['name']);
        $this->assertSame('kunde@example.com', $stored['email']);
        $this->assertSame('Kunde GmbH', $stored['company']);
        $this->assertSame('Kundenstraße 7', $stored['street']);
        $this->assertSame('1010', $stored['zip']);
        $this->assertSame('Wien', $stored['city']);
        $this->assertSame('Österreich', $stored['country']);
        $this->assertSame('ATU99999999', $stored['uid']);

        $snapshot = InvoiceSnapshot::query()->sole();
        $this->assertSame('Kunde GmbH', $snapshot->customer_details['company']);
        $this->assertSame('kunde@example.com', $snapshot->customer_details['email']);
        $this->assertSame($customerUser->id, Order::query()->sole()->user_id);

        Mail::assertQueued(
            ContractClosedMail::class,
            static fn (ContractClosedMail $mail): bool => $mail->recipientEmail === 'kunde@example.com',
        );
    }

    public function test_close_without_a_customer_party_and_without_billing_is_rejected_with_422(): void
    {
        $contract = $this->pricedContract();
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio',
            'email' => 'studio@example.com',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
        ]);

        $header = $this->authHeaders($this->createSuperAdmin());
        $response = $this->withHeaders($header)
            ->postJson("/api/management/contracts/{$contract->id}/close");

        $response->assertStatus(422);
        $response->assertJsonPath('error', ContractBillingRecipientException::MESSAGE);
        $this->assertDatabaseHas('contracts', ['id' => $contract->id, 'status' => 'active', 'billing_details' => null]);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
        $this->assertDatabaseCount('jobs', 0);
        Mail::assertNothingQueued();
    }

    public function test_close_with_billing_that_addresses_the_photographer_is_rejected(): void
    {
        $photographer = User::factory()->create([
            'name' => 'Studio Peterson',
            'email' => 'studio@example.com',
            'brand' => Brand::B2B,
        ]);

        foreach ([
            ['email' => $photographer->email],
            ['name' => $photographer->name],
        ] as $billing) {
            $contract = $this->pricedContract();
            $contract->update(['billing_details' => $billing + ['street' => 'Fotostraße 1']]);
            ContractSigner::factory()->create([
                'contract_id' => $contract->id,
                'name' => $photographer->name,
                'email' => $photographer->email,
                'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
                'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            ]);

            $response = $this->withHeaders($this->authHeaders($this->createSuperAdmin()))
                ->postJson("/api/management/contracts/{$contract->id}/close");

            $response->assertStatus(422);
            $response->assertJsonPath('error', ContractBillingRecipientException::MESSAGE);
            $this->assertDatabaseHas('contracts', ['id' => $contract->id, 'status' => 'active']);
            $this->assertDatabaseCount('orders', 0);
            $this->assertDatabaseCount('invoice_snapshots', 0);
            Mail::assertNothingQueued();
        }
    }

    public function test_legacy_contract_with_billing_closes_unchanged(): void
    {
        $billing = [
            'name' => 'Alt Kunde',
            'email' => 'alt@example.com',
            'street' => 'Altstraße 1',
            'zip' => '4020',
            'city' => 'Linz',
            'country' => 'Österreich',
        ];
        $contract = $this->pricedContract();
        $contract->update(['billing_details' => $billing]);

        $result = app(ContractCloseService::class)->close($contract);

        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);
        $this->assertSame($billing, $contract->fresh()->billing_details);
        $this->assertSame('alt@example.com', InvoiceSnapshot::query()->sole()->customer_details['email']);
        Mail::assertQueued(
            ContractClosedMail::class,
            static fn (ContractClosedMail $mail): bool => $mail->recipientEmail === 'alt@example.com',
        );
    }

    public function test_the_first_created_customer_party_is_the_recipient(): void
    {
        $contract = $this->pricedContract();
        $first = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Erster Kunde',
            'email' => 'first@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'created_at' => now()->subMinutes(10),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Zweiter Kunde',
            'email' => 'second@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'created_at' => now()->subMinute(),
        ]);

        $result = app(ContractCloseService::class)->close($contract);

        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);
        $this->assertSame($first->getKey(), $contract->fresh()->billingRecipientSigner()?->getKey());
        $this->assertSame('first@example.com', $contract->fresh()->billing_details['email']);
        $this->assertSame('first@example.com', InvoiceSnapshot::query()->sole()->customer_details['email']);
    }

    public function test_an_existing_billing_snapshot_is_never_overwritten_but_the_invoice_uses_the_customer_party(): void
    {
        $legacy = ['name' => 'Alter Empfänger', 'email' => 'alt@example.com', 'street' => 'Altstraße 1'];
        $contract = $this->pricedContract();
        $contract->update(['billing_details' => $legacy]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Neuer Kunde',
            'email' => 'neu@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);

        app(ContractCloseService::class)->close($contract);

        $this->assertSame($legacy, $contract->fresh()->billing_details);
        $snapshot = InvoiceSnapshot::query()->sole();
        $this->assertSame('neu@example.com', $snapshot->customer_details['email']);
        $this->assertSame('Neuer Kunde', $snapshot->customer_details['name']);
    }

    public function test_a_customer_without_email_closes_without_billing_the_photographer(): void
    {
        $photographer = User::factory()->create([
            'email' => 'studio@example.com',
            'brand' => Brand::B2B,
        ]);
        $contract = $this->pricedContract();
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio',
            'email' => $photographer->email,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Kunde Ohne Mail',
            'email' => null,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);

        $result = app(ContractCloseService::class)->close($contract);

        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);
        $stored = $contract->fresh()->billing_details;
        $this->assertSame('Kunde Ohne Mail', $stored['name']);
        $this->assertArrayNotHasKey('email', $stored);

        // The missing address is a visible gap, never a silent fallback to the
        // photographer's account or address.
        $snapshot = InvoiceSnapshot::query()->sole();
        $this->assertArrayNotHasKey('email', $snapshot->customer_details);
        $this->assertNull(Order::query()->sole()->user_id);
    }

    public function test_resolve_billing_user_never_returns_the_photographer(): void
    {
        $photographer = User::factory()->create(['email' => 'studio@example.com', 'brand' => Brand::B2B]);
        $customerUser = User::factory()->create(['email' => 'kunde@example.com', 'brand' => Brand::B2B]);
        $contract = Contract::factory()->create(['brand' => Brand::B2B, 'status' => 'active']);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'email' => $photographer->email,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
        ]);

        $service = app(ContractCloseService::class);
        $resolve = new ReflectionMethod($service, 'resolveBillingUserId');

        $this->assertNull($resolve->invoke($service, $photographer->email, Brand::B2B, $contract));
        $this->assertSame($customerUser->id, $resolve->invoke($service, $customerUser->email, Brand::B2B, $contract));
    }

    private function pricedContract(): Contract
    {
        return Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'billing_details' => null,
            'items' => [[
                'type' => 'item',
                'description' => 'Leistung',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
        ]);
    }

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return $user;
    }

    /** @return array<string, string> */
    private function authHeaders(User $user): array
    {
        return [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ];
    }
}
