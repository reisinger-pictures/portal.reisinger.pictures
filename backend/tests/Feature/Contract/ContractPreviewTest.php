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

/**
 * Issue #517: the management preview renders the signer page read-only.
 * It needs no join token, never changes status/signers/mail/audit and never
 * exposes a personal token.
 */
class ContractPreviewTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
    }

    public function test_preview_requires_authentication(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);

        $this->getJson('/api/management/contracts/'.$contract->getKey().'/preview')
            ->assertStatus(401);
    }

    public function test_preview_is_super_admin_only(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);

        $this->withHeaders($this->authHeaders($this->createUser('admin', Brand::B2B->value)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview')
            ->assertStatus(403);
    }

    public function test_preview_of_a_foreign_brand_contract_is_404(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => 'test-brand']);

        $this->withHeaders($this->authHeaders($this->createUser('super_admin', Brand::B2B->value)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview')
            ->assertStatus(404);

        // A brand-less super admin is the only cross-brand actor.
        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview')
            ->assertOk();
        $this->assertPrivateNoStore($response);
    }

    public function test_preview_rejects_a_template(): void
    {
        $template = Contract::factory()->template()->create(['brand' => Brand::B2B]);

        $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$template->getKey().'/preview')
            ->assertStatus(404);
    }

    public function test_preview_of_a_draft_without_signers_uses_a_synthetic_context(): void
    {
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'terms_html' => '<p>Vertragstext</p>',
            'items' => [['type' => 'item', 'description' => 'Shooting', 'notes' => '', 'qty' => 1, 'price' => 10000]],
            'discounts' => [],
        ]);

        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview');

        $response->assertOk()
            ->assertJsonPath('contract.id', $contract->getKey())
            ->assertJsonPath('contract.terms_html', '<p>Vertragstext</p>')
            ->assertJsonPath('contract.total', 10000)
            ->assertJsonPath('signer.name', 'Vorschau')
            ->assertJsonPath('signer.email', null)
            ->assertJsonPath('signer.id', null)
            ->assertJsonPath('signer.status', 'joined')
            ->assertJsonPath('signer.roles', [ContractSigner::CUSTOMER_ROLE])
            ->assertJsonMissingPath('signer.personal_token');
        $this->assertPrivateNoStore($response);

        $this->assertStringNotContainsString('personal_token', $response->getContent());

        // The synthetic context was never persisted.
        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_preview_of_a_draft_with_a_customer_party_uses_that_party(): void
    {
        $contract = Contract::factory()->draft()->create(['brand' => Brand::B2B]);
        $customer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'personal_token' => 'customer-personal-token',
        ]);

        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview');

        $response->assertOk()
            ->assertJsonPath('signer.id', $customer->getKey())
            ->assertJsonPath('signer.name', 'Anna Kunde')
            ->assertJsonPath('signer.email', 'anna@example.com')
            ->assertJsonMissingPath('signer.personal_token');
        $this->assertPrivateNoStore($response);

        $this->assertStringNotContainsString('customer-personal-token', $response->getContent());
    }

    public function test_preview_has_no_side_effects(): void
    {
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'legal_classification' => 'consumer_distance',
            'is_consumer_contract' => true,
            'content_version' => 4,
            'join_token' => 'existing-join-token',
            'withdrawal_instruction_text' => null,
            'withdrawal_instruction_delivered_at' => null,
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'personal_token' => 'unchanged-personal-token',
            'withdrawal_instruction_delivered_at' => null,
        ]);
        $contractUpdatedAt = $contract->updated_at;
        $signerUpdatedAt = $signer->updated_at;
        $auditCount = ContractAuditLog::query()->count();

        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview');
        $response->assertOk();
        $this->assertPrivateNoStore($response);
        // No credential reaches the preview, neither the signer's personal
        // token nor the contract's join token.
        $this->assertStringNotContainsString('unchanged-personal-token', $response->getContent());
        $this->assertStringNotContainsString('existing-join-token', $response->getContent());

        $contract->refresh();
        $signer->refresh();

        $this->assertSame('draft', $contract->status);
        $this->assertSame(4, $contract->content_version);
        $this->assertSame('existing-join-token', $contract->join_token);
        $this->assertNull($contract->withdrawal_instruction_text);
        $this->assertNull($contract->withdrawal_instruction_delivered_at);
        $this->assertTrue($contractUpdatedAt->equalTo($contract->updated_at));

        $this->assertSame('joined', $signer->status);
        $this->assertSame('unchanged-personal-token', $signer->personal_token);
        $this->assertNull($signer->withdrawal_instruction_delivered_at);
        $this->assertTrue($signerUpdatedAt->equalTo($signer->updated_at));

        $this->assertSame($auditCount, ContractAuditLog::query()->count());
        $this->assertDatabaseCount('contract_signers', 1);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_preview_ignores_deadlines_and_lifecycle_errors(): void
    {
        // The preview is a read-only rendering, not a signing attempt: an
        // expired or closed contract is still shown without a 410.
        $contract = Contract::factory()->create([
            'brand' => Brand::B2B,
            'status' => 'closed',
            'closes_at' => now()->subDay(),
        ]);

        $response = $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->getJson('/api/management/contracts/'.$contract->getKey().'/preview')
            ->assertOk()
            ->assertJsonPath('contract.id', $contract->getKey());
        $this->assertPrivateNoStore($response);
    }

    private function createUser(string $role, ?string $brand): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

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
