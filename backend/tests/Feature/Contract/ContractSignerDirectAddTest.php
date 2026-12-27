<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractSignerInvitationMail;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Services\Contract\ContractPartiesService;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpToolDispatcher;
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

    /** @param  list<string>  $scopes */
    private function mcpToken(User $user, array $scopes): McpAccessToken
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user)[0];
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
            'company' => 'Müller GmbH',
            'street' => 'Hauptstraße 5',
            'zip' => '1010',
            'city' => 'Wien',
            'country' => 'Österreich',
            'uid' => 'ATU12345678',
        ]);

        $response = $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
            'delivery' => 'link',
        ]);

        $response->assertCreated()
            ->assertJsonPath('success', true)
            ->assertJsonPath('signer.contract_id', $contract->id)
            ->assertJsonPath('signer.name', 'Anna Müller')
            ->assertJsonPath('signer.email', 'anna@example.test')
            ->assertJsonPath('signer.delivery', 'link')
            ->assertJsonPath('signer.roles', [ContractSigner::CUSTOMER_ROLE])
            ->assertJsonPath('signer.status', 'invited')
            ->assertJsonPath('delivery', 'link')
            ->assertJsonPath('mail_sent', false)
            ->assertJsonMissingPath('signer.personal_token');
        $this->assertPrivateNoStore($response);

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('invited', $signer->status);
        $this->assertSame('anna@example.test', $signer->normalized_email);
        $this->assertNotNull($signer->join_scope_key);
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
        $this->assertSame($customer->id, $signer->customer_id);
        $this->assertSame('Müller GmbH', $signer->company);
        $this->assertSame('Hauptstraße 5', $signer->street);
        $this->assertSame('1010', $signer->zip);
        $this->assertSame('Wien', $signer->city);
        $this->assertSame('Österreich', $signer->country);
        $this->assertSame('ATU12345678', $signer->uid);
        $this->assertSame([ContractSigner::CUSTOMER_ROLE], $signer->roles);
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($signer->personal_token),
            (string) $response->json('sign_link'),
        );

        $customer->forceFill([
            'company' => 'Später geänderte Firma',
            'street' => 'Neue Straße 8',
        ])->save();
        $parties = app(ContractPartiesService::class)->forPayload($contract->fresh());
        $this->assertSame('Müller GmbH', $parties[0]['company']);
        $this->assertSame('Hauptstraße 5', $parties[0]['street']);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_email_delivery_is_the_default_when_the_customer_has_an_address(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertCreated()
            ->assertJsonPath('delivery', 'email')
            ->assertJsonPath('mail_sent', true)
            ->assertJsonPath('signer.delivery', 'email');

        Mail::assertQueued(ContractSignerInvitationMail::class, 1);
        Mail::assertQueued(
            ContractSignerInvitationMail::class,
            static fn (ContractSignerInvitationMail $mail): bool => $mail->hasTo('anna@example.test'),
        );
        Mail::assertNothingSent();
    }

    public function test_a_draft_stores_email_delivery_without_queueing(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        // The personal link is dead until the contract is opened, so the
        // stored choice must not trigger the invitation yet.
        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertCreated()
            ->assertJsonPath('delivery', 'email')
            ->assertJsonPath('mail_sent', false)
            ->assertJsonPath('signer.delivery', 'email');

        $this->assertSame('email', ContractSigner::query()->firstOrFail()->delivery);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_link_delivery_sends_no_mail(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
            'delivery' => 'link',
        ])->assertCreated()
            ->assertJsonPath('delivery', 'link')
            ->assertJsonPath('mail_sent', false)
            ->assertJsonPath('signer.delivery', 'link');

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_an_explicit_delivery_wins_over_the_address_default(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        // An address exists, but the staff explicitly chose link-only.
        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
            'delivery' => 'link',
        ])->assertCreated()->assertJsonPath('delivery', 'link');

        Mail::assertNothingQueued();
    }

    public function test_the_request_email_can_replace_a_missing_customer_address(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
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
            'email' => 'manual@example.test',
        ])->assertCreated()
            ->assertJsonPath('signer.email', 'manual@example.test')
            ->assertJsonPath('delivery', 'email')
            ->assertJsonPath('mail_sent', true);

        Mail::assertQueued(
            ContractSignerInvitationMail::class,
            static fn (ContractSignerInvitationMail $mail): bool => $mail->hasTo('manual@example.test'),
        );
        Mail::assertQueued(ContractSignerInvitationMail::class, 1);
    }

    public function test_a_customer_without_email_is_created_as_a_link_only_signer(): void
    {
        Mail::fake();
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
        ])->assertCreated()
            ->assertJsonPath('signer.email', null)
            ->assertJsonPath('delivery', 'link')
            ->assertJsonPath('mail_sent', false);

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertNull($signer->email);
        $this->assertNull($signer->normalized_email);
        $this->assertSame('link', $signer->delivery);
        $this->assertNotNull($signer->join_scope_key);
        Mail::assertNothingQueued();
    }

    public function test_a_second_addressless_party_with_the_same_name_is_rejected(): void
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
            'email' => null,
        ]);

        $payload = ['customer_id' => $customer->id, 'roles' => ['Model']];
        $this->addSigner($user, $contract->id, $payload)->assertCreated();

        // Without an address the identity unique index cannot collide, so the
        // same party must be rejected explicitly instead of duplicated.
        $this->addSigner($user, $contract->id, $payload)
            ->assertStatus(409)
            ->assertJsonPath('error', 'Für diesen Namen besteht bereits eine Vertragspartei ohne E-Mail-Adresse.');

        $this->assertSame(1, ContractSigner::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_email_delivery_without_an_address_is_rejected(): void
    {
        Mail::fake();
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
            'delivery' => 'email',
        ])->assertStatus(422)
            ->assertJsonPath('error', 'Für die E-Mail-Zustellung ist eine E-Mail-Adresse erforderlich.');

        $this->assertDatabaseCount('contract_signers', 0);
        Mail::assertNothingQueued();
    }

    public function test_mcp_delivery_link_adds_the_signer_without_mail(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        $result = app(McpToolDispatcher::class)->call(
            $this->mcpToken($user, ['contract.signer.add']),
            'contract.signer.add',
            [
                'id' => $contract->id,
                'customer_id' => $customer->id,
                'delivery' => 'link',
            ],
        );

        $this->assertArrayNotHasKey('isError', $result);
        $this->assertSame('ok', $result['structuredContent']['status']);
        $this->assertSame('link', $result['structuredContent']['result']['delivery']);
        $this->assertFalse($result['structuredContent']['result']['mail_sent']);
        $this->assertNotNull($result['structuredContent']['result']['sign_link']);
        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('link', $signer->delivery);
        $this->assertSame([ContractSigner::CUSTOMER_ROLE], $signer->roles);
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
        Mail::assertNothingQueued();
    }

    public function test_mcp_delivery_email_stores_the_channel_without_sending(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $customer = Customer::factory()->create([
            'brand' => Brand::B2B,
            'email' => 'anna@example.test',
        ]);

        $result = app(McpToolDispatcher::class)->call(
            $this->mcpToken($user, ['contract.signer.add']),
            'contract.signer.add',
            [
                'id' => $contract->id,
                'customer_id' => $customer->id,
                'delivery' => 'email',
            ],
        );

        // D-140: MCP records the choice but never queues the invitation.
        $this->assertArrayNotHasKey('isError', $result);
        $this->assertSame('ok', $result['structuredContent']['status']);
        $this->assertSame('email', $result['structuredContent']['result']['delivery']);
        $this->assertFalse($result['structuredContent']['result']['mail_sent']);
        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('email', $signer->delivery);
        $this->assertSame([ContractSigner::CUSTOMER_ROLE], $signer->roles);
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_mcp_self_add_uses_link_delivery_without_sending_mail(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);

        $result = app(McpToolDispatcher::class)->call(
            $this->mcpToken($user, ['contract.signer.add']),
            'contract.signer.add_self',
            ['id' => $contract->id],
        );

        $this->assertArrayNotHasKey('isError', $result);
        $this->assertSame('ok', $result['structuredContent']['status']);
        $this->assertSame('link', $result['structuredContent']['result']['delivery']);
        $this->assertFalse($result['structuredContent']['result']['mail_sent']);
        $this->assertNotEmpty($result['structuredContent']['result']['sign_link']);

        $signer = ContractSigner::query()->sole();
        $this->assertSame(ContractSigner::DELIVERY_LINK, $signer->delivery);
        $this->assertFalse($signer->shouldReceiveMail());
        $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->party_kind);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_mcp_personal_signer_links_are_distinct_and_scoped_to_each_signer(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        $first = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Erster Kunde',
            'email' => 'first@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $second = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Zweiter Kunde',
            'email' => 'second@example.test',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
        ]);
        $token = $this->mcpToken($user, ['contract.signer.add']);
        $dispatcher = app(McpToolDispatcher::class);

        $firstResult = $dispatcher->call($token, 'contract.signer.link', [
            'id' => $contract->id,
            'signer_id' => $first->id,
        ]);
        $secondResult = $dispatcher->call($token, 'contract.signer.link', [
            'id' => $contract->id,
            'signer_id' => $second->id,
        ]);
        $firstPayload = $firstResult['structuredContent']['result'];
        $secondPayload = $secondResult['structuredContent']['result'];

        $this->assertSame($first->id, $firstPayload['signer_id']);
        $this->assertSame($second->id, $secondPayload['signer_id']);
        $this->assertStringContainsString(
            rawurlencode($first->personal_token),
            $firstPayload['sign_link'],
        );
        $this->assertStringContainsString(
            rawurlencode($second->personal_token),
            $secondPayload['sign_link'],
        );
        $this->assertNotSame($firstPayload['sign_link'], $secondPayload['sign_link']);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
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

        // The personal link is the credential and must sign regardless of
        // whether the invitation was delivered by mail or shown as a link.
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

    public function test_a_role_outside_the_available_roles_is_ignored_and_the_party_is_kunde(): void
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
        ])->assertCreated()
            ->assertJsonPath('signer.roles', [ContractSigner::CUSTOMER_ROLE]);

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame(ContractSigner::PARTY_CUSTOMER, $signer->party_kind);
        $this->assertSame(['Kunde'], $contract->fresh()->available_roles);
    }

    public function test_multiple_roles_are_ignored_when_not_allowed(): void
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
        ])->assertCreated()
            ->assertJsonPath('signer.roles', [ContractSigner::CUSTOMER_ROLE]);

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_legacy_multiple_roles_are_ignored_when_configured(): void
    {
        Mail::fake();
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
            ->assertJsonPath('signer.roles', [ContractSigner::CUSTOMER_ROLE]);

        $this->assertSame(1, ContractSigner::query()->count());
    }

    public function test_a_duplicate_email_on_the_same_contract_is_rejected(): void
    {
        Mail::fake();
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
        $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->party_kind);
        $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->partyKind());
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($signer->personal_token),
            (string) $response->json('sign_link'),
        );

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_the_self_added_studio_party_uses_link_delivery_without_queueing_an_invitation(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model', 'Fotograf'],
        ]);

        $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('delivery', 'link')
            ->assertJsonPath('mail_sent', false)
            ->assertJsonPath('signer.delivery', 'link')
            ->assertJsonPath('signer.roles', ['Fotograf']);

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame('link', $signer->delivery);
        $this->assertSame((string) $user->email, $signer->email);
        $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->party_kind);
        $this->assertSame(['Fotograf'], $signer->roles);
        $this->assertFalse($signer->shouldReceiveMail());

        Mail::assertNothingQueued();
    }

    public function test_the_studio_party_always_signs_as_fotograf_and_keeps_legacy_roles(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Fotografin', 'Model'],
        ]);

        $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('signer.roles', ['Fotograf']);

        $this->assertSame(['Fotografin', 'Model'], $contract->fresh()->available_roles);
    }

    public function test_adding_the_studio_party_does_not_touch_the_contract_role_list(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);

        $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('signer.roles', ['Fotograf']);

        $this->assertSame(['Model'], $contract->fresh()->available_roles);
    }

    public function test_a_second_self_add_returns_the_existing_party_and_link(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Fotograf'],
        ]);

        $first = $this->addSelf($user, $contract->id)->assertCreated();
        $signer = ContractSigner::query()->sole();

        $second = $this->addSelf($user, $contract->id)
            ->assertCreated()
            ->assertJsonPath('signer.id', $signer->id)
            ->assertJsonPath('sign_link', $first->json('sign_link'));

        $this->assertSame(1, ContractSigner::query()
            ->where('contract_id', $contract->id)
            ->where('party_kind', ContractSigner::PARTY_PHOTOGRAPHER)
            ->count());
        $this->assertSame('link', $second->json('delivery'));
        Mail::assertNothingQueued();
    }

    public function test_store_self_returns_the_automatically_created_creator_party_idempotently(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $created = $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts', [
                'items' => [],
                'discounts' => [],
            ])
            ->assertCreated();

        $contractId = (string) $created->json('contract.id');
        $creator = ContractSigner::query()
            ->where('contract_id', $contractId)
            ->where('party_kind', ContractSigner::PARTY_PHOTOGRAPHER)
            ->sole();
        $creatorLink = $created->json('creator_sign_link');

        $response = $this->addSelf($user, $contractId)
            ->assertCreated()
            ->assertJsonPath('signer.id', $creator->id)
            ->assertJsonPath('signer.delivery', 'email')
            ->assertJsonPath('delivery', 'email')
            ->assertJsonPath('sign_link', $creatorLink);

        $this->assertSame(1, ContractSigner::query()
            ->where('contract_id', $contractId)
            ->where('party_kind', ContractSigner::PARTY_PHOTOGRAPHER)
            ->count());
        $this->assertStringContainsString(
            '/contracts/sign/'.rawurlencode($creator->personal_token),
            (string) $response->json('sign_link'),
        );
        Mail::assertNothingQueued();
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

        $response = $this->withHeaders($this->authHeaders($user))
            ->postJson('/api/management/contracts/'.$contract->id.'/signers/'.$signer->id.'/link')
            ->assertOk()
            ->assertJsonPath('signer_id', $signer->id)
            ->assertJsonPath(
                'sign_link',
                BrandRegistry::frontendUrl(BrandRegistry::resolveFromContract($contract))
                    .'/contracts/sign/'.rawurlencode($signer->personal_token),
            );
        $this->assertPrivateNoStore($response);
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
            ->assertJsonPath('contract.signers.0.roles', ['Fotograf'])
            // Legacy role input is accepted but never written; the fixed
            // default keeps old readers working.
            ->assertJsonPath('contract.available_roles', ['Fotograf', 'Kunde']);
        $this->assertPrivateNoStore($response);

        $signer = ContractSigner::query()->firstOrFail();
        $this->assertSame(ContractSigner::PARTY_PHOTOGRAPHER, $signer->party_kind);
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
        $this->assertPrivateNoStore($response);

        $this->assertDatabaseCount('contract_signers', 0);
    }

    public function test_no_signer_can_be_added_once_every_party_signed(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
        ]);
        // Finality requires a customer party (#509): creator and customer signed.
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'signed_at' => now()->subMinute(),
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'signed_at' => now(),
        ]);
        $customer = Customer::factory()->create(['brand' => Brand::B2B]);

        $this->addSigner($user, $contract->id, [
            'customer_id' => $customer->id,
            'roles' => ['Model'],
        ])->assertStatus(403)
            ->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr geändert werden.');

        $this->assertSame(2, ContractSigner::query()->count());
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
