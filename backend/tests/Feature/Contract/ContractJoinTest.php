<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractClosedMail;
use App\Mail\ContractSignatureConfirmationMail;
use App\Mail\ContractSignerInvitationMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Services\ContractAuditService;
use App\Services\ContractClosedMailDispatcher;
use App\Services\ContractCloseService;
use App\Services\ContractSignatureConfirmationDispatcher;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use RuntimeException;
use Tests\TestCase;

class ContractJoinTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    public function test_check_active_contract_via_join_token(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'test-join-token',
            'available_roles' => ['Model', 'Fotograf'],
            'brand' => Brand::B2B,
        ]);

        $response = $this->getJson('/api/contracts/join/test-join-token');
        $response->assertStatus(200);
        $this->assertPrivateNoStore($response);
        $response->assertJson([
            'available_roles' => ['Model', 'Fotograf'],
            'status' => 'active',
        ]);
    }

    public function test_404_for_invalid_token(): void
    {
        $response = $this->getJson('/api/contracts/join/nonexistent');
        $response->assertStatus(404);
        $this->assertPrivateNoStore($response);
    }

    public function test_410_for_closed_contract(): void
    {
        Contract::factory()->create([
            'status' => 'closed',
            'join_token' => 'closed-token',
            'brand' => Brand::B2B,
        ]);

        $response = $this->getJson('/api/contracts/join/closed-token');
        $response->assertStatus(410);
        $this->assertPrivateNoStore($response);
    }

    public function test_410_for_contract_after_closes_at_on_check(): void
    {
        Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'closed-at-check',
            'closes_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);

        $response = $this->getJson('/api/contracts/join/closed-at-check');

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
        $this->assertPrivateNoStore($response);
    }

    public function test_410_for_contract_after_closes_at_on_join(): void
    {
        Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'closed-at-join',
            'closes_at' => now()->subMinute(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/closed-at-join', [
            'name' => 'Test',
            'email' => 'test@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
    }

    public function test_join_contract_queues_the_personal_link_and_does_not_return_its_token(): void
    {
        Mail::fake();

        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'joinme',
            'available_roles' => ['Model', 'Fotograf'],
            'allow_multiple_roles_per_signer' => false,
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/joinme', [
            'name' => 'Anna Test',
            'email' => 'anna@example.com',
        ]);

        $response->assertStatus(201);
        $this->assertPrivateNoStore($response);
        $response->assertExactJson([
            'success' => true,
            'name' => 'Anna Test',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $this->assertArrayNotHasKey('personal_token', $response->json());
        $response->assertJsonPath('roles', [ContractSigner::CUSTOMER_ROLE]);
        $this->assertDatabaseHas('contract_signers', [
            'contract_id' => $contract->id,
            'name' => 'Anna Test',
            'email' => 'anna@example.com',
            'status' => 'joined',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        Mail::assertQueued(ContractSignerInvitationMail::class, 1);
        Mail::assertQueued(
            ContractSignerInvitationMail::class,
            static fn (ContractSignerInvitationMail $mail): bool => $mail->hasTo('anna@example.com'),
        );
    }

    public function test_standard_join_accepts_optional_party_details_without_returning_a_token(): void
    {
        Mail::fake();
        $contract = Contract::factory()->active()->create([
            'join_token' => 'join-with-details',
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/join-with-details', [
            'name' => 'Mara Beispiel',
            'email' => 'mara@example.test',
            'company' => 'Beispiel GmbH',
            'street' => 'Ring 2',
            'zip' => '4020',
            'city' => 'Linz',
            'country' => 'Österreich',
            'uid' => 'ATU98765432',
        ]);

        $response->assertCreated();
        $this->assertArrayNotHasKey('personal_token', $response->json());
        $this->assertArrayNotHasKey('company', $response->json());
        $this->assertArrayNotHasKey('street', $response->json());
        $this->assertDatabaseHas('contract_signers', [
            'contract_id' => $contract->getKey(),
            'name' => 'Mara Beispiel',
            'company' => 'Beispiel GmbH',
            'street' => 'Ring 2',
            'zip' => '4020',
            'city' => 'Linz',
            'country' => 'Österreich',
            'uid' => 'ATU98765432',
        ]);

        $result = app(ContractCloseService::class)->close($contract);
        $this->assertSame(ContractCloseService::RESULT_CLOSED, $result['status']);
        $snapshot = $contract->fresh()->parties_snapshot;
        $this->assertSame('Ring 2', $snapshot[0]['street']);
        $this->assertSame('Beispiel GmbH', $snapshot[0]['company']);
    }

    public function test_sign_page_payload_only_exposes_a_match_boolean_and_signer_owned_party_data(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $foreignCustomer = Customer::factory()->create([
            'brand' => 'test-brand',
            'email' => 'match@example.test',
            'company' => 'Foreign Private GmbH',
            'street' => 'Foreign Street 9',
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Match Person',
            'email' => 'match@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'personal_token' => 'party-data-cross-brand',
        ]);

        $response = $this->getJson('/api/contracts/sign/'.$signer->personal_token)
            ->assertOk()
            ->assertJsonPath('existing_customer_match', false)
            ->assertJsonPath('party_data.company', null)
            ->assertJsonPath('party_data.street', null);

        $this->assertStringNotContainsString('Foreign Private GmbH', $response->getContent());
        $this->assertStringNotContainsString('Foreign Street 9', $response->getContent());
    }

    public function test_party_data_endpoint_adopts_a_same_brand_match_without_returning_unrequested_crm_data_first(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'adopt@example.test',
            'company' => 'Adopt GmbH',
            'street' => 'Adoptstraße 3',
            'zip' => '8010',
            'city' => 'Graz',
            'country' => 'Österreich',
            'uid' => 'ATU55555555',
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Adopt Person',
            'email' => 'adopt@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'personal_token' => 'party-data-adopt',
        ]);

        $this->getJson('/api/contracts/sign/'.$signer->personal_token)
            ->assertOk()
            ->assertJsonPath('existing_customer_match', true)
            ->assertJsonPath('party_data.company', null)
            ->assertJsonMissingPath('party_data.email');

        $response = $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
            'adopt_existing' => true,
        ]);
        $response->assertOk()
            ->assertJsonPath('party_data.company', 'Adopt GmbH')
            ->assertJsonPath('party_data.street', 'Adoptstraße 3')
            ->assertJsonPath('party_data.uid', 'ATU55555555')
            ->assertJsonPath('parties.0.company', 'Adopt GmbH');
        $this->assertSame($customer->getKey(), $signer->fresh()->customer_id);
        $this->assertSame('Adopt GmbH', $signer->fresh()->company);
    }

    public function test_party_data_endpoint_saves_manual_fields_without_linking_a_customer(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Manual Person',
            'email' => 'manual@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'personal_token' => 'party-data-manual',
        ]);

        $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
            'company' => 'Manuell GmbH',
            'street' => 'Handweg 4',
            'zip' => '6020',
            'city' => 'Innsbruck',
            'country' => 'Österreich',
            'uid' => null,
        ])->assertOk()
            ->assertJsonPath('party_data.company', 'Manuell GmbH')
            ->assertJsonPath('party_data.street', 'Handweg 4')
            ->assertJsonPath('parties.0.street', 'Handweg 4');

        $this->assertSame('Manuell GmbH', $signer->fresh()->company);
        $this->assertNull($signer->fresh()->customer_id);
    }

    public function test_party_data_endpoint_refuses_changes_after_signature(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'signed',
            'signed_at' => now(),
            'personal_token' => 'party-data-signed',
        ]);

        $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
            'street' => 'Not allowed',
        ])->assertForbidden();

        $this->assertNull($signer->fresh()->street);
    }

    public function test_party_data_endpoint_refuses_photographer_party_updates(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'personal_token' => 'party-data-photographer',
        ]);

        $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
            'company' => 'Nicht übernehmen',
        ])->assertForbidden();

        $this->assertNull($signer->fresh()->company);
    }

    public function test_failed_crm_adoption_does_not_clear_existing_party_data(): void
    {
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'email' => 'already-entered@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'company' => 'Bereits eingetragen GmbH',
            'personal_token' => 'party-data-adopt-missing',
        ]);

        $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
            'adopt_existing' => true,
        ])->assertConflict();

        $this->assertSame('Bereits eingetragen GmbH', $signer->fresh()->company);
    }

    public function test_any_partially_stored_party_field_prevents_crm_adoption(): void
    {
        Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'partial@example.test',
            'company' => 'Adopt GmbH',
            'street' => 'Adoptstraße 3',
            'zip' => '8010',
            'city' => 'Graz',
            'country' => 'Österreich',
            'uid' => 'ATU55555555',
        ]);

        $partialValues = [
            'company' => 'Partial GmbH',
            'street' => 'Partialstraße 1',
            'zip' => '1010',
            'city' => 'Wien',
            'country' => 'Deutschland',
            'uid' => 'ATU12345678',
        ];

        foreach ($partialValues as $field => $value) {
            $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
            $attributes = [
                'contract_id' => $contract->getKey(),
                'name' => 'Partial Person',
                'email' => 'partial@example.test',
                'party_kind' => ContractSigner::PARTY_CUSTOMER,
                'status' => 'joined',
                'personal_token' => 'party-data-partial-'.$field,
                'company' => null,
                'street' => null,
                'zip' => null,
                'city' => null,
                'country' => null,
                'uid' => null,
            ];
            $attributes[$field] = $value;
            $signer = ContractSigner::factory()->create($attributes);

            $this->getJson('/api/contracts/sign/'.$signer->personal_token)
                ->assertOk()
                ->assertJsonPath('existing_customer_match', false)
                ->assertJsonPath('party_data.'.$field, $value);

            $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
                'adopt_existing' => true,
            ])->assertConflict();

            $fresh = $signer->fresh();
            $this->assertSame($value, $fresh->{$field});
            $this->assertNull($fresh->customer_id);
            foreach (array_keys($partialValues) as $otherField) {
                if ($otherField !== $field) {
                    $this->assertNull($fresh->{$otherField});
                }
            }
        }
    }

    public function test_party_data_endpoint_returns_410_and_keeps_unsigned_signer_unchanged_on_closed_or_cancelled_contract(): void
    {
        foreach (['closed', 'cancelled'] as $status) {
            $contract = Contract::factory()->create([
                'status' => $status,
                'brand' => Brand::B2B,
            ]);
            $signer = ContractSigner::factory()->create([
                'contract_id' => $contract->getKey(),
                'party_kind' => ContractSigner::PARTY_CUSTOMER,
                'status' => 'joined',
                'signed_at' => null,
                'personal_token' => 'party-data-'.$status,
            ]);

            $this->postJson('/api/contracts/sign/'.$signer->personal_token.'/party-data', [
                'company' => 'Should Not Persist GmbH',
                'street' => 'Should Not Persist 1',
            ])->assertStatus(410)
                ->assertJsonPath('error', 'Dieser Vertrag nimmt keine Unterschriften mehr an');

            $fresh = $signer->fresh();
            $this->assertSame('joined', $fresh->status);
            $this->assertNull($fresh->company);
            $this->assertNull($fresh->street);
            $this->assertNull($fresh->customer_id);
        }
    }

    public function test_join_binds_signing_access_to_the_submitted_mailbox(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'third-party-join',
            'available_roles' => ['Model'],
            'allow_multiple_roles_per_signer' => false,
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/third-party-join', [
            'name' => 'Not The Counterparty',
            'email' => 'counterparty@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(201);
        $response->assertJson([
            'success' => true,
            'name' => 'Not The Counterparty',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $this->assertArrayNotHasKey('personal_token', $response->json());
        $this->assertDatabaseHas('contract_signers', [
            'contract_id' => $contract->id,
            'email' => 'counterparty@example.com',
            'status' => 'joined',
        ]);

        $token = ContractSigner::query()
            ->where('contract_id', $contract->id)
            ->where('email', 'counterparty@example.com')
            ->value('personal_token');
        $this->assertIsString($token);

        // The personal signing credential is usable through its mailed link.
        $response = $this->getJson('/api/contracts/sign/'.$token)->assertOk();
        $this->assertPrivateNoStore($response);
    }

    /**
     * P0-B7 boundary: a join response never carries a personal token. A new
     * signer gets a separately mailed credential, while a collision must not
     * reveal any part of an existing signer's identity or credential.
     */
    public function test_standard_join_never_returns_a_pre_existing_signers_personal_token(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'token-binding',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Existing Signer',
            'email' => 'existing@example.com',
            'personal_token' => 'pre-existing-direct-token',
            'status' => 'joined',
        ]);

        // A distinct, not-yet-joined identity is created without returning its
        // personal token in the public join response.
        $new = $this->postJson('/api/contracts/join/token-binding', [
            'name' => 'Newcomer',
            'email' => 'newcomer@example.com',
            'roles' => ['Model'],
        ]);
        $new->assertCreated();
        $this->assertArrayNotHasKey('personal_token', $new->json());
        $this->assertStringNotContainsString('pre-existing-direct-token', $new->getContent());
        $newSigner = ContractSigner::query()
            ->where('contract_id', $contract->id)
            ->where('email', 'newcomer@example.com')
            ->sole();
        $this->assertNotSame('pre-existing-direct-token', $newSigner->personal_token);
        $this->getJson('/api/contracts/sign/'.$newSigner->personal_token)
            ->assertOk()
            ->assertJsonPath('signer.email', 'newcomer@example.com');

        // Colliding with the existing canonical identity fails closed and
        // discloses neither the token nor the name/roles of that signer.
        $collision = $this->postJson('/api/contracts/join/token-binding', [
            'name' => 'Impostor',
            'email' => '  EXISTING@EXAMPLE.COM  ',
            'roles' => ['Model'],
        ]);
        $collision->assertStatus(409);
        $this->assertPrivateNoStore($collision);
        $collision->assertExactJson(['error' => ContractSigner::DUPLICATE_JOIN_ERROR]);
        $this->assertStringNotContainsString('pre-existing-direct-token', $collision->getContent());
        $this->assertStringNotContainsString('Existing Signer', $collision->getContent());
        $collision->assertJsonMissingPath('personal_token');

        // The pre-existing token still resolves to the original signer.
        $this->getJson('/api/contracts/sign/pre-existing-direct-token')
            ->assertOk()
            ->assertJsonPath('signer.email', 'existing@example.com');
    }

    public function test_template_join_never_returns_a_pre_existing_signers_personal_token(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'tpl-token-binding',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'name' => 'Existing Template Signer',
            'email' => 'existing-template@example.com',
            'personal_token' => 'pre-existing-template-token',
            'status' => 'joined',
        ]);

        // The template scope collision fails closed without a token or any
        // other part of the pre-existing signer.
        $collision = $this->postJson('/api/contracts/join/tpl-token-binding', [
            'name' => 'Impostor',
            'email' => '  EXISTING-TEMPLATE@EXAMPLE.COM  ',
            'roles' => ['Model'],
        ]);

        $collision->assertStatus(409);
        $collision->assertExactJson(['error' => ContractSigner::DUPLICATE_JOIN_ERROR]);
        $this->assertStringNotContainsString('pre-existing-template-token', $collision->getContent());
        $this->assertStringNotContainsString('Existing Template Signer', $collision->getContent());
        $collision->assertJsonMissingPath('personal_token');

        // No second instance or signer was created by the rejected join.
        $this->assertDatabaseCount('contracts', 2);
        $this->assertDatabaseCount('contract_signers', 1);
    }

    public function test_multiple_legacy_roles_are_ignored_and_the_party_is_kunde(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'multi-roles',
            'available_roles' => ['Model', 'Fotograf'],
            'allow_multiple_roles_per_signer' => false,
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/multi-roles', [
            'name' => 'Test',
            'email' => 'test@test.com',
            'roles' => ['Model', 'Fotograf'],
        ]);

        $response->assertCreated()
            ->assertJsonPath('roles', [ContractSigner::CUSTOMER_ROLE]);
        $signer = ContractSigner::query()->where('contract_id', $contract->id)->firstOrFail();
        $this->assertSame([ContractSigner::CUSTOMER_ROLE], $signer->roles);
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
    }

    public function test_audit_log_written_on_join(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'auditme',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $this->postJson('/api/contracts/join/auditme', [
            'name' => 'Audit Person',
            'email' => 'audit@example.com',
            'roles' => ['Model'],
        ]);

        $this->assertDatabaseHas('contract_audit_logs', [
            'action' => 'opened',
            'contract_id' => $contract->id,
        ]);
    }

    public function test_unknown_legacy_roles_are_ignored(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'badrole',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/badrole', [
            'name' => 'Test',
            'email' => 'test@test.com',
            'roles' => ['Hacker'],
        ]);

        $response->assertCreated()
            ->assertJsonPath('roles', [ContractSigner::CUSTOMER_ROLE]);
        $this->assertSame(
            ContractSigner::PARTY_CUSTOMER,
            ContractSigner::query()->where('contract_id', $contract->id)->firstOrFail()->party_kind,
        );
    }

    public function test_join_without_roles_succeeds(): void
    {
        // #508: joining no longer needs a role. A contract with an empty
        // legacy role list stays joinable, and the party gets the fixed
        // customer role.
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'no-roles-offered',
            'available_roles' => [],
            'brand' => Brand::B2B,
        ]);

        $this->getJson('/api/contracts/join/no-roles-offered')
            ->assertOk()
            ->assertJsonPath('available_roles', []);

        $response = $this->postJson('/api/contracts/join/no-roles-offered', [
            'name' => 'Test',
            'email' => 'test@test.com',
        ]);

        $response->assertCreated()
            ->assertJsonPath('roles', [ContractSigner::CUSTOMER_ROLE]);
        $signer = ContractSigner::query()->where('contract_id', $contract->id)->firstOrFail();
        $this->assertSame([ContractSigner::CUSTOMER_ROLE], $signer->roles);
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
        $this->assertNull($signer->customer_id);
    }

    public function test_legacy_stored_roles_stay_visible_and_unchanged(): void
    {
        // #508: legacy role values remain readable; a new join never rewrites
        // the contract role list or an existing signer's stored roles.
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'legacy-roles',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        $legacySigner = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Legacy Party',
            'email' => 'legacy@example.com',
            'roles' => ['Model'],
            'personal_token' => 'legacy-personal-token',
        ]);

        $this->postJson('/api/contracts/join/legacy-roles', [
            'name' => 'New Party',
            'email' => 'new@example.com',
        ])->assertCreated();

        $this->assertSame(['Model'], $contract->fresh()->available_roles);
        $this->assertSame(['Model'], $legacySigner->fresh()->roles);
        $this->getJson('/api/contracts/sign/legacy-personal-token')
            ->assertOk()
            ->assertJsonPath('signer.roles', ['Model']);
    }

    public function test_view_contract_content(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'terms_html' => '<p>Terms</p>',
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'personal-abc',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/personal-abc');
        $response->assertStatus(200);
        $response->assertJsonStructure(['contract', 'signer']);
        $response->assertJsonPath('contract.terms_html', '<p>Terms</p>');
    }

    public function test_view_contract_content_returns_authoritative_total_for_ordered_discounts(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [
                ['type' => 'item', 'description' => 'Fotoshooting', 'notes' => '', 'qty' => 2, 'price' => 5000],
            ],
            'discounts' => [
                ['type' => 'discount_percent', 'description' => '10% Rabatt', 'notes' => '', 'price' => 1000],
                ['type' => 'discount_fixed', 'description' => 'Bonus', 'notes' => '', 'price' => 500],
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'discounted-contract',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/discounted-contract');

        $response->assertOk();
        $response->assertJsonPath('contract.discounts.0.price', 1000);
        // 10000 - round(10000 × 1000 / 10000) = 9000; 9000 - 500 = 8500
        $response->assertJsonPath('contract.total', 8500);
    }

    public function test_view_contract_content_normalizes_legacy_mixed_snapshot_before_total(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [
                ['type' => 'item', 'description' => 'Fotoshooting', 'notes' => '', 'qty' => 1, 'price' => 10000],
                ['type' => 'discount_percent', 'description' => '10% Rabatt', 'notes' => '', 'price' => 1000],
            ],
            'discounts' => [
                ['type' => 'discount_fixed', 'description' => 'Bonus', 'notes' => '', 'price' => 500],
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'legacy-mixed-contract',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/legacy-mixed-contract');

        $response->assertOk();
        $response->assertJsonPath('contract.items.0.type', 'item');
        $response->assertJsonCount(1, 'contract.items');
        $response->assertJsonPath('contract.discounts.0.type', 'discount_percent');
        $response->assertJsonPath('contract.discounts.1.type', 'discount_fixed');
        // Legacy source order is retained: 10000 - 10% = 9000, then -500.
        $response->assertJsonPath('contract.total', 8500);
    }

    public function test_heartbeat_logs_audit(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'hb-token',
            'status' => 'joined',
        ]);

        $this->getJson('/api/contracts/sign/hb-token');

        $this->assertDatabaseHas('contract_audit_logs', [
            'action' => 'heartbeat',
            'contract_signer_id' => $signer->id,
        ]);
    }

    public function test_sign_contract(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'sign-here',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/sign-here', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(200);
        $this->assertPrivateNoStore($response);
        $response->assertJson(['success' => true]);
        $this->assertDatabaseHas('contract_signers', [
            'personal_token' => 'sign-here',
            'status' => 'signed',
        ]);
    }

    public function test_consumer_contract_sign_without_declaration_succeeds_and_records_the_absence(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'contract_number' => '2026-1234',
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
            'is_consumer_contract' => true,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'consumer-missing-declaration',
            'status' => 'joined',
        ]);

        // The read payload exposes the contract reference, the classification
        // and the two canonical declarations for display only (V108).
        $this->getJson('/api/contracts/sign/consumer-missing-declaration')
            ->assertOk()
            ->assertJsonPath('contract.contract_number', '2026-1234')
            ->assertJsonPath('contract.is_consumer_contract', true)
            ->assertJsonPath('contract.legal_classification', ContractLegalClassification::CONSUMER_DISTANCE)
            ->assertJsonPath('contract.withdrawal.available', true)
            ->assertJsonPath(
                'contract.early_performance_text',
                ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT,
            );

        // Neither declaration is a precondition: the withdrawal right exists
        // regardless, so signing without them must succeed (§ 12 FAGG).
        $response = $this->postJson('/api/contracts/sign/consumer-missing-declaration', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(200);
        $response->assertJson(['success' => true]);
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->id,
            'status' => 'signed',
        ]);

        $log = ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'signed')
            ->sole();
        $this->assertFalse($log->details['early_performance']['requested']);
        $this->assertFalse($log->details['early_performance']['acknowledged']);
        // A declaration that was not given stores no declaration text.
        $this->assertArrayNotHasKey('request_text', $log->details['early_performance']);
        $this->assertArrayNotHasKey('acknowledgement_text', $log->details['early_performance']);
        $this->assertArrayNotHasKey('text', $log->details['early_performance']);

        Mail::assertQueued(ContractSignatureConfirmationMail::class, function (ContractSignatureConfirmationMail $mail) use ($signer): bool {
            $this->assertSame($signer->id, $mail->signer->id);
            $built = $mail->build();
            $body = $built->viewData['customBody'];
            $this->assertStringContainsString('Verlangen zum vorzeitigen Leistungsbeginn: Nein', $body);
            $this->assertStringContainsString('Kenntnisnahme vom Erlöschen des Rücktrittsrechts: Nein', $body);
            $this->assertStringNotContainsString(ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT, $body);
            $this->assertStringNotContainsString(ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT, $body);

            return true;
        });
    }

    public function test_consumer_without_withdrawal_right_still_gets_a_durable_confirmation(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'legal_classification' => ContractLegalClassification::CONSUMER_NO_WITHDRAWAL,
            'is_consumer_contract' => true,
            'withdrawal_exclusion_basis' => ContractLegalClassification::EXCLUSION_LEISURE_FIXED_DATE,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'consumer-no-withdrawal',
            'status' => 'joined',
        ]);

        $this->getJson('/api/contracts/sign/consumer-no-withdrawal')
            ->assertOk()
            ->assertJsonPath('contract.contract_number', $contract->getKey())
            ->assertJsonPath('contract.is_consumer_contract', true)
            ->assertJsonPath('contract.legal_classification', ContractLegalClassification::CONSUMER_NO_WITHDRAWAL)
            ->assertJsonPath('contract.withdrawal.available', false)
            ->assertJsonMissingPath('contract.early_performance');

        $this->postJson('/api/contracts/sign/consumer-no-withdrawal', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();

        Mail::assertQueued(ContractSignatureConfirmationMail::class, function (ContractSignatureConfirmationMail $mail) use ($signer): bool {
            $this->assertSame($signer->id, $mail->signer->id);
            $body = $mail->build()->viewData['customBody'];
            $this->assertStringContainsString('im Anhang erhalten Sie Ihren Vertrag.', $body);
            $this->assertStringContainsString('Bitte bewahren Sie dieses Dokument sorgfältig auf.', $body);
            $this->assertStringNotContainsString('Rücktrittsinformationen', $body);
            $this->assertStringNotContainsString('vorzeitigen Leistungsbeginn', $body);
            $this->assertStringNotContainsString('Rücktrittsfrist', $body);

            return true;
        });
    }

    public function test_consumer_contract_sign_with_early_performance_requested_stores_audit_details(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'consumer-declaration',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/consumer-declaration', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
            'early_performance_requested' => true,
            'early_performance_acknowledged' => true,
        ]);

        $response->assertStatus(200);
        $response->assertJson(['success' => true]);
        $this->assertDatabaseHas('contract_signers', [
            'personal_token' => 'consumer-declaration',
            'status' => 'signed',
        ]);

        $log = ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'signed')
            ->sole();
        $this->assertTrue($log->details['early_performance']['requested']);
        $this->assertTrue($log->details['early_performance']['acknowledged']);
        $this->assertSame(
            'Ich verlange ausdrücklich, dass der Fotograf bereits vor Ablauf der gesetzlichen Rücktrittsfrist mit der vereinbarten Leistung beginnt.',
            $log->details['early_performance']['request_text'],
        );
        $this->assertSame(
            'Ich nehme zur Kenntnis, dass mein gesetzliches Rücktrittsrecht bei vollständiger Erbringung der vereinbarten Leistung unter den gesetzlichen Voraussetzungen erlischt.',
            $log->details['early_performance']['acknowledgement_text'],
        );
        $this->assertNotEmpty($log->details['early_performance']['at']);

        Mail::assertQueued(ContractSignatureConfirmationMail::class, function (ContractSignatureConfirmationMail $mail): bool {
            $body = $mail->build()->viewData['customBody'];
            $this->assertStringContainsString('Verlangen zum vorzeitigen Leistungsbeginn: Ja', $body);
            $this->assertStringContainsString('Kenntnisnahme vom Erlöschen des Rücktrittsrechts: Ja', $body);
            $this->assertStringContainsString(ContractAuditService::EARLY_PERFORMANCE_REQUEST_TEXT, $body);
            $this->assertStringContainsString(ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT, $body);

            return true;
        });
    }

    public function test_request_without_acknowledgement_does_not_authorize_early_start(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'consumer-request-only',
            'status' => 'joined',
        ]);

        $this->postJson('/api/contracts/sign/consumer-request-only', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
            'early_performance_requested' => true,
            'early_performance_acknowledged' => false,
        ])->assertOk();

        $log = ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'signed')
            ->sole();

        $this->assertTrue($log->details['early_performance']['requested']);
        $this->assertFalse($log->details['early_performance']['acknowledged']);
        $this->assertArrayHasKey('request_text', $log->details['early_performance']);
        $this->assertArrayNotHasKey('acknowledgement_text', $log->details['early_performance']);

        // The confirmation reports the actual independent declarations. The
        // request alone still cannot authorize a service start.
        Mail::assertQueued(ContractSignatureConfirmationMail::class, function (ContractSignatureConfirmationMail $mail): bool {
            $body = $mail->build()->viewData['customBody'];
            $this->assertStringContainsString('Verlangen zum vorzeitigen Leistungsbeginn: Ja', $body);
            $this->assertStringContainsString('Kenntnisnahme vom Erlöschen des Rücktrittsrechts: Nein', $body);
            $this->assertStringNotContainsString(ContractAuditService::EARLY_PERFORMANCE_ACKNOWLEDGEMENT_TEXT, $body);

            return true;
        });
    }

    public function test_signature_confirmation_queue_failure_rolls_back_signature_and_can_be_retried(): void
    {
        $this->useIsolatedDatabaseQueue();
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'consumer-queue-failure',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'joined',
        ]);
        // A pending party keeps the contract open after the signature, so the
        // retry queues only the confirmation job - not also a close mail.
        ContractSigner::factory()->invited()->create([
            'contract_id' => $contract->id,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $dispatcher = new class extends ContractSignatureConfirmationDispatcher
        {
            public bool $fail = true;

            protected function queueSigner(Contract $contract, ContractSigner $signer): void
            {
                if ($this->fail) {
                    throw new RuntimeException('simulated confirmation queue failure');
                }

                parent::queueSigner($contract, $signer);
            }
        };
        $this->app->instance(ContractSignatureConfirmationDispatcher::class, $dispatcher);
        $this->withoutExceptionHandling();

        try {
            $this->postJson('/api/contracts/sign/consumer-queue-failure', [
                'accept_contract' => true,
                'content_version' => $contract->content_version,
            ]);
            $this->fail('Expected queue failure to abort signature transaction.');
        } catch (RuntimeException $exception) {
            $this->assertSame('simulated confirmation queue failure', $exception->getMessage());
        }

        $this->assertDatabaseHas('contract_signers', ['id' => $signer->id, 'status' => 'joined']);
        $this->assertDatabaseMissing('contract_audit_logs', [
            'contract_signer_id' => $signer->id,
            'action' => 'signed',
        ]);
        $dispatcher->fail = false;
        $this->postJson('/api/contracts/sign/consumer-queue-failure', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();
        $this->assertDatabaseHas('contract_signers', ['id' => $signer->id, 'status' => 'signed']);
        $this->assertSame(1, DB::table('jobs')->count());
    }

    public function test_non_consumer_contract_sign_without_early_performance_field_succeeds_without_audit_details(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'is_consumer_contract' => false,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'non-consumer-sign',
            'status' => 'joined',
        ]);

        $this->getJson('/api/contracts/sign/non-consumer-sign')
            ->assertOk()
            ->assertJsonPath('contract.is_consumer_contract', false)
            ->assertJsonPath('contract.legal_classification', ContractLegalClassification::BUSINESS)
            ->assertJsonPath('contract.withdrawal.available', false)
            ->assertJsonMissingPath('contract.early_performance')
            ->assertJsonMissingPath('contract.early_performance_text');

        $response = $this->postJson('/api/contracts/sign/non-consumer-sign', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(200);
        $response->assertJson(['success' => true]);

        // No withdrawal right, no declaration block: the audit log keeps the
        // legacy shape (details = null).
        $log = ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'signed')
            ->sole();
        $this->assertNull($log->details);
    }

    public function test_template_join_copies_the_consumer_flag_to_the_instance(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'tpl-consumer',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
            'is_consumer_contract' => true,
        ]);

        $this->postJson('/api/contracts/join/tpl-consumer', [
            'name' => 'Consumer Person',
            'email' => 'consumer-person@example.com',
            'roles' => ['Model'],
        ])->assertStatus(201);

        $instance = Contract::where('template_id', $template->id)->sole();
        $this->assertTrue($instance->is_consumer_contract);
    }

    public function test_repeated_signature_requests_create_one_signature_path(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'single-signature-path',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'joined',
        ]);
        // A pending party keeps the contract open after the first signature, so
        // the second request really hits the duplicate-signature guard (409)
        // instead of the closed-contract path (410).
        ContractSigner::factory()->invited()->create([
            'contract_id' => $contract->id,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);

        $first = $this->postJson('/api/contracts/sign/single-signature-path', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);
        $first->assertStatus(200);

        $second = $this->postJson('/api/contracts/sign/single-signature-path', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);
        $second->assertStatus(409);
        $this->assertPrivateNoStore($second);

        $this->assertDatabaseCount('contract_audit_logs', 1);
        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_signer_id' => ContractSigner::where('personal_token', 'single-signature-path')->value('id'),
            'action' => 'signed',
        ]);
    }

    public function test_cannot_sign_twice(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'double-sign',
            'status' => 'signed',
            'signed_at' => now(),
        ]);

        $response = $this->postJson('/api/contracts/sign/double-sign', [
            'accept_contract' => true,
        ]);
        $response->assertStatus(409);
    }

    public function test_cannot_sign_closed_contract(): void
    {
        $contract = Contract::factory()->create(['status' => 'closed', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'closed-sign',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/closed-sign', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);
        $response->assertStatus(410);
    }

    public function test_contract_content_rejects_expired_contract(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'expires_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'expired-content',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/expired-content');

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
    }

    public function test_sign_rejects_expired_contract(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'expires_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'expired-sign',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/expired-sign', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
        $this->assertDatabaseHas('contract_signers', [
            'personal_token' => 'expired-sign',
            'status' => 'joined',
        ]);
    }

    public function test_contract_content_rejects_contract_after_closes_at(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'closes_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'closed-at-content',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/closed-at-content');

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
    }

    public function test_sign_rejects_contract_after_closes_at(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'closes_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'closed-at-sign',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/closed-at-sign', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
        $this->assertDatabaseHas('contract_signers', [
            'personal_token' => 'closed-at-sign',
            'status' => 'joined',
        ]);
    }

    public function test_standard_join_rejects_expiry_crossed_while_contract_is_locked(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'join-expiry-crossing',
            'expires_at' => now()->addHour(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $this->crossDeadlineWhenLocked($contract, 'expires_at');

        $response = $this->postJson('/api/contracts/join/join-expiry-crossing', [
            'name' => 'Crossing Signer',
            'email' => 'crossing@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_standard_join_rolls_back_when_deadline_crosses_during_signer_insert(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'join-expiry-during-insert',
            'expires_at' => now()->addHour(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        $crossed = false;
        $expiredTimestamp = $this->expiredDatabaseTimestampExpression();

        ContractSigner::creating(function () use ($contract, $expiredTimestamp, &$crossed): void {
            if ($crossed) {
                return;
            }

            $crossed = true;
            DB::table('contracts')
                ->where('id', $contract->getKey())
                ->update([
                    'expires_at' => DB::raw($expiredTimestamp),
                ]);
        });

        $response = $this->postJson('/api/contracts/join/join-expiry-during-insert', [
            'name' => 'Insert Crossing Signer',
            'email' => 'insert-crossing@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_template_join_rolls_back_instance_when_deadline_crosses_during_signer_insert(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'template-expiry-during-insert',
            'expires_at' => now()->addHour(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        $crossed = false;
        $expiredTimestamp = $this->expiredDatabaseTimestampExpression();

        ContractSigner::creating(function () use ($template, $expiredTimestamp, &$crossed): void {
            if ($crossed) {
                return;
            }

            $crossed = true;
            DB::table('contracts')
                ->where('id', $template->getKey())
                ->update([
                    'expires_at' => DB::raw($expiredTimestamp),
                ]);
        });

        $response = $this->postJson('/api/contracts/join/template-expiry-during-insert', [
            'name' => 'Template Insert Crossing Signer',
            'email' => 'template-insert-crossing@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
        $this->assertDatabaseCount('contracts', 1);
        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_template_join_rejects_expiry_crossed_while_template_is_locked(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'template-expiry-crossing',
            'expires_at' => now()->addHour(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $this->crossDeadlineWhenLocked($template, 'expires_at');

        $response = $this->postJson('/api/contracts/join/template-expiry-crossing', [
            'name' => 'Template Crossing Signer',
            'email' => 'template-crossing@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');
        $this->assertDatabaseCount('contracts', 1);
        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_sign_rejects_close_deadline_crossed_while_contract_is_locked(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'closes_at' => now()->addHour(),
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'sign-expiry-crossing',
            'status' => 'joined',
        ]);

        $this->crossDeadlineWhenLocked($contract, 'closes_at');

        $response = $this->postJson('/api/contracts/sign/sign-expiry-crossing', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->id,
            'status' => 'joined',
            'signed_at' => null,
        ]);
    }

    public function test_contract_content_rechecks_deadline_after_locked_read(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'closes_at' => now()->addHour(),
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'content-expiry-crossing',
            'status' => 'joined',
        ]);

        $this->crossDeadlineWhenLocked($contract, 'closes_at');

        $response = $this->getJson('/api/contracts/sign/content-expiry-crossing');

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
        $this->assertDatabaseMissing('contract_audit_logs', [
            'contract_signer_id' => $signer->id,
            'action' => 'heartbeat',
        ]);
    }

    public function test_contract_content_returns_content_version(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'version-token',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/version-token');
        $response->assertStatus(200);
        $response->assertJsonPath('contract.content_version', 0);
    }

    public function test_sign_rejects_wrong_content_version(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'stale-sign',
            'status' => 'joined',
        ]);

        // Simulate contract being edited (version becomes 1)
        $contract->increment('content_version');

        $response = $this->postJson('/api/contracts/sign/stale-sign', [
            'accept_contract' => true,
            'content_version' => 0, // stale version
        ]);

        $response->assertStatus(409);
        $response->assertJsonPath('error', 'Der Vertrag wurde geändert. Bitte laden Sie die Seite neu und lesen Sie die aktuelle Version.');
    }

    public function test_sign_succeeds_with_correct_content_version(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'fresh-sign',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/fresh-sign', [
            'accept_contract' => true,
            'content_version' => 0,
        ]);

        $response->assertStatus(200);
        $response->assertJson(['success' => true]);
    }

    public function test_sign_rejects_missing_content_version(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'no-version',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/no-version', [
            'accept_contract' => true,
        ]);

        $response->assertStatus(422);
    }

    public function test_page_exit_logs_audit(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'exit-token',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/exit-token/page-exit');
        $response->assertStatus(204);
        $this->assertPrivateNoStore($response);

        $this->assertDatabaseHas('contract_audit_logs', [
            'action' => 'page_exit',
            'contract_signer_id' => $signer->id,
        ]);
    }

    public function test_page_exit_remains_valid_telemetry_after_contract_is_closed(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'closes_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'exit-after-close',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/exit-after-close/page-exit');

        $response->assertStatus(204);
        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_signer_id' => $signer->id,
            'action' => 'page_exit',
        ]);
        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->id,
            'status' => 'joined',
        ]);
    }

    public function test_page_exit_404_for_invalid_token(): void
    {
        $response = $this->postJson('/api/contracts/sign/invalid-token/page-exit');
        $response->assertStatus(404);
    }

    public function test_repeated_join_with_same_email_waits_for_the_normalized_lock_and_fails_closed_without_disclosure(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'rejoin',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $first = $this->postJson('/api/contracts/join/rejoin', [
            'name' => 'Anna Test',
            'email' => 'anna@example.com',
            'roles' => ['Model'],
        ]);
        $first->assertStatus(201);
        $this->assertArrayNotHasKey('personal_token', $first->json());
        $firstToken = ContractSigner::query()
            ->where('contract_id', $contract->getKey())
            ->where('email', 'anna@example.com')
            ->value('personal_token');

        // A competing request reaches the same cache-lock identity even when
        // case and surrounding whitespace differ. Holding that exact lock for
        // one second exercises Laravel's supported block/wait path through the
        // shared cache lock.
        $lockKey = Contract::joinLockKey($contract->getKey(), '  ANNA@EXAMPLE.COM  ');
        $lock = Cache::lock($lockKey, 1);
        $this->assertTrue($lock->get());
        $startedAt = microtime(true);

        try {
            $second = $this->postJson('/api/contracts/join/rejoin', [
                'name' => 'Anna Test',
                'email' => '  ANNA@EXAMPLE.COM  ',
                'roles' => ['Model'],
            ]);
        } finally {
            $lock->release();
        }

        $this->assertGreaterThan(0.5, microtime(true) - $startedAt);
        $second->assertStatus(409);
        $second->assertExactJson(['error' => 'Für diese E-Mail besteht bereits ein Vertrag.']);
        $this->assertArrayNotHasKey('personal_token', $second->json());
        $this->assertArrayNotHasKey('name', $second->json());
        $this->assertArrayNotHasKey('roles', $second->json());
        $this->assertStringNotContainsString($firstToken, $second->getContent());
        $this->assertStringNotContainsString('Anna Test', $second->getContent());
        $this->assertStringNotContainsString('Model', $second->getContent());
        $this->assertFalse(Cache::lock($lockKey)->isLocked());

        $this->assertEquals(1, ContractSigner::where('email', 'anna@example.com')->count());
        $this->assertDatabaseCount('contract_audit_logs', 1);
    }

    public function test_standard_join_rejects_legacy_mixed_case_email_without_disclosure(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'join_token' => 'legacy-normalized-email',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);
        $existingSigner = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'email' => '  Legacy-Signer@Example.COM  ',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/join/legacy-normalized-email', [
            'name' => 'Different Name',
            'email' => 'legacy-signer@example.com',
            'roles' => ['Model'],
        ]);

        $response->assertStatus(409);
        $this->assertArrayNotHasKey('personal_token', $response->json());
        $this->assertArrayNotHasKey('name', $response->json());
        $this->assertArrayNotHasKey('roles', $response->json());
        $this->assertDatabaseHas('contract_signers', [
            'id' => $existingSigner->id,
            'email' => '  Legacy-Signer@Example.COM  ',
        ]);
        $this->assertDatabaseCount('contract_signers', 1);
    }

    public function test_repeated_heartbeat_no_error(): void
    {
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'hb-repeat',
            'status' => 'joined',
        ]);

        $first = $this->getJson('/api/contracts/sign/hb-repeat');
        $first->assertStatus(200);

        $second = $this->getJson('/api/contracts/sign/hb-repeat');
        $second->assertStatus(200);

        $this->assertDatabaseHas('contract_audit_logs', [
            'action' => 'heartbeat',
            'contract_signer_id' => $signer->id,
        ]);
    }

    public function test_contract_content_polling_is_bounded_per_token_without_truncating_allowed_content(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'terms_html' => '<p>Still available</p>',
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'bounded-heartbeat-token',
            'status' => 'joined',
        ]);

        for ($poll = 0; $poll < 30; $poll++) {
            $this->getJson('/api/contracts/sign/bounded-heartbeat-token')
                ->assertOk()
                ->assertJsonPath('contract.terms_html', '<p>Still available</p>');
        }

        $this->getJson('/api/contracts/sign/bounded-heartbeat-token')->assertStatus(429);

        $this->assertSame(30, DB::table('contract_audit_logs')
            ->where('contract_signer_id', $signer->id)
            ->where('action', 'heartbeat')
            ->count());
    }

    public function test_terminal_signing_states_do_not_write_content_heartbeats(): void
    {
        $activeContract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);
        $signedSigner = ContractSigner::factory()->create([
            'contract_id' => $activeContract->id,
            'personal_token' => 'already-signed-heartbeat',
            'status' => 'signed',
            'signed_at' => now(),
        ]);
        $closedContract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
        ]);
        $closedSigner = ContractSigner::factory()->create([
            'contract_id' => $closedContract->id,
            'personal_token' => 'closed-heartbeat',
            'status' => 'joined',
        ]);

        $this->getJson('/api/contracts/sign/already-signed-heartbeat')->assertStatus(409);
        $this->getJson('/api/contracts/sign/closed-heartbeat')->assertStatus(410);

        $this->assertDatabaseMissing('contract_audit_logs', [
            'contract_signer_id' => $signedSigner->id,
            'action' => 'heartbeat',
        ]);
        $this->assertDatabaseMissing('contract_audit_logs', [
            'contract_signer_id' => $closedSigner->id,
            'action' => 'heartbeat',
        ]);
    }

    public function test_template_join_creates_instance_and_signer(): void
    {
        Mail::fake();

        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'tpl-join',
            'available_roles' => ['Model', 'Fotograf'],
            'terms_html' => '<p>Template Terms</p>',
            'items' => [['type' => 'item', 'description' => 'Test Item', 'qty' => 1, 'price' => 1000, 'notes' => '']],
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/tpl-join', [
            'name' => 'Max Mustermann',
            'email' => 'max@example.com',
            'company' => 'Max GmbH',
            'street' => 'Vorlagenstraße 10',
            'zip' => '5020',
            'city' => 'Salzburg',
            'country' => 'Österreich',
            'uid' => 'ATU00112233',
        ]);

        $response->assertStatus(201);
        $response->assertJson([
            'success' => true,
            'name' => 'Max Mustermann',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $this->assertArrayNotHasKey('personal_token', $response->json());

        $this->assertDatabaseHas('contracts', [
            'type' => 'contract',
            'template_id' => $template->id,
            'terms_html' => '<p>Template Terms</p>',
        ]);

        $instance = Contract::where('template_id', $template->id)->first();
        $this->assertNotNull($instance);
        $this->assertDatabaseHas('contract_signers', [
            'contract_id' => $instance->id,
            'name' => 'Max Mustermann',
            'email' => 'max@example.com',
            'status' => 'joined',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'company' => 'Max GmbH',
            'street' => 'Vorlagenstraße 10',
            'zip' => '5020',
            'city' => 'Salzburg',
            'country' => 'Österreich',
            'uid' => 'ATU00112233',
        ]);
        $signer = ContractSigner::query()->where('contract_id', $instance->getKey())->sole();
        $this->assertSame(ContractSigner::DELIVERY_EMAIL, $signer->effectiveDelivery());
        Mail::assertQueued(ContractSignerInvitationMail::class, 1);
        Mail::assertQueued(
            ContractSignerInvitationMail::class,
            static fn (ContractSignerInvitationMail $mail): bool => $mail->hasTo('max@example.com')
                && $mail->contract->getKey() === $instance->getKey(),
        );
        $this->assertSame(
            [ContractSigner::CUSTOMER_ROLE],
            $signer->roles,
        );
    }

    public function test_repeated_template_join_with_same_email_waits_for_the_normalized_lock_and_fails_closed_without_disclosure(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'tpl-rejoin',
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $first = $this->postJson('/api/contracts/join/tpl-rejoin', [
            'name' => 'Max Mustermann',
            'email' => 'max-rejoin@example.com',
            'roles' => ['Model'],
        ]);
        $first->assertStatus(201);
        $this->assertArrayNotHasKey('personal_token', $first->json());
        $firstToken = ContractSigner::query()
            ->whereRaw('LOWER(TRIM(email)) = ?', ['max-rejoin@example.com'])
            ->value('personal_token');

        $lockKey = Contract::joinLockKey($template->getKey(), '  MAX-REJOIN@EXAMPLE.COM  ');
        $lock = Cache::lock($lockKey, 1);
        $this->assertTrue($lock->get());
        $startedAt = microtime(true);

        try {
            $second = $this->postJson('/api/contracts/join/tpl-rejoin', [
                'name' => 'Max Mustermann',
                'email' => '  MAX-REJOIN@EXAMPLE.COM  ',
                'roles' => ['Model'],
            ]);
        } finally {
            $lock->release();
        }

        $this->assertGreaterThan(0.5, microtime(true) - $startedAt);
        $second->assertStatus(409);
        $second->assertExactJson(['error' => 'Für diese E-Mail besteht bereits ein Vertrag.']);
        $this->assertArrayNotHasKey('personal_token', $second->json());
        $this->assertArrayNotHasKey('name', $second->json());
        $this->assertArrayNotHasKey('roles', $second->json());
        $this->assertStringNotContainsString($firstToken, $second->getContent());
        $this->assertStringNotContainsString('Max Mustermann', $second->getContent());
        $this->assertStringNotContainsString('Model', $second->getContent());
        $this->assertFalse(Cache::lock($lockKey)->isLocked());

        $this->assertDatabaseCount('contracts', 2);
        $this->assertDatabaseCount('contract_signers', 1);
        $this->assertSame(1, ContractSigner::query()
            ->whereRaw('LOWER(TRIM(email)) = ?', ['max-rejoin@example.com'])
            ->count());
        $this->assertDatabaseHas('contracts', [
            'template_id' => $template->id,
            'type' => 'contract',
        ]);
        $this->assertDatabaseCount('contract_audit_logs', 1);
    }

    public function test_normalized_email_uniqueness_is_isolated_per_direct_contract_and_template(): void
    {
        $directContracts = [
            Contract::factory()->create([
                'status' => 'active',
                'join_token' => 'scope-direct-a',
                'available_roles' => ['Model'],
                'brand' => Brand::B2B,
            ]),
            Contract::factory()->create([
                'status' => 'active',
                'join_token' => 'scope-direct-b',
                'available_roles' => ['Model'],
                'brand' => Brand::B2B,
            ]),
        ];
        $templates = [
            Contract::factory()->create([
                'type' => 'template',
                'status' => 'active',
                'join_token' => 'scope-template-a',
                'available_roles' => ['Model'],
                'brand' => Brand::B2B,
            ]),
            Contract::factory()->create([
                'type' => 'template',
                'status' => 'active',
                'join_token' => 'scope-template-b',
                'available_roles' => ['Model'],
                'brand' => Brand::B2B,
            ]),
        ];

        $responses = [
            $this->postJson('/api/contracts/join/scope-direct-a', [
                'name' => 'Scoped Signer',
                'email' => 'scoped-signer@example.com',
                'roles' => ['Model'],
            ]),
            $this->postJson('/api/contracts/join/scope-direct-b', [
                'name' => 'Scoped Signer',
                'email' => '  SCOPED-SIGNER@EXAMPLE.COM  ',
                'roles' => ['Model'],
            ]),
            $this->postJson('/api/contracts/join/scope-template-a', [
                'name' => 'Scoped Signer',
                'email' => 'scoped-signer@example.com',
                'roles' => ['Model'],
            ]),
            $this->postJson('/api/contracts/join/scope-template-b', [
                'name' => 'Scoped Signer',
                'email' => '  SCOPED-SIGNER@EXAMPLE.COM  ',
                'roles' => ['Model'],
            ]),
        ];

        foreach ($responses as $response) {
            $response->assertCreated();
        }

        foreach ($responses as $response) {
            $this->assertArrayNotHasKey('personal_token', $response->json());
        }
        $tokens = ContractSigner::query()
            ->whereRaw('LOWER(TRIM(email)) = ?', ['scoped-signer@example.com'])
            ->pluck('personal_token')
            ->all();
        $this->assertCount(4, array_unique($tokens));

        foreach ($directContracts as $contract) {
            $this->assertSame(1, $contract->signers()->count());
        }
        foreach ($templates as $template) {
            $instances = Contract::query()
                ->where('template_id', $template->getKey())
                ->whereHas('signers', function ($query): void {
                    $query->whereRaw('LOWER(TRIM(email)) = ?', ['scoped-signer@example.com']);
                })
                ->get();
            $this->assertCount(1, $instances);
            $this->assertSame(1, $instances->first()->signers()->count());
        }

        $this->assertSame(4, ContractSigner::query()
            ->whereRaw('LOWER(TRIM(email)) = ?', ['scoped-signer@example.com'])
            ->count());
        $this->assertDatabaseCount('contract_audit_logs', 4);
    }

    public function test_template_join_copies_template_data(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'tpl-data',
            'available_roles' => ['Model'],
            'terms_html' => '<p>Copied Terms</p>',
            'items' => [['type' => 'item', 'description' => 'Foto', 'qty' => 1, 'price' => 5000, 'notes' => '']],
            'discounts' => [['type' => 'discount_fixed', 'description' => 'Rabatt', 'price' => 500, 'notes' => '']],
            'brand' => Brand::B2B,
        ]);

        $this->postJson('/api/contracts/join/tpl-data', [
            'name' => 'User',
            'email' => 'user@example.com',
            'roles' => ['Model'],
        ]);

        $instance = Contract::where('template_id', $template->id)->first();
        $this->assertEquals('<p>Copied Terms</p>', $instance->terms_html);
        $this->assertEquals($template->items, $instance->items);
        $this->assertEquals($template->discounts, $instance->discounts);
        $this->assertEquals($template->available_roles, $instance->available_roles);
    }

    public function test_template_expired_returns_410_on_check(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'expired-tpl',
            'expires_at' => now()->subDay(),
            'brand' => Brand::B2B,
        ]);

        $response = $this->getJson('/api/contracts/join/expired-tpl');
        $response->assertStatus(410);
    }

    public function test_template_expired_returns_410_on_join(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'join_token' => 'expired-join',
            'expires_at' => now()->subDay(),
            'available_roles' => ['Model'],
            'brand' => Brand::B2B,
        ]);

        $response = $this->postJson('/api/contracts/join/expired-join', [
            'name' => 'Test',
            'email' => 'test@example.com',
            'roles' => ['Model'],
        ]);
        $response->assertStatus(410);
    }

    public function test_legacy_template_instance_with_null_expiry_is_blocked_by_expired_parent(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'expires_at' => now()->subMinute(),
            'closes_at' => null,
            'brand' => Brand::B2B,
        ]);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'expires_at' => null,
            'closes_at' => null,
            'brand' => Brand::B2B,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'personal_token' => 'legacy-parent-expired',
            'status' => 'joined',
        ]);

        $content = $this->getJson('/api/contracts/sign/legacy-parent-expired');
        $content->assertStatus(410);
        $content->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');

        $signature = $this->postJson('/api/contracts/sign/legacy-parent-expired', [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ]);
        $signature->assertStatus(410);
        $signature->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');

        $this->assertDatabaseHas('contract_signers', [
            'id' => $signer->id,
            'status' => 'joined',
            'signed_at' => null,
        ]);
        $this->assertDatabaseHas('contracts', [
            'id' => $instance->id,
            'expires_at' => null,
            'closes_at' => null,
        ]);
    }

    public function test_legacy_template_instance_with_null_close_deadline_is_blocked_by_parent(): void
    {
        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'expires_at' => now()->addHour(),
            'closes_at' => now()->subMinute(),
            'brand' => Brand::B2B,
        ]);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'expires_at' => null,
            'closes_at' => null,
            'brand' => Brand::B2B,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'personal_token' => 'legacy-parent-closed',
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/legacy-parent-closed', [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ]);

        $response->assertStatus(410);
        $response->assertJsonPath('error', 'Die Signaturphase ist beendet');
        $this->assertDatabaseHas('contracts', [
            'id' => $instance->id,
            'expires_at' => null,
            'closes_at' => null,
        ]);
    }

    public function test_template_sign_auto_closes_instance(): void
    {
        Mail::fake();

        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);

        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'terms_html' => '<p>Instance</p>',
            'brand' => Brand::B2B,
            'billing_details' => null,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'personal_token' => 'auto-close-token',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/auto-close-token', [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ]);

        $response->assertStatus(200);
        $this->assertDatabaseHas('contracts', [
            'id' => $instance->id,
            'status' => 'closed',
        ]);
    }

    public function test_repeated_template_auto_close_keeps_one_accounting_and_mail_path(): void
    {
        Mail::fake();

        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Automatischer Abschluss',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Rechnung',
                'email' => 'auto-close@example.com',
            ],
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'email' => 'auto-close@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);

        $first = $this->postJson("/api/contracts/sign/{$signer->personal_token}", [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ]);
        $first->assertOk();

        // The closed instance is unavailable on a repeated public signature
        // request, and the close service must not create a second claim.
        $second = $this->postJson("/api/contracts/sign/{$signer->personal_token}", [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ]);
        $second->assertStatus(410);

        $this->assertDatabaseHas('contracts', [
            'id' => $instance->id,
            'status' => 'closed',
        ]);
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        Mail::assertQueued(ContractClosedMail::class, 1);
    }

    public function test_partial_recipient_enqueue_rolls_back_template_signature_and_retries_all_recipients(): void
    {
        $this->useIsolatedDatabaseQueue();

        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Template closure',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Billing recipient',
                'email' => 'template-billing@example.com',
            ],
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'personal_token' => 'template-partial-queue',
            'email' => 'template-signer@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);
        // A second addressable party keeps the close round at two recipients
        // (the derived recipient is the first customer party, #510).
        ContractSigner::factory()->create([
            'contract_id' => $instance->id,
            'email' => 'template-second@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'joined',
        ]);

        $queueDispatcher = new class extends ContractClosedMailDispatcher
        {
            public bool $failAfterFirstRecipient = true;

            public array $queuedRecipients = [];

            protected function queueRecipient(Contract $contract, string $recipient): void
            {
                if ($this->failAfterFirstRecipient && $this->queuedRecipients !== []) {
                    throw new RuntimeException('simulated second-recipient queue failure');
                }

                $this->queuedRecipients[] = $recipient;
                parent::queueRecipient($contract, $recipient);
            }
        };
        $this->app->instance(ContractClosedMailDispatcher::class, $queueDispatcher);
        $this->withoutExceptionHandling();

        try {
            $this->postJson('/api/contracts/sign/template-partial-queue', [
                'accept_contract' => true,
                'content_version' => $instance->content_version,
            ]);
            $this->fail('Expected the partial recipient enqueue to roll back the template signature.');
        } catch (RuntimeException $exception) {
            $this->assertSame('simulated second-recipient queue failure', $exception->getMessage());
        }

        $this->withExceptionHandling();
        // The signer relation has no guaranteed order, so the partial round
        // pins the count and the recipient set, not which address went first.
        $this->assertCount(1, $queueDispatcher->queuedRecipients);
        $this->assertContains($queueDispatcher->queuedRecipients[0], [
            'template-signer@example.com',
            'template-second@example.com',
        ]);
        $this->assertDatabaseHas('contracts', ['id' => $instance->id, 'status' => 'active']);
        $this->assertDatabaseHas('contract_signers', ['id' => $signer->id, 'status' => 'joined']);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
        $this->assertDatabaseCount('jobs', 0);

        // The route caches its controller for this test's repeated requests,
        // so switch the same injected dispatcher to its recovery mode.
        $queueDispatcher->failAfterFirstRecipient = false;
        $queueDispatcher->queuedRecipients = [];

        $this->postJson('/api/contracts/sign/template-partial-queue', [
            'accept_contract' => true,
            'content_version' => $instance->content_version,
        ])->assertOk();

        $retriedRecipients = $queueDispatcher->queuedRecipients;
        sort($retriedRecipients);
        $this->assertSame([
            'template-second@example.com',
            'template-signer@example.com',
        ], $retriedRecipients);
        $this->assertDatabaseHas('contracts', ['id' => $instance->id, 'status' => 'closed']);
        $this->assertDatabaseHas('contract_signers', ['id' => $signer->id, 'status' => 'signed']);
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        $this->assertDatabaseCount('jobs', 2);
    }

    public function test_a_direct_contract_without_a_customer_party_does_not_auto_close(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => null,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => null,
        ]);
        // Two studio parties (the photographer and a second signers/self row):
        // even when both have signed, no customer party exists, so the
        // contract must not auto-close.
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio One',
            'email' => 'studio-one@example.com',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
            'signed_at' => now()->subMinute(),
            'created_at' => now()->subMinutes(2),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'standard-sign',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'joined',
        ]);

        $response = $this->postJson('/api/contracts/sign/standard-sign', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $response->assertStatus(200);
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'active',
        ]);
        Mail::assertNotQueued(ContractClosedMail::class);
    }

    public function test_the_last_customer_signature_auto_closes_a_direct_contract_and_mails_recipients(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => null,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Direkter Abschluss',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Rechnung',
                'email' => 'billing-direct@example.com',
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio',
            'email' => 'studio-direct@example.com',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
            'signed_at' => now()->subMinute(),
            'created_at' => now()->subMinutes(2),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Kunde',
            'email' => 'customer-direct@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'personal_token' => 'direct-auto-close',
            'status' => 'joined',
        ]);

        $this->postJson('/api/contracts/sign/direct-auto-close', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();

        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'closed',
        ]);
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);

        // Every party with an address; the billing recipient is the first
        // customer party (#510), already in that list.
        Mail::assertQueued(ContractClosedMail::class, 2);
        foreach (['studio-direct@example.com', 'customer-direct@example.com'] as $recipient) {
            Mail::assertQueued(
                ContractClosedMail::class,
                static fn (ContractClosedMail $mail): bool => $mail->recipientEmail === $recipient,
            );
        }
    }

    public function test_a_zero_price_direct_contract_auto_closes_without_accounting(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => null,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Rechnung',
                'email' => 'billing-zero@example.com',
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio',
            'email' => 'studio-zero@example.com',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
            'signed_at' => now()->subMinute(),
            'created_at' => now()->subMinutes(2),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Kunde',
            'email' => 'customer-zero@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'personal_token' => 'direct-zero-close',
            'status' => 'joined',
        ]);

        $this->postJson('/api/contracts/sign/direct-zero-close', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk();

        // The lifecycle still closes and mails, but a zero total creates no
        // order and no invoice snapshot.
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'closed',
        ]);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
        Mail::assertQueued(ContractClosedMail::class, 2);
    }

    public function test_a_closed_direct_contract_does_not_close_or_mail_twice(): void
    {
        Mail::fake();
        $this->useIsolatedDatabaseQueue();

        $contract = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => null,
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Direkter Abschluss',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Rechnung',
                'email' => 'billing-repeat@example.com',
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Studio',
            'email' => 'studio-repeat@example.com',
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
            'signed_at' => now()->subMinute(),
            'created_at' => now()->subMinutes(2),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Kunde',
            'email' => 'customer-repeat@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'personal_token' => 'direct-repeat-close',
            'status' => 'joined',
        ]);

        $payload = [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ];
        $this->postJson('/api/contracts/sign/direct-repeat-close', $payload)->assertOk();

        // The closed direct contract is unavailable on a repeated public
        // signature request; the close claim must not run a second time.
        $this->postJson('/api/contracts/sign/direct-repeat-close', $payload)->assertStatus(410);

        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'closed',
        ]);
        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        Mail::assertQueued(ContractClosedMail::class, 2);
    }

    /**
     * Simulate a concurrent deadline writer exactly when the operation enters
     * its locked-read boundary, without sleeping or relying on wall-clock races.
     */
    private function crossDeadlineWhenLocked(Contract $contract, string $column): void
    {
        $crossed = false;
        $expiredTimestamp = $this->expiredDatabaseTimestampExpression();

        Contract::retrieved(function (Contract $loadedContract) use ($contract, $column, $expiredTimestamp, &$crossed): void {
            if ($crossed
                || DB::connection()->transactionLevel() < 1
                || $loadedContract->getKey() !== $contract->getKey()) {
                return;
            }

            $crossed = true;
            DB::table('contracts')
                ->where('id', $contract->getKey())
                ->update([
                    $column => DB::raw($expiredTimestamp),
                ]);
        });
    }

    private function expiredDatabaseTimestampExpression(): string
    {
        return match (DB::connection()->getDriverName()) {
            'pgsql' => "clock_timestamp() - INTERVAL '1 second'",
            'mysql' => 'CURRENT_TIMESTAMP - INTERVAL 1 SECOND',
            'sqlite' => "datetime('now', '-1 second')",
            default => 'CURRENT_TIMESTAMP',
        };
    }

    private function useIsolatedDatabaseQueue(): void
    {
        config()->set('queue.default', 'database');
        config()->set('queue.connections.database.driver', 'database');
        config()->set('queue.connections.database.connection', config('database.default'));
        config()->set('queue.connections.database.after_commit', false);
    }
}
