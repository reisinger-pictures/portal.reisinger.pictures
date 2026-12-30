<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Services\Contract\ContractPartiesService;
use App\Services\ContractCloseService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

class ContractPartiesTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_live_party_block_uses_only_signer_fields_and_never_looks_up_crm_data(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'company' => 'CRM GmbH',
            'street' => 'CRM-Straße 1',
            'zip' => '1010',
            'city' => 'Wien',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Kunde aus Signer',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'customer_id' => $customer->getKey(),
            'company' => null,
            'street' => null,
        ]);

        $service = app(ContractPartiesService::class);
        $this->assertSame([
            ['kind' => 'customer', 'name' => 'Kunde aus Signer'],
        ], $service->forPayload($contract->fresh()));

        $customer->forceFill(['company' => 'Später geändert GmbH'])->save();
        $this->assertSame([
            ['kind' => 'customer', 'name' => 'Kunde aus Signer'],
        ], $service->forPayload($contract->fresh()));
    }

    public function test_live_parties_put_all_photographers_first_then_customers_in_creation_order(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Erster Kunde',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'company' => 'Erste GmbH',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Fotografin',
            'email' => 'private@example.test',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'company' => 'Nicht rendern GmbH',
            'street' => 'Private Straße 9',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Join-Kunde',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
        ]);

        $parties = app(ContractPartiesService::class)->forPayload($contract->fresh());

        $this->assertSame(['Fotografin', 'Erster Kunde', 'Join-Kunde'], array_column($parties, 'name'));
        $this->assertSame(['photographer', 'customer', 'customer'], array_column($parties, 'kind'));
        $this->assertArrayNotHasKey('company', $parties[0]);
        $this->assertArrayNotHasKey('street', $parties[0]);
        $this->assertArrayNotHasKey('email', $parties[0]);
        $this->assertSame('Erste GmbH', $parties[1]['company']);
        $this->assertArrayNotHasKey('company', $parties[2]);
    }

    public function test_an_empty_frozen_snapshot_wins_over_later_live_signer_rows(): void
    {
        $contract = Contract::factory()->create([
            'brand' => Brand::B2B,
            'status' => 'closed',
            'parties_snapshot' => [],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Später hinzugefügt',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
        ]);

        $this->assertSame([], app(ContractPartiesService::class)->forRendering($contract->fresh()));
    }

    public function test_active_contract_ignores_a_stale_snapshot_from_an_earlier_close(): void
    {
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'parties_snapshot' => [],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Live-Kunde',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'street' => 'Neue Teststraße 8',
        ]);

        $parties = app(ContractPartiesService::class)->forRendering($contract->fresh());
        $this->assertSame('Live-Kunde', $parties[0]['name']);
        $this->assertSame('Neue Teststraße 8', $parties[0]['street']);
    }

    public function test_close_freezes_ordered_signer_owned_parties_against_later_crm_changes(): void
    {
        Mail::fake();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'billing_details' => null,
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'CRM Kundenname',
            'email' => 'kunde@example.test',
            'company' => 'Stand bei Einladung GmbH',
            'street' => 'Alte Straße 7',
            'zip' => '4020',
            'city' => 'Linz',
            'country' => 'Österreich',
            'uid' => 'ATU98765432',
        ]);
        // The customer is deliberately created before the photographer: the
        // parties block still puts photographers first.
        $customerSigner = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Kunde im Vertrag',
            'email' => 'kunde@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'customer_id' => $customer->getKey(),
            'company' => 'Stand bei Einladung GmbH',
            'street' => 'Alte Straße 7',
            'zip' => '4020',
            'city' => 'Linz',
            'country' => 'Österreich',
            'uid' => 'ATU98765432',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Fotografin im Vertrag',
            'email' => 'privat-fotografin@example.test',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
        ]);

        $result = app(ContractCloseService::class)->close($contract);
        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);

        $frozen = $contract->fresh()->parties_snapshot;
        $this->assertSame(['photographer', 'customer'], array_column($frozen, 'kind'));
        $this->assertSame('Fotografin im Vertrag', $frozen[0]['name']);
        $this->assertArrayNotHasKey('street', $frozen[0]);
        $this->assertArrayNotHasKey('email', $frozen[0]);
        $this->assertSame('Stand bei Einladung GmbH', $frozen[1]['company']);
        $this->assertSame('Alte Straße 7', $frozen[1]['street']);

        $customer->forceFill([
            'company' => 'Spätere Änderung GmbH',
            'street' => 'Neue Straße 8',
        ])->save();
        $customerSigner->forceFill([
            'company' => 'Nachträglich geänderte Firma GmbH',
            'street' => 'Geänderte Vertragsstraße 10',
        ])->save();

        $this->assertSame($frozen, app(ContractPartiesService::class)->forRendering($contract->fresh()));
    }

    public function test_v117_backfills_same_brand_signers_and_only_snapshots_closed_contracts(): void
    {
        $closed = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'billing_details' => [
                'name' => 'Eingefrorener Kundenname',
                'company' => 'Eingefrorene Billing GmbH',
                'street' => 'Billingstraße 2',
            ],
            'parties_snapshot' => null,
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'CRM Name',
            'email' => 'migration@example.test',
            'company' => 'CRM GmbH',
            'street' => 'CRM-Straße 3',
            'zip' => '8010',
            'city' => 'Graz',
            'country' => 'Österreich',
            'uid' => 'ATU11111111',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $closed->getKey(),
            'name' => 'Kunde Signer',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'customer_id' => $customer->getKey(),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $closed->getKey(),
            'name' => 'Fotograf Signer',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
        ]);

        $active = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $activeSigner = ContractSigner::factory()->create([
            'contract_id' => $active->getKey(),
            'name' => 'Aktiver Kunde',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'customer_id' => $customer->getKey(),
        ]);
        $foreignCustomer = Customer::factory()->create([
            'brand' => 'test-brand',
            'company' => 'Nicht übernehmen GmbH',
            'street' => 'Fremde Straße 9',
        ]);
        $foreignSigner = ContractSigner::factory()->create([
            'contract_id' => $active->getKey(),
            'name' => 'Fremder Kunde',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'customer_id' => $foreignCustomer->getKey(),
        ]);

        $migration = require database_path('migrations/V117__add_contract_signer_party_details.php');
        $migration->up();

        $snapshot = $closed->fresh()->parties_snapshot;
        $this->assertSame(['photographer', 'customer'], array_column($snapshot, 'kind'));
        $this->assertSame('Eingefrorener Kundenname', $snapshot[1]['name']);
        $this->assertSame('Eingefrorene Billing GmbH', $snapshot[1]['company']);
        $this->assertSame('Billingstraße 2', $snapshot[1]['street']);
        $this->assertSame('CRM GmbH', $activeSigner->fresh()->company);
        $this->assertNull($foreignSigner->fresh()->company);
        $this->assertNull($foreignSigner->fresh()->street);
        $this->assertNull($active->fresh()->parties_snapshot);
    }
}
