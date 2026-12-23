<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ContractIdentityDocumentTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
    }

    private function authHeaders(): array
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return ['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user), 'Accept' => 'application/json'];
    }

    public function test_new_contract_starts_with_the_flag_off(): void
    {
        $response = $this->withHeaders($this->authHeaders())->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'terms_html' => '<p>Test</p>',
            'items' => [],
            'discounts' => [],
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('contract.identity_document_required', false);
        $contract = Contract::query()->sole();
        $this->assertFalse($contract->identity_document_required);
        Mail::assertNothingSent();
    }

    public function test_explicit_activation_is_persisted(): void
    {
        $response = $this->withHeaders($this->authHeaders())->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => [],
            'discounts' => [],
            'identity_document_required' => true,
        ]);

        $response->assertStatus(201);
        $response->assertJsonPath('contract.identity_document_required', true);
        $this->assertTrue(Contract::query()->sole()->identity_document_required);
        Mail::assertNothingSent();
    }

    public function test_active_contract_can_be_toggled_before_the_first_signature_and_is_audited(): void
    {
        $headers = $this->authHeaders();
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'identity_document_required' => false,
            'closes_at' => null,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'status' => 'joined',
        ]);

        $enable = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'identity_document_required' => true,
        ]);

        $enable->assertOk();
        $enable->assertJsonPath('contract.identity_document_required', true);
        $this->assertTrue($contract->fresh()->identity_document_required);
        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_id' => $contract->id,
            'contract_signer_id' => null,
            'action' => 'modified',
        ]);
        $this->assertSame(1, ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'modified')
            ->count());

        $disable = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'identity_document_required' => false,
        ]);

        $disable->assertOk();
        $this->assertFalse($contract->fresh()->identity_document_required);
        $this->assertSame(2, ContractAuditLog::query()
            ->where('contract_id', $contract->id)
            ->where('action', 'modified')
            ->count());
        Mail::assertNothingSent();
    }

    public function test_flag_is_final_after_every_party_signed(): void
    {
        $headers = $this->authHeaders();
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'identity_document_required' => false,
            'closes_at' => null,
        ]);
        // Finality requires a customer party (#509): both parties signed.
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'signed',
            'signed_at' => now()->subMinute(),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'signed',
            'signed_at' => now(),
        ]);
        $auditCount = ContractAuditLog::query()->where('contract_id', $contract->id)->count();

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'identity_document_required' => true,
        ]);

        $response->assertStatus(403);
        $response->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.');
        $this->assertFalse($contract->fresh()->identity_document_required);
        $this->assertSame($auditCount, ContractAuditLog::query()->where('contract_id', $contract->id)->count());
        Mail::assertNothingSent();
    }

    public function test_foreign_brand_cannot_toggle_the_flag(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => 'test-brand',
            'identity_document_required' => false,
        ]);

        $response = $this->withHeaders($this->authHeaders())->putJson("/api/management/contracts/{$contract->id}", [
            'identity_document_required' => true,
        ]);

        $response->assertStatus(403);
        $this->assertFalse($contract->fresh()->identity_document_required);
        Mail::assertNothingSent();
    }

    public function test_sign_payload_exposes_the_flag_and_the_server_gates_signing(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'identity_document_required' => true,
            'closes_at' => null,
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'identity-display-token',
            'status' => 'joined',
        ]);

        $content = $this->getJson('/api/contracts/sign/identity-display-token');
        $content->assertOk();
        $content->assertJsonPath('contract.identity_document_required', true);

        // #344 turned the display-only flag into a server-authoritative gate.
        $sign = $this->postJson('/api/contracts/sign/identity-display-token', [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ]);

        $sign->assertStatus(422);
        $sign->assertJsonPath('error', 'Ohne gültigen Ausweis ist keine Unterschrift möglich. Bitte laden Sie zuerst ein Ausweisdokument hoch.');
        $this->assertDatabaseHas('contract_signers', [
            'personal_token' => 'identity-display-token',
            'status' => 'joined',
        ]);
        Mail::assertNothingSent();
    }
}
