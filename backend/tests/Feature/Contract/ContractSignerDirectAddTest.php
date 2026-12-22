<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ContractSignerDirectAddTest extends TestCase
{
    use RefreshDatabase;

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'super_admin']);
        $user->roles()->attach($role);

        return $user;
    }

    private function authHeaders(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function addSigner(User $user, string $contractId, array $payload)
    {
        return $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts/'.$contractId.'/signers', $payload);
    }

    private function addSelf(User $user, string $contractId)
    {
        return $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts/'.$contractId.'/signers/self');
    }

    public function test_a_signer_is_created_from_a_customer_with_the_personal_sign_link(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => 'Anna Müller',
            'email' => 'anna@example.test',
        ]);

        $response = $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ]);

        $response->assertCreated()
            ->assertJsonPath('success', true)
            ->assertJsonPath('signer.contract_id', $contract->id)
            ->assertJsonPath('signer.name', 'Anna Müller')
            ->assertJsonPath('signer.email', 'anna@example.test')
            ->assertJsonPath('signer.roles', ['Model'])
            ->assertJsonPath('signer.status', 'invited')
            ->assertJsonMissingPath('signer.personal_token');

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('invited', $signer->status);
        $this->assertSame('anna@example.test', $signer->normalized_email);
        $this->assertNotNull($signer->join_scope_key);
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($signer->personal_token),
            (string) $response->json('sign_link'),
        );

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_the_personal_link_of_an_invited_signer_can_sign(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertCreated();

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('invited', $signer->status);

        // Staff-created parties never receive a mail; the handed-out link is
        // their only way in, so it must be able to sign.
        $this->postJson('/api/contracts/sign/'.rawurlencode($signer->personal_token), [
            'accept_contract' => true,
            'content_version' => $contract->content_version,
        ])->assertOk()->assertJsonPath('success', true);

        $this->assertSame('signed', $signer->fresh()->status);
    }

    public function test_the_backfill_command_is_idempotent_and_dry_run_writes_nothing(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);

        $this->artisan('contracts:backfill-creator-signer', [
            'contract' => $contract->id,
            'email' => $user->email,
            '--dry-run' => true,
        ])->assertSuccessful();
        $this->assertDatabaseCount('contract_signers', 0);

        $this->artisan('contracts:backfill-creator-signer', [
            'contract' => $contract->id,
            'email' => $user->email,
        ])->assertSuccessful();
        $this->assertDatabaseHas('contract_signers', [
            'contract_id' => $contract->id,
            'email' => $user->email,
        ]);

        $this->artisan('contracts:backfill-creator-signer', [
            'contract' => $contract->id,
            'email' => $user->email,
        ])->assertSuccessful();
        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_the_backfill_command_rejects_a_closed_contract_even_in_dry_run(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);

        $this->artisan('contracts:backfill-creator-signer', [
            'contract' => $contract->id,
            'email' => $user->email,
            '--dry-run' => true,
        ])->assertFailed();

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_contract_of_another_brand_is_forbidden(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => 'test-brand',
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(403)
            ->assertJsonPath('error', 'Forbidden (Brand Isolation)');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_customer_of_another_brand_is_not_found(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => 'test-brand']);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertNotFound();

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_template_contract_rejects_a_signer(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->template()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Unterzeichner können nur an Vertragsinstanzen angelegt werden.');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_closed_contract_rejects_a_signer(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(403)
            ->assertJsonPath('error', 'Unterzeichner können nur an Entwürfen oder aktiven Verträgen angelegt werden.');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_an_active_but_unavailable_contract_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
            'closes_at' => now()->subDay(),
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(410)
            ->assertJsonPath('error', 'Die Signaturphase ist beendet');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_role_outside_the_available_roles_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Kunde'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Mindestens eine Rolle ist für diesen Vertrag nicht verfügbar.');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_multiple_roles_are_rejected_when_not_allowed(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model', 'Kunde'],
            'allow_multiple_roles_per_signer' => false,
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model', 'Kunde'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Mehrere Rollen pro Unterzeichner sind nicht erlaubt');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_multiple_roles_are_allowed_when_configured(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model', 'Kunde'],
            'allow_multiple_roles_per_signer' => true,
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model', 'Kunde'],
        ])->assertCreated()
            ->assertJsonPath('signer.roles', ['Model', 'Kunde']);

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_a_duplicate_email_on_the_same_contract_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $payload = ['customer_id' => $customer->id, 'roles' => ['Model']];
        $this->addSigner($user, $contract->id, $payload)->assertCreated();

        $this->addSigner($user, $contract->id, $payload)
            ->assertStatus(409)
            ->assertJsonPath('error', ContractSigner::DUPLICATE_JOIN_ERROR);

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_a_customer_without_email_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => null,
        ]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Der Kunde braucht eine E-Mail-Adresse, bevor er Unterzeichner werden kann.');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_a_customer_without_name_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'name' => null,
        ]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Der Kunde braucht einen Namen, bevor er Unterzeichner werden kann.');

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_an_active_available_contract_accepts_a_signer(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertCreated()
            ->assertJsonPath('signer.status', 'invited');

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_the_authenticated_user_is_added_with_the_photographer_role(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model', 'Fotograf'],
        ]);

        $response = $this->addSelf($user, $contract->id);

        $response->assertCreated()
            ->assertJsonPath('signer.name', $user->name)
            ->assertJsonPath('signer.email', $user->email)
            ->assertJsonPath('signer.roles', ['Fotograf'])
            ->assertJsonPath('signer.status', 'invited');

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($signer->personal_token),
            (string) $response->json('sign_link'),
        );

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_an_existing_studio_role_keeps_its_spelling(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Fotografin', 'Model'],
        ]);

        $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('signer.roles', ['Fotografin']);

        $this->assertSame(['Fotografin', 'Model'], $contract->fresh()->available_roles);
    }

    public function test_the_photographer_role_is_appended_when_the_contract_has_none(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);

        $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('signer.roles', ['Fotograf']);

        $this->assertContains('Fotograf', $contract->fresh()->available_roles);
    }

    public function test_a_second_self_add_on_the_same_contract_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Fotograf'],
        ]);

        $this->addSelf($user, $contract->id)->assertCreated();
        $this->addSelf($user, $contract->id)
            ->assertStatus(409)
            ->assertJsonPath('error', ContractSigner::DUPLICATE_JOIN_ERROR);
    }

    public function test_the_personal_link_of_an_existing_signer_can_be_read_back(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'email' => 'link@example.test',
        ]);

        $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts/'.$contract->id.'/signers/'.$signer->id.'/link')
            ->assertOk()
            ->assertJsonPath('signer_id', $signer->id)
            ->assertJsonPath(
                'sign_link',
                BrandRegistry::frontendUrl(BrandRegistry::resolveFromContract($contract))
                    .'/contracts/sign/'.rawurlencode($signer->personal_token),
            );
    }

    public function test_creating_a_contract_adds_the_creator_as_signer(): void
    {
        $user = $this->createSuperAdmin();

        $response = $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts', [
                'available_roles' => ['Model'],
                'items' => [],
                'discounts' => [],
            ]);

        $response->assertCreated()
            ->assertJsonPath('contract.signers.0.email', $user->email)
            ->assertJsonPath('contract.signers.0.roles', ['Fotograf']);

        $this->assertContains('Fotograf', $response->json('contract.available_roles'));
        $signer = ContractSigner::query()->firstOrFail();
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($signer->personal_token),
            (string) $response->json('creator_sign_link'),
        );
    }

    public function test_creating_a_template_does_not_add_a_signer(): void
    {
        $user = $this->createSuperAdmin();

        $response = $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts', [
                'type' => 'template',
                'available_roles' => ['Model'],
                'expires_at' => now()->addMonth()->toIso8601String(),
                'items' => [],
                'discounts' => [],
            ]);

        $response->assertCreated()
            ->assertJsonPath('creator_sign_link', null);

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_no_signer_can_be_added_once_every_party_signed(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        ContractSigner::factory()->signed()->create(['contract_id' => $contract->id]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(403)
            ->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr geändert werden.');

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_a_template_instance_with_a_signer_rejects_another_one(): void
    {
        $user = $this->createSuperAdmin();
        $template = Contract::factory()->template()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $instance = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'template_id' => $template->id,
            'available_roles' => ['Model'],
        ]);
        ContractSigner::factory()->invited()->create(['contract_id' => $instance->id]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $instance->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Für Vorlagen-Instanzen wird nach der ersten Unterschrift geschlossen; weitere Unterzeichner sind nicht möglich.');

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_the_link_of_a_foreign_brand_contract_is_forbidden(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => 'test-brand',
            'available_roles' => ['Model'],
        ]);
        $signer = ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);

        $this->withHeaders($this->authHeaders($user))
            ->postJson("/api/management/contracts/{$contract->id}/signers/{$signer->id}/link")
            ->assertStatus(403)
            ->assertJsonPath('error', 'Forbidden (Brand Isolation)');
    }

    public function test_a_non_super_admin_cannot_use_the_signer_routes(): void
    {
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->invited()->create(['contract_id' => $contract->id]);
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => 'photographer']));
        $headers = $this->authHeaders($user);

        $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/signers", [
                'customer_id' => $customer->id,
                'roles' => ['Model'],
            ])->assertStatus(403);
        $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/signers/self")
            ->assertStatus(403);
        $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/signers/{$signer->id}/link")
            ->assertStatus(403);

        $this->assertSame(1, ContractSigner::query()->count());
    }
}
