<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Exceptions\ContractCloseConflictException;
use App\Mail\ContractClosedMail;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractSigner;
use App\Models\Customer;
use App\Models\ModelProfile;
use App\Models\Role;
use App\Models\User;
use App\Services\ContractPricingService;
use App\Support\BrandRegistry;
use App\Support\ContractLegalClassification;
use App\Support\PersistedMoney;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ContractControllerTest extends TestCase
{
    use RefreshDatabase;

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'super_admin']);
        $user->roles()->attach($role);

        return $user;
    }

    private function createAdmin(): User
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'admin']);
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

    public function test_creating_a_contract_serializes_an_explicit_identity_source(): void
    {
        $user = $this->createSuperAdmin();
        $source = Customer::factory()->create(['brand' => Brand::B2B, 'name' => 'Anna Müller']);
        ModelProfile::factory()->create([
            'customer_id' => $source->getKey(),
            'age_proof_path' => 'model-age-proofs/x/proof.png',
            'age_proof_uploaded_at' => now(),
        ]);

        $response = $this->withHeaders($this->authHeaders($user))->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'identity_document_required' => true,
            'identity_document_source_customer_id' => $source->getKey(),
        ]);

        $response->assertCreated()
            ->assertJsonPath('contract.identity_document_source.customer_id', $source->getKey())
            ->assertJsonPath('contract.identity_document_source.has_model_age_proof', true)
            ->assertJsonPath('contract.identity_document_source.has_identity_document', false);
        $this->assertStringNotContainsString('model-age-proofs', $response->getContent());
    }

    public function test_a_foreign_brand_identity_source_is_rejected(): void
    {
        $user = $this->createSuperAdmin();
        $source = Customer::factory()->create(['brand' => 'test-brand']);

        $this->withHeaders($this->authHeaders($user))->postJson('/api/management/contracts', [
            'identity_document_required' => true,
            'identity_document_source_customer_id' => $source->getKey(),
        ])->assertStatus(422);

        $this->assertDatabaseCount('contracts', 0);
    }

    public function test_index_filters_by_brand(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        Contract::factory()->create(['brand' => Brand::B2B]);
        Contract::factory()->create(['brand' => Brand::B2B]);
        Contract::factory()->create(['brand' => 'test-brand']);

        $response = $this->withHeaders($headers)->getJson('/api/management/contracts');
        $response->assertStatus(200);
        $this->assertCount(2, $response->json());
    }

    public function test_store_persists_brand(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'terms_html' => '<p>Test</p>',
            'items' => [],
            'discounts' => [],
        ]);

        $response->assertStatus(201);
        $this->assertDatabaseHas('contracts', [
            'brand' => 'rp',
            'status' => 'draft',
        ]);
    }

    public function test_store_sanitizes_terms_html_before_it_reaches_the_signed_pdf(): void
    {
        // F7: terms_html is rendered raw ({!! !!}) into the signed contract
        // PDF, so script/event-handler payloads must already be stripped
        // when the row is saved — client-side sanitising is not a boundary.
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'terms_html' => '<p>Erlaubt</p><script>alert(1)</script><p onclick="alert(2)">Text</p><img src="x" onerror="alert(3)">',
            'items' => [],
            'discounts' => [],
        ]);

        $response->assertStatus(201);
        $stored = (string) Contract::query()->firstOrFail()->terms_html;
        $this->assertStringContainsString('<p>Erlaubt</p>', $stored);
        $this->assertStringContainsString('Text', $stored);
        $this->assertStringNotContainsString('<script', $stored);
        $this->assertStringNotContainsString('onclick', $stored);
        $this->assertStringNotContainsString('onerror', $stored);
        $this->assertStringNotContainsString('<img', $stored);
        $this->assertStringNotContainsString('alert(1)', $stored);
    }

    public function test_update_sanitizes_terms_html_before_it_reaches_the_signed_pdf(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B, 'terms_html' => '<p>Original</p>']);

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'terms_html' => '<p>Neu</p><script>alert(1)</script><a href="https://example.com" onclick="alert(2)">Link</a>',
        ]);

        $response->assertStatus(200);
        $stored = (string) $contract->fresh()->terms_html;
        $this->assertStringContainsString('<p>Neu</p>', $stored);
        $this->assertStringContainsString('https://example.com', $stored);
        $this->assertStringNotContainsString('<script', $stored);
        $this->assertStringNotContainsString('onclick', $stored);
        $this->assertStringNotContainsString('alert(1)', $stored);
        $this->assertStringNotContainsString('Original', $stored);
    }

    public function test_store_response_exposes_a_portal_url_for_the_created_contract(): void
    {
        config()->set('app.frontend_url', 'https://portal.example.test/');
        $user = $this->createSuperAdmin();

        $response = $this->withHeaders($this->authHeaders($user))->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'terms_html' => '<p>Test</p>',
            'items' => [],
            'discounts' => [],
        ]);

        $response->assertStatus(201);
        $id = (string) $response->json('contract.id');
        $this->assertNotSame('', $id);
        $this->assertSame(
            'https://portal.example.test/admin-contracts?contract='.rawurlencode($id),
            $response->json('contract.portal_url'),
        );
    }

    public function test_store_rejects_mixed_item_and_discount_placement_before_persistence(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => [[
                'type' => 'discount_percent',
                'description' => 'Nicht erlaubt',
                'notes' => '',
                'qty' => 1,
                'price' => 1000,
            ]],
            'discounts' => [],
        ]);

        $response->assertStatus(422);
        $this->assertDatabaseCount('contracts', 0);
    }

    public function test_store_rejects_integer_like_contract_prices_before_persistence(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => [[
                'type' => 'item',
                'description' => 'Leistung',
                'qty' => 1,
                'price' => '1000',
            ]],
        ]);

        $response->assertStatus(422);
        $this->assertDatabaseCount('contracts', 0);
    }

    /**
     * @return array<string, array{0: list<array<string, mixed>>, 1: list<array<string, mixed>>}>
     */
    public static function pricingOverflowPayloadProvider(): array
    {
        $maximum = ContractPricingService::MAX_SAFE_INTEGER;

        return [
            'product overflow' => [
                [[
                    'type' => 'item',
                    'description' => 'Produkt',
                    'qty' => 2,
                    'price' => $maximum,
                ]],
                [],
            ],
            'running total overflow' => [
                [
                    [
                        'type' => 'item',
                        'description' => 'Summenlauf 1',
                        'qty' => 1,
                        'price' => $maximum,
                    ],
                    [
                        'type' => 'item',
                        'description' => 'Summenlauf 2',
                        'qty' => 1,
                        'price' => 1,
                    ],
                ],
                [],
            ],
            'percentage overflow' => [
                [[
                    'type' => 'item',
                    'description' => 'Basis',
                    'qty' => 1,
                    'price' => $maximum,
                ]],
                [[
                    'type' => 'discount_percent',
                    'description' => 'Überlauf',
                    'price' => $maximum,
                ]],
            ],
        ];
    }

    #[DataProvider('pricingOverflowPayloadProvider')]
    public function test_store_rejects_authoritative_pricing_overflow_before_persistence(
        array $items,
        array $discounts,
    ): void {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => $items,
            'discounts' => $discounts,
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('items');
        $this->assertDatabaseCount('contracts', 0);
    }

    #[DataProvider('pricingOverflowPayloadProvider')]
    public function test_update_rejects_authoritative_pricing_overflow_before_mutation(
        array $items,
        array $discounts,
    ): void {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Original',
                'qty' => 1,
                'price' => 100,
            ]],
            'discounts' => [],
        ]);
        $originalItems = $contract->items;

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'items' => $items,
            'discounts' => $discounts,
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('items');
        $contract->refresh();
        $this->assertSame($originalItems, $contract->items);
        $this->assertSame(0, $contract->content_version);
    }

    public function test_store_accepts_the_persisted_money_ceiling_boundary(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $boundary = PersistedMoney::MAX_CENTS;

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => [[
                'type' => 'item',
                'description' => 'Grenzwert',
                'qty' => 1,
                'price' => $boundary,
            ]],
            'discounts' => [],
        ]);

        $response->assertStatus(201);
        $this->assertSame([[
            'type' => 'item',
            'description' => 'Grenzwert',
            'qty' => 1,
            'price' => $boundary,
        ]], Contract::query()->where('status', 'draft')->sole()->items);
    }

    public function test_store_rejects_persisted_money_overflow_without_persistence(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
            'items' => [[
                'type' => 'item',
                'description' => 'Zu groß',
                'qty' => 1,
                'price' => PersistedMoney::MAX_CENTS + 1,
            ]],
            'discounts' => [],
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('items');
        $this->assertDatabaseCount('contracts', 0);
    }

    public function test_open_rejects_persisted_money_overflow_without_changing_contract_state(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'type' => 'contract',
            'status' => 'draft',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Zu groß',
                'qty' => 1,
                'price' => PersistedMoney::MAX_CENTS + 1,
            ]],
            'discounts' => [],
            'join_token' => null,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");

        $response->assertStatus(422);
        $contract->refresh();
        $this->assertSame('draft', $contract->status);
        $this->assertNull($contract->join_token);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
    }

    public function test_close_rejects_persisted_money_overflow_without_partial_accounting_state(): void
    {
        Mail::fake();
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'type' => 'contract',
            'status' => 'active',
            'brand' => Brand::B2B,
            'billing_details' => ['email' => 'boundary@example.com'],
            'items' => [[
                'type' => 'item',
                'description' => 'Zu groß',
                'qty' => 1,
                'price' => PersistedMoney::MAX_CENTS + 1,
            ]],
            'discounts' => [],
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/close");

        $response->assertStatus(422);
        $contract->refresh();
        $this->assertSame('active', $contract->status);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
    }

    public function test_partial_update_keeps_omitted_snapshot_arrays_and_canonicalizes_both_partitions(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Leistung',
                'notes' => '',
                'qty' => 2,
                'price' => 5000,
            ]],
            'discounts' => [[
                'type' => 'discount_fixed',
                'description' => 'Rabatt',
                'notes' => '',
                'price' => 500,
            ]],
        ]);

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'items' => [[
                'type' => 'item',
                'description' => 'Aktualisierte Leistung',
                'notes' => '',
                'qty' => 1,
                'price' => 8000,
            ]],
        ]);

        $response->assertOk();
        $response->assertJsonPath('contract.items.0.price', 8000);
        $response->assertJsonPath('contract.discounts.0.price', 500);
        $stored = $contract->fresh();
        $this->assertSame([[
            'type' => 'item',
            'description' => 'Aktualisierte Leistung',
            'notes' => '',
            'qty' => 1,
            'price' => 8000,
        ]], $stored->items);
        $this->assertSame([[
            'type' => 'discount_fixed',
            'description' => 'Rabatt',
            'notes' => '',
            'price' => 500,
        ]], $stored->discounts);
    }

    public function test_update_fails_closed_when_a_legacy_mixed_snapshot_would_be_reordered(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'items' => [
                ['type' => 'discount_percent', 'description' => 'Rabatt', 'price' => 1000],
                ['type' => 'item', 'description' => 'Leistung', 'qty' => 1, 'price' => 10000],
            ],
            'discounts' => [],
        ]);

        // The legacy read path preserves source order, so the percentage is
        // applied to a zero base and the authoritative total is 10000.
        $show = $this->withHeaders($headers)->getJson("/api/management/contracts/{$contract->id}");
        $show->assertOk();
        $show->assertJsonPath('contract.total', 10000);

        $beforeItems = $contract->items;
        $beforeDiscounts = $contract->discounts;
        $beforeVersion = $contract->content_version;

        // A full editor save always sends the canonical partitions. Moving the
        // discount after the item would silently change the total to 9000.
        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'items' => [
                ['type' => 'item', 'description' => 'Leistung', 'qty' => 1, 'price' => 10000],
            ],
            'discounts' => [
                ['type' => 'discount_percent', 'description' => 'Rabatt', 'price' => 1000],
            ],
        ]);

        $response->assertStatus(422)->assertJsonValidationErrors('items');
        $contract->refresh();
        $this->assertSame($beforeItems, $contract->items);
        $this->assertSame($beforeDiscounts, $contract->discounts);
        $this->assertSame($beforeVersion, $contract->content_version);
    }

    public function test_management_contract_never_exposes_a_signer_personal_token(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'must-not-leak-token',
            'status' => 'joined',
        ]);
        ContractAuditLog::factory()->create([
            'contract_id' => $contract->id,
            'contract_signer_id' => $signer->id,
            'action' => 'signed',
            'details' => ['early_performance' => ['requested' => true, 'acknowledged' => false]],
        ]);

        $show = $this->withHeaders($headers)->getJson("/api/management/contracts/{$contract->id}");
        $show->assertOk();
        $this->assertArrayNotHasKey('personal_token', $show->json('contract.signers.0'));
        $show->assertJsonPath('contract.signers.0.early_performance_requested', true);
        $show->assertJsonPath('contract.signers.0.early_performance_acknowledged', false);

        $index = $this->withHeaders($headers)->getJson('/api/management/contracts');
        $index->assertOk();

        $this->assertStringNotContainsString('must-not-leak-token', $show->getContent());
        $this->assertStringNotContainsString('must-not-leak-token', $index->getContent());
    }

    public function test_management_contract_serializations_with_a_live_join_token_are_private_no_store(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $joinToken = 'live-management-join-token';
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'join_token' => $joinToken,
        ]);

        $index = $this->withHeaders($headers)->getJson('/api/management/contracts')->assertOk();
        $this->assertPrivateNoStore($index);
        $this->assertSame($joinToken, $index->json('0.join_token'));

        $show = $this->withHeaders($headers)->getJson("/api/management/contracts/{$contract->id}")->assertOk();
        $this->assertPrivateNoStore($show);
        $this->assertSame($joinToken, $show->json('contract.join_token'));

        $update = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'terms_html' => '<p>Updated terms</p>',
        ])->assertOk();
        $this->assertPrivateNoStore($update);
        $this->assertSame($joinToken, $update->json('contract.join_token'));
        $this->assertSame($joinToken, $contract->fresh()->join_token);
    }

    public function test_management_contract_exposes_the_derived_billing_recipient(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B]);
        $customer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'name' => 'Anna Model',
            'email' => 'anna@example.com',
            'status' => 'joined',
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'party_kind' => ContractSigner::PARTY_PHOTOGRAPHER,
            'roles' => [ContractSigner::SELF_ROLE_FALLBACK],
            'status' => 'joined',
        ]);

        $show = $this->withHeaders($headers)->getJson("/api/management/contracts/{$contract->id}");
        $show->assertOk();
        $show->assertJsonPath('contract.has_customer_party', true);
        $show->assertJsonPath('contract.customer_party_count', 1);
        $show->assertJsonPath('contract.billing_recipient.signer_id', $customer->id);
        $show->assertJsonPath('contract.billing_recipient.name', 'Anna Model');
        $show->assertJsonPath('contract.billing_recipient.email', 'anna@example.com');
    }

    public function test_active_contract_content_and_version_are_persisted_atomically(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'terms_html' => '<p>Original</p>',
            'content_version' => 0,
        ]);

        // Fail exactly between the content UPDATE and the version increment.
        // Without a single transaction the content write would already be
        // committed and only the version would be lost.
        $thrown = false;
        Contract::updated(function (Contract $updatedContract) use ($contract, &$thrown): void {
            if ($thrown || $updatedContract->getKey() !== $contract->getKey()) {
                return;
            }

            $thrown = true;
            throw new \RuntimeException('simulated failure between content and version');
        });

        $this->withoutExceptionHandling();

        try {
            $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
                'terms_html' => '<p>Changed</p>',
            ]);
            $this->fail('Expected the simulated failure to propagate.');
        } catch (\RuntimeException $exception) {
            $this->assertSame('simulated failure between content and version', $exception->getMessage());
        } finally {
            Event::forget('eloquent.updated: '.Contract::class);
        }

        $contract->refresh();
        $this->assertSame('<p>Original</p>', $contract->terms_html);
        $this->assertSame(0, $contract->content_version);
    }

    public function test_non_super_admin_cannot_create(): void
    {
        $user = $this->createAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => ['Model'],
        ]);

        $response->assertStatus(403);
    }

    public function test_can_show_contract(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['brand' => Brand::B2B]);

        $response = $this->withHeaders($headers)->getJson("/api/management/contracts/{$contract->id}");
        $response->assertStatus(200);
        $response->assertJsonPath('contract.id', $contract->id);
    }

    public function test_update_draft_never_rewrites_legacy_roles(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
            // Pin the factory's random flag so the assertion below proves the
            // update did not write it (#508).
            'allow_multiple_roles_per_signer' => false,
        ]);

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'available_roles' => ['Model', 'Fotograf'],
            'allow_multiple_roles_per_signer' => true,
        ]);

        $response->assertStatus(200);
        // Legacy role metadata is accepted but never written (#508).
        $this->assertSame(['Model'], $contract->fresh()->available_roles);
        $this->assertFalse((bool) $contract->fresh()->allow_multiple_roles_per_signer);
    }

    public function test_cannot_update_fully_signed_active_contract(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);
        // Since #509 finality needs a customer party: the creator's signature
        // alone keeps the contract editable, so both parties sign here.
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

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'available_roles' => ['Model'],
        ]);

        $response->assertStatus(403)
            ->assertJsonPath('error', 'Alle Parteien haben unterschrieben. Der Vertrag ist endgültig und kann nicht mehr bearbeitet werden.');
    }

    public function test_open_contract_generates_join_link(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $response->assertStatus(200);
        $this->assertPrivateNoStore($response);
        $response->assertJsonPath('success', true);
        $response->assertJsonPath('contract.status', 'active');
        $this->assertNotNull($response->json('contract.join_token'));
        $this->assertStringContainsString('/contracts/join/', $response->json('join_link'));
    }

    public function test_open_consumer_contract_assigns_number_and_freezes_instruction(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
            'is_consumer_contract' => true,
            'contract_number' => null,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");

        $response->assertStatus(200);
        $fresh = $contract->fresh();
        $this->assertSame('active', $fresh->status);
        $this->assertNotNull($fresh->join_token);
        $this->assertMatchesRegularExpression('/^\d{4}-0001$/', (string) $fresh->contract_number);
        $this->assertNotNull($fresh->withdrawal_instruction_text);
        $this->assertNotNull($fresh->withdrawal_model_form_text);
    }

    public function test_open_rolls_back_state_and_number_when_publish_save_fails(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'available_roles' => ['Model'],
            'legal_classification' => ContractLegalClassification::CONSUMER_DISTANCE,
            'is_consumer_contract' => true,
            'contract_number' => null,
            'join_token' => null,
        ]);

        $fail = true;
        Event::listen('eloquent.saving: '.Contract::class, function (Contract $candidate) use (&$fail): void {
            if ($fail && $candidate->status === 'active' && $candidate->contract_number !== null) {
                $fail = false;

                throw new \RuntimeException('simulated publish failure');
            }
        });

        $this->withoutExceptionHandling();
        try {
            $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
            $this->fail('Expected the publish save to fail.');
        } catch (\RuntimeException $exception) {
            $this->assertSame('simulated publish failure', $exception->getMessage());
        }
        $this->withExceptionHandling();

        $fresh = $contract->fresh();
        $this->assertSame('draft', $fresh->status);
        $this->assertNull($fresh->join_token);
        $this->assertNull($fresh->contract_number);
        $this->assertNull($fresh->withdrawal_instruction_text);
        $this->assertSame(0, DB::table('contract_number_sequences')->count());

        $retry = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $retry->assertStatus(200);
        $this->assertMatchesRegularExpression('/^\d{4}-0001$/', (string) $contract->fresh()->contract_number);
    }

    public function test_management_contract_reads_omit_frozen_statutory_texts(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'withdrawal_instruction_text' => 'Eingefrorene Belehrung',
            'withdrawal_model_form_text' => 'Eingefrorenes Formular',
        ]);

        $index = $this->withHeaders($headers)->getJson('/api/management/contracts')->assertOk();
        $this->assertArrayNotHasKey('withdrawal_instruction_text', $index->json('0'));
        $this->assertArrayNotHasKey('withdrawal_model_form_text', $index->json('0'));

        $this->withHeaders($headers)
            ->getJson("/api/management/contracts/{$contract->id}")
            ->assertOk()
            ->assertJsonMissingPath('contract.withdrawal_instruction_text')
            ->assertJsonMissingPath('contract.withdrawal_model_form_text');
    }

    public function test_can_open_contract_without_roles(): void
    {
        // #508: joining no longer requires a role, so an empty legacy role
        // list must not block publishing the join link.
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'available_roles' => [],
            'join_token' => null,
            'brand' => Brand::B2B,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");

        $response->assertOk();
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'active',
        ]);
        $this->assertNotNull($contract->fresh()->join_token);
    }

    public function test_creating_contract_without_roles_uses_the_fixed_default(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'available_roles' => [],
        ]);

        $response->assertCreated()
            ->assertJsonPath('contract.available_roles', ['Fotograf', 'Kunde']);
        $this->assertDatabaseCount('contracts', 1);
    }

    public function test_close_active_contract(): void
    {
        Mail::fake();

        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'billing_details' => [
                'name' => 'Legacy Empfänger',
                'email' => 'legacy-close@example.com',
            ],
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/close");
        $response->assertStatus(200);

        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'closed',
        ]);
    }

    public function test_repeated_management_close_is_idempotent(): void
    {
        Mail::fake();

        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Manueller Abschluss',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => [
                'name' => 'Rechnung',
                'email' => 'management-close@example.com',
            ],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'email' => 'management-close@example.com',
            'party_kind' => ContractSigner::PARTY_CUSTOMER,
            'roles' => [ContractSigner::CUSTOMER_ROLE],
            'status' => 'signed',
        ]);

        $first = $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/close");
        $first->assertOk();

        $second = $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/close");
        $second->assertOk();

        $this->assertDatabaseCount('orders', 1);
        $this->assertDatabaseCount('invoice_snapshots', 1);
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'closed',
        ]);
        Mail::assertQueued(ContractClosedMail::class, 1);
    }

    public function test_close_transition_conflict_returns_a_generic_retryable_response(): void
    {
        Mail::fake();

        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [[
                'type' => 'item',
                'description' => 'Konkurrenz',
                'notes' => '',
                'qty' => 1,
                'price' => 10000,
            ]],
            'discounts' => [],
            'billing_details' => ['email' => 'close-conflict@example.com'],
        ]);
        $competingWriterRan = false;
        $targetReadCount = 0;

        // Deterministically model a competing conditional writer after the
        // close service has entered its locked-read boundary. The first target
        // read is the controller's pre-lock lookup; the second is the service's
        // row-lock read.
        Contract::retrieved(function (Contract $loadedContract) use ($contract, &$competingWriterRan, &$targetReadCount): void {
            if ($loadedContract->getKey() !== $contract->getKey()) {
                return;
            }

            $targetReadCount++;
            if ($competingWriterRan || $targetReadCount !== 2) {
                return;
            }

            $competingWriterRan = true;
            DB::table('contracts')
                ->where('id', $contract->getKey())
                ->where('status', 'active')
                ->update(['status' => 'cancelled']);
        });

        $response = $this->withHeaders($headers)
            ->postJson("/api/management/contracts/{$contract->id}/close");

        $response->assertStatus(409);
        $response->assertJson([
            'error' => ContractCloseConflictException::RETRY_MESSAGE,
        ]);
        $this->assertTrue($competingWriterRan);
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'cancelled',
        ]);
        $this->assertDatabaseCount('orders', 0);
        $this->assertDatabaseCount('invoice_snapshots', 0);
        Mail::assertNothingQueued();
    }

    public function test_cannot_close_draft_contract(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/close");
        $response->assertStatus(400);
    }

    public function test_cannot_open_already_active_contract(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $response->assertStatus(400);
    }

    public function test_can_update_active_contract_without_signatures(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B, 'terms_html' => '<p>Original</p>']);

        $response = $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'terms_html' => '<p>Updated</p>',
        ]);

        $response->assertStatus(200);
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'terms_html' => '<p>Updated</p>',
            'content_version' => 1,
        ]);
    }

    public function test_modified_audit_log_written_when_updating_active_contract(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'active', 'brand' => Brand::B2B]);

        $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'terms_html' => '<p>Modified</p>',
        ]);

        $this->assertDatabaseHas('contract_audit_logs', [
            'contract_id' => $contract->id,
            'contract_signer_id' => null,
            'action' => 'modified',
        ]);
    }

    public function test_content_version_not_incremented_on_draft_update(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create(['status' => 'draft', 'brand' => Brand::B2B]);

        $this->withHeaders($headers)->putJson("/api/management/contracts/{$contract->id}", [
            'terms_html' => '<p>Draft edit</p>',
        ]);

        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'content_version' => 0,
        ]);
    }

    public function test_can_create_template(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $response = $this->withHeaders($headers)->postJson('/api/management/contracts', [
            'type' => 'template',
            'available_roles' => ['Model'],
            'terms_html' => '<p>Template</p>',
            'items' => [],
            'discounts' => [],
            'expires_at' => now()->addDays(30)->toDateTimeString(),
        ]);

        $response->assertStatus(201);
        $this->assertDatabaseHas('contracts', [
            'type' => 'template',
            'status' => 'draft',
        ]);
    }

    public function test_cannot_open_template_without_expiry(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'type' => 'template',
            'status' => 'draft',
            'expires_at' => null,
            'brand' => Brand::B2B,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $response->assertStatus(422);
    }

    public function test_cannot_open_template_with_past_expiry(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'type' => 'template',
            'status' => 'draft',
            'expires_at' => now()->subDay(),
            'brand' => Brand::B2B,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $response->assertStatus(422);
    }

    public function test_can_open_template_with_valid_expiry(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $contract = Contract::factory()->create([
            'type' => 'template',
            'status' => 'draft',
            'expires_at' => now()->addDays(30),
            'brand' => Brand::B2B,
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$contract->id}/open");
        $response->assertStatus(200);
        $this->assertDatabaseHas('contracts', [
            'id' => $contract->id,
            'status' => 'active',
        ]);
        $this->assertNotNull($response->json('contract.join_token'));
    }

    public function test_index_filters_by_type(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        Contract::factory()->create(['type' => 'template', 'brand' => Brand::B2B]);
        Contract::factory()->create(['type' => 'contract', 'brand' => Brand::B2B]);
        Contract::factory()->create(['type' => 'contract', 'brand' => Brand::B2B]);

        $response = $this->withHeaders($headers)->getJson('/api/management/contracts?type=template');
        $response->assertStatus(200);
        $this->assertCount(1, $response->json());

        $response2 = $this->withHeaders($headers)->getJson('/api/management/contracts?type=contract');
        $response2->assertStatus(200);
        $this->assertCount(2, $response2->json());
    }

    public function test_instances_endpoint_returns_template_instances(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $template = Contract::factory()->create([
            'type' => 'template',
            'status' => 'active',
            'brand' => Brand::B2B,
        ]);

        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => $template->id,
            'status' => 'closed',
            'brand' => Brand::B2B,
        ]);

        $response = $this->withHeaders($headers)->getJson("/api/management/contracts/{$template->id}/instances");
        $response->assertStatus(200);
        $responseData = $response->json();
        $this->assertIsArray($responseData);
        $this->assertCount(1, $responseData);
        $this->assertEquals($instance->id, $responseData[0]['id']);
    }

    public function test_close_instance_works(): void
    {
        Mail::fake();

        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);
        $instance = Contract::factory()->create([
            'type' => 'contract',
            'template_id' => Contract::factory()->create(['type' => 'template', 'brand' => Brand::B2B])->id,
            'status' => 'active',
            'brand' => Brand::B2B,
            // A legacy snapshot keeps the close billable without a party (#510).
            'billing_details' => ['name' => 'Kunde', 'email' => 'instance-close@example.com'],
        ]);

        $response = $this->withHeaders($headers)->postJson("/api/management/contracts/{$instance->id}/close");
        $response->assertStatus(200);
        $this->assertDatabaseHas('contracts', [
            'id' => $instance->id,
            'status' => 'closed',
        ]);
    }
}
