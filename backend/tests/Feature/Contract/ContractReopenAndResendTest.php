<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Mail\ContractSignerInvitationMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\ContractWithdrawalRequest;
use App\Models\EaEntry;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpExecutionContext;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #531: reopen a prematurely closed contract into the draft state and
 * resend the personal invitation e-mail to an unsigned e-mail party.
 */
class ContractReopenAndResendTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();
    }

    public function test_title_is_stored_updated_and_returned(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);

        $created = $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts', [
                'title' => 'Herbstshooting 2026',
                'terms_html' => '<p>Vertragstext</p>',
                'items' => [['type' => 'item', 'description' => 'Shooting', 'qty' => 1, 'price' => 10000]],
                'discounts' => [],
            ])
            ->assertCreated()
            ->assertJsonPath('contract.title', 'Herbstshooting 2026');

        $id = (string) $created->json('contract.id');

        $this->withHeaders($this->authHeaders($admin))
            ->putJson('/api/management/contracts/'.$id, ['title' => 'Wintershooting 2026'])
            ->assertOk()
            ->assertJsonPath('contract.title', 'Wintershooting 2026');

        $this->withHeaders($this->authHeaders($admin))
            ->getJson('/api/management/contracts')
            ->assertOk()
            ->assertJsonFragment(['title' => 'Wintershooting 2026']);
    }

    public function test_title_only_update_on_an_active_contract_keeps_content_version_and_signatures(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);
        $contract = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'title' => 'Alter Titel',
            'content_version' => 3,
            'expires_at' => null,
        ]);
        $studio = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'email' => 'fotograf@example.com',
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'status' => 'signed',
            'signed_at' => now()->subDay(),
        ]);
        $customer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);

        $this->withHeaders($this->authHeaders($admin))
            ->putJson('/api/management/contracts/'.$contract->getKey(), ['title' => 'Neuer Titel'])
            ->assertOk()
            ->assertJsonPath('contract.title', 'Neuer Titel');

        $contract->refresh();
        $this->assertSame('Neuer Titel', $contract->title);
        $this->assertSame(3, $contract->content_version);
        $this->assertNull($contract->resign_deadline_at);
        $this->assertDatabaseHas('contract_signers', ['id' => $studio->getKey(), 'status' => 'signed']);
        $this->assertDatabaseHas('contract_signers', ['id' => $customer->getKey(), 'status' => 'joined']);
        $this->assertSame(0, ContractAuditLog::query()->where('contract_id', $contract->getKey())->count());
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_reopen_requires_authentication_and_super_admin(): void
    {
        $contract = Contract::factory()->create(['brand' => Brand::B2B, 'status' => 'closed']);

        $this->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertStatus(401);

        $this->withHeaders($this->authHeaders($this->createUser('admin', Brand::B2B->value)))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertStatus(403);
    }

    public function test_reopen_respects_brand_isolation(): void
    {
        $contract = Contract::factory()->create(['brand' => 'test-brand', 'status' => 'closed']);

        $this->withHeaders($this->authHeaders($this->createUser('super_admin', Brand::B2B->value)))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertStatus(403);

        $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertOk()
            ->assertJsonPath('contract.status', 'draft');
    }

    public function test_reopen_moves_a_closed_unsigned_contract_back_to_draft_and_preserves_accounting_markers(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);
        $contract = Contract::factory()->create([
            'brand' => Brand::B2B,
            'status' => 'closed',
            'title' => 'Versehentlich geschlossen',
            'contract_number' => '2026-0042',
            'invoiced_at' => now()->subDay(),
            'billing_details' => ['name' => 'Anna Kunde', 'email' => 'anna@example.com'],
            'parties_snapshot' => [['kind' => 'customer', 'name' => 'Anna Kunde']],
        ]);
        $studio = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'email' => 'fotograf@example.com',
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'status' => 'signed',
            'signed_at' => now()->subDay(),
        ]);
        $customer = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        $joinToken = $contract->join_token;

        $response = $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertOk()
            ->assertJsonPath('contract.status', 'draft')
            ->assertJsonPath('contract.title', 'Versehentlich geschlossen')
            ->assertJsonPath('contract.contract_number', '2026-0042');

        $this->assertSame(0, collect($response->json('contract.signers'))
            ->filter(static fn (array $signer): bool => $signer['status'] === 'signed')->count());

        $contract->refresh();
        $this->assertSame('draft', $contract->status);
        $this->assertSame('2026-0042', $contract->contract_number);
        $this->assertNotNull($contract->invoiced_at);
        $this->assertSame(['name' => 'Anna Kunde', 'email' => 'anna@example.com'], $contract->billing_details);
        $this->assertNull($contract->parties_snapshot);
        $this->assertSame($joinToken, $contract->join_token);
        $this->assertDatabaseHas('contract_signers', ['id' => $studio->getKey(), 'status' => 'joined', 'signed_at' => null]);
        $this->assertDatabaseHas('contract_signers', ['id' => $customer->getKey(), 'status' => 'joined']);

        $audit = ContractAuditLog::query()->where('contract_id', $contract->getKey())->latest('id')->firstOrFail();
        $this->assertSame('reopened', $audit->action);
        $this->assertSame(1, $audit->details['reset_signer_count']);
        $this->assertSame($admin->getKey(), $audit->details['actor_id']);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();

        // The reopened contract behaves like a draft: it can be edited and published again.
        $this->withHeaders($this->authHeaders($admin))
            ->putJson('/api/management/contracts/'.$contract->getKey(), ['title' => 'Korrigiertes Shooting'])
            ->assertOk()
            ->assertJsonPath('contract.title', 'Korrigiertes Shooting');

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/open')
            ->assertOk()
            ->assertJsonPath('contract.status', 'active');
    }

    public function test_reopen_derives_the_legacy_invoice_marker_and_prevents_a_second_invoice(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);
        $contract = Contract::factory()->create([
            'brand' => Brand::B2B,
            'status' => 'closed',
            'title' => 'Altvertrag vor V102',
            'items' => [['type' => 'item', 'description' => 'Shooting', 'qty' => 1, 'price' => 14900]],
            'discounts' => [],
            // A contract closed before V102 has an invoice snapshot but no marker.
            'invoiced_at' => null,
            'billing_details' => ['name' => 'Anna Kunde', 'email' => 'anna@example.com'],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'email' => 'fotograf@example.com',
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'status' => 'signed',
            'signed_at' => now()->subDay(),
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        $snapshot = InvoiceSnapshot::factory()->create([
            'brand' => Brand::B2B->value,
            'customer_details' => [
                'name' => 'Anna Kunde',
                'email' => 'anna@example.com',
                InvoiceSnapshot::CONTRACT_ID_KEY => (string) $contract->getKey(),
            ],
        ]);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/reopen')
            ->assertOk()
            ->assertJsonPath('contract.status', 'draft');

        $contract->refresh();
        $this->assertNotNull($contract->invoiced_at);
        $this->assertSame(
            $snapshot->created_at?->toIso8601String(),
            $contract->invoiced_at?->toIso8601String(),
        );
        $audit = ContractAuditLog::query()->where('contract_id', $contract->getKey())->latest('id')->firstOrFail();
        $this->assertSame('reopened', $audit->action);
        $this->assertTrue($audit->details['legacy_invoice_marker_synced']);

        // A foreign-brand snapshot must not be used to derive the marker.
        $foreign = Contract::factory()->create([
            'brand' => 'test-brand',
            'status' => 'closed',
            'invoiced_at' => null,
        ]);
        InvoiceSnapshot::factory()->create([
            'brand' => 'rp',
            'customer_details' => [InvoiceSnapshot::CONTRACT_ID_KEY => (string) $foreign->getKey()],
        ]);
        $this->withHeaders($this->authHeaders($this->createUser('super_admin', null)))
            ->postJson('/api/management/contracts/'.$foreign->getKey().'/reopen')
            ->assertOk();
        $this->assertNull($foreign->fresh()->invoiced_at);
        $foreignAudit = ContractAuditLog::query()->where('contract_id', $foreign->getKey())->latest('id')->firstOrFail();
        $this->assertFalse($foreignAudit->details['legacy_invoice_marker_synced']);

        $ordersBefore = Order::query()->count();
        $snapshotsBefore = InvoiceSnapshot::query()->count();
        $eaEntriesBefore = EaEntry::query()->count();

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/open')
            ->assertOk()
            ->assertJsonPath('contract.status', 'active');
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/close')
            ->assertOk()
            ->assertJsonPath('contract.status', 'closed');

        $this->assertSame($ordersBefore, Order::query()->count());
        $this->assertSame($snapshotsBefore, InvoiceSnapshot::query()->count());
        $this->assertSame($eaEntriesBefore, EaEntry::query()->count());
        $this->assertSame(
            $snapshot->created_at?->toIso8601String(),
            $contract->fresh()->invoiced_at?->toIso8601String(),
        );
    }

    public function test_reopen_rejects_malformed_non_uuid_id(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/not-a-uuid/reopen')
            ->assertNotFound();
    }

    public function test_reopen_rejects_final_withdrawn_and_non_closed_contracts(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);

        $draft = Contract::factory()->draft()->create(['brand' => Brand::B2B]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$draft->getKey().'/reopen')
            ->assertStatus(422);

        $active = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$active->getKey().'/reopen')
            ->assertStatus(422);

        $final = Contract::factory()->create(['brand' => Brand::B2B, 'status' => 'closed']);
        ContractSigner::factory()->create([
            'contract_id' => $final->getKey(),
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'signed',
        ]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$final->getKey().'/reopen')
            ->assertStatus(422)
            ->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht wieder geöffnet werden.');

        $withdrawn = Contract::factory()->create(['brand' => Brand::B2B, 'status' => 'closed']);
        ContractWithdrawalRequest::create([
            'brand' => Brand::B2B->value,
            'contract_id' => $withdrawn->getKey(),
            'contract_signer_id' => null,
            'channel' => 'electronic',
            'consumer_name' => 'Anna Kunde',
            'consumer_email' => 'anna@example.com',
            'contract_reference' => '2026-0042',
            'statement_text' => 'Ich widerrufe den Vertrag.',
            'status' => 'received',
            'received_at' => now(),
        ]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$withdrawn->getKey().'/reopen')
            ->assertStatus(422)
            ->assertJsonPath('error', 'Dieser Vertrag wurde widerrufen und kann nicht wieder geöffnet werden.');

        $this->assertDatabaseHas('contracts', ['id' => $final->getKey(), 'status' => 'closed']);
        $this->assertDatabaseHas('contracts', ['id' => $withdrawn->getKey(), 'status' => 'closed']);
    }

    public function test_resend_sends_invitation_only_for_unsigned_email_parties_of_active_contracts(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $emailParty = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        $linkParty = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Link Kunde',
            'email' => 'link@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_LINK,
        ]);
        $signedParty = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Signiert',
            'email' => 'signed@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/signers/'.$linkParty->getKey().'/resend')
            ->assertStatus(422);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/signers/'.$signedParty->getKey().'/resend')
            ->assertStatus(422);
        Mail::assertNothingQueued();

        $personalTokenBefore = $emailParty->fresh()->personal_token;
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$contract->getKey().'/signers/'.$emailParty->getKey().'/resend')
            ->assertOk()
            ->assertJsonPath('success', true);

        Mail::assertQueued(ContractSignerInvitationMail::class, 1);
        Mail::assertQueued(ContractSignerInvitationMail::class,
            static fn (ContractSignerInvitationMail $mail): bool => $mail->hasTo('anna@example.com')
                && $mail->signer->personal_token === $personalTokenBefore);
        $this->assertSame($personalTokenBefore, $emailParty->fresh()->personal_token);

        $draft = Contract::factory()->draft()->create(['brand' => Brand::B2B]);
        $draftSigner = ContractSigner::factory()->create([
            'contract_id' => $draft->getKey(),
            'email' => 'draft@example.com',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$draft->getKey().'/signers/'.$draftSigner->getKey().'/resend')
            ->assertStatus(422);

        $foreign = Contract::factory()->active()->create(['brand' => 'test-brand']);
        $foreignSigner = ContractSigner::factory()->create([
            'contract_id' => $foreign->getKey(),
            'email' => 'foreign@example.com',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$foreign->getKey().'/signers/'.$foreignSigner->getKey().'/resend')
            ->assertStatus(403);
    }

    public function test_resend_rejects_withdrawn_and_expired_active_contracts(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);

        $withdrawn = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $withdrawnSigner = ContractSigner::factory()->create([
            'contract_id' => $withdrawn->getKey(),
            'email' => 'withdrawn@example.com',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);
        ContractWithdrawalRequest::create([
            'brand' => Brand::B2B->value,
            'contract_id' => $withdrawn->getKey(),
            'contract_signer_id' => null,
            'channel' => 'electronic',
            'consumer_name' => 'Anna Kunde',
            'consumer_email' => 'anna@example.com',
            'contract_reference' => '2026-0042',
            'statement_text' => 'Ich widerrufe den Vertrag.',
            'status' => 'received',
            'received_at' => now(),
        ]);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$withdrawn->getKey().'/signers/'.$withdrawnSigner->getKey().'/resend')
            ->assertStatus(422)
            ->assertJsonPath('error', 'Der Vertrag wurde widerrufen und nimmt keine Unterschriften mehr an');

        $expired = Contract::factory()->active()->create([
            'brand' => Brand::B2B,
            'expires_at' => now()->subHour(),
        ]);
        $expiredSigner = ContractSigner::factory()->create([
            'contract_id' => $expired->getKey(),
            'email' => 'expired@example.com',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);

        $this->withHeaders($this->authHeaders($admin))
            ->postJson('/api/management/contracts/'.$expired->getKey().'/signers/'.$expiredSigner->getKey().'/resend')
            ->assertStatus(422)
            ->assertJsonPath('error', 'Der Vertragslink ist abgelaufen');

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_resend_is_forbidden_in_an_mcp_context(): void
    {
        $admin = $this->createUser('super_admin', Brand::B2B->value);
        $contract = Contract::factory()->active()->create(['brand' => Brand::B2B]);
        $emailParty = ContractSigner::factory()->create([
            'contract_id' => $contract->getKey(),
            'name' => 'Anna Kunde',
            'email' => 'anna@example.com',
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'status' => 'joined',
            'delivery' => ContractSigner::DELIVERY_EMAIL,
        ]);

        app(McpExecutionContext::class)->run(function () use ($admin, $contract, $emailParty): void {
            $this->withHeaders($this->authHeaders($admin))
                ->postJson('/api/management/contracts/'.$contract->getKey().'/signers/'.$emailParty->getKey().'/resend')
                ->assertStatus(422)
                ->assertJsonPath('error', 'Der Versand von E-Mails über MCP ist nicht erlaubt.');
        });

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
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
