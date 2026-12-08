<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\Gallery;
use App\Models\McpAccessToken;
use App\Models\Order;
use App\Models\Photo;
use App\Models\Product;
use App\Models\Role;
use App\Models\TextSnippet;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\OfferTokenService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Wave 1b: products, text snippets, Lightroom catalogues, orders, quote decode
 * and contract instances. Every tool goes through the real JSON-RPC surface;
 * `status: ok` proves the dispatcher reached the portal's own route with its
 * FormRequests, role gates and brand/owner scoping still in force.
 */
final class McpWave1CatalogCommerceTest extends TestCase
{
    use RefreshDatabase;

    /** @var array<string, mixed> */
    private array $fixtures = [];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
    }

    private function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    private function assertOkResult(TestResponse $response, string $tool): void
    {
        $response->assertJsonMissingPath('error')
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.tool', $tool)
            ->assertJsonPath('result.structuredContent.status', 'ok');
    }

    private function fixture(string $key, callable $factory): mixed
    {
        return $this->fixtures[$key] ??= $factory();
    }

    /** A visible photo in a brand-`rp` gallery, used by the quote decode tool. */
    private function gallery(): Gallery
    {
        return $this->fixture('gallery', fn (): Gallery => Gallery::factory()->create([
            'brand' => 'rp', 'name' => 'MCP W1b Galerie', 'type' => 'delivery',
            'is_public' => true, 'is_live' => true,
        ]));
    }

    /** @return array<string, array{0: string, 1: string, 2: string}> */
    public static function newPermissions(): array
    {
        return [
            'product.read' => ['product.read', 'product.list', 'super_admin'],
            'product.create' => ['product.create', 'product.create', 'super_admin'],
            'product.update' => ['product.update', 'product.update', 'super_admin'],
            'text_snippet.create' => ['text_snippet.create', 'text_snippet.create', 'super_admin'],
            'text_snippet.update' => ['text_snippet.update', 'text_snippet.update', 'super_admin'],
            'lightroom_catalog.read' => ['lightroom_catalog.read', 'lightroom_catalog.list', 'photographer'],
            'lightroom_catalog.create' => ['lightroom_catalog.create', 'lightroom_catalog.create', 'photographer'],
            'lightroom_catalog.update' => ['lightroom_catalog.update', 'lightroom_catalog.update', 'photographer'],
            'order.read' => ['order.read', 'order.list', 'all'],
            'order.get' => ['order.read', 'order.get', 'all'],
            'order.list_managed' => ['order.management.read', 'order.list_managed', 'admin'],
            'quote.decode_link' => ['quote.read', 'quote.decode_link', 'all'],
            'contract.instances' => ['contract.read', 'contract.instances', 'super_admin'],
        ];
    }

    public function test_product_tools_persist_whole_cents_without_sending_mail(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['product.create', 'product.read', 'product.update']);

        $created = $this->rpcTool($secret, 'product.create', [
            'type' => 'item', 'name' => 'MCP W1b Produkt',
            'description' => 'Ganze Cent', 'price' => 14900,
        ]);
        $this->assertOkResult($created, 'product.create');
        $created->assertJsonPath('result.structuredContent.result.product.price', 14900);
        $productId = (string) $created->json('result.structuredContent.result.product.id');
        $this->assertNotSame('', $productId);
        $this->assertDatabaseHas('products', ['id' => $productId, 'price' => 14900, 'type' => 'item']);

        $list = $this->rpcTool($secret, 'product.list', ['type' => 'item', 'q' => 'MCP W1b'], 2);
        $this->assertOkResult($list, 'product.list');
        $this->assertContains(
            $productId,
            array_column((array) $list->json('result.structuredContent.result'), 'id'),
        );

        // PUT requires the full payload: type, name and price are all mandatory.
        $updated = $this->rpcTool($secret, 'product.update', [
            'id' => $productId, 'type' => 'item', 'name' => 'MCP W1b Produkt Neu',
            'description' => 'Ganze Cent', 'price' => 12345,
        ], 3);
        $this->assertOkResult($updated, 'product.update');
        $this->assertIsInt($updated->json('result.structuredContent.result.product.price'));
        $this->assertDatabaseHas('products', [
            'id' => $productId, 'name' => 'MCP W1b Produkt Neu', 'price' => 12345,
        ]);

        // Brand isolation: another brand's product is neither listed nor writable.
        $foreign = Product::factory()->create([
            'brand' => 'fremd', 'type' => 'item', 'name' => 'MCP W1b Fremd', 'price' => 9900,
        ]);
        $foreignList = $this->rpcTool($secret, 'product.list', ['type' => 'item', 'q' => 'MCP W1b'], 4);
        $this->assertOkResult($foreignList, 'product.list');
        $this->assertNotContains(
            $foreign->id,
            array_column((array) $foreignList->json('result.structuredContent.result'), 'id'),
        );
        $this->rpcTool($secret, 'product.update', [
            'id' => (string) $foreign->id, 'type' => 'item', 'name' => 'MCP W1b Hijack', 'price' => 1,
        ], 5)->assertJsonPath('result.isError', true);
        $this->assertDatabaseHas('products', [
            'id' => $foreign->id, 'name' => 'MCP W1b Fremd', 'price' => 9900,
        ]);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_text_snippet_tools_sanitize_the_html_payload(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['text_snippet.create', 'text_snippet.update']);
        $payload = '<p>Erlaubter Absatz</p><script>alert(1)</script>';

        $created = $this->rpcTool($secret, 'text_snippet.create', [
            'title' => 'MCP W1b Baustein', 'shortcut' => 'mcp_w1b_1', 'content_html' => $payload,
        ]);
        $this->assertOkResult($created, 'text_snippet.create');
        $snippetId = (string) $created->json('result.structuredContent.result.snippet.id');
        $this->assertNotSame('', $snippetId);
        $stored = (string) TextSnippet::query()->whereKey($snippetId)->value('content_html');
        $this->assertStringContainsString('<p>Erlaubter Absatz</p>', $stored);
        $this->assertStringNotContainsString('<script', $stored);
        $this->assertStringNotContainsString('alert(1)', $stored);

        $updated = $this->rpcTool($secret, 'text_snippet.update', [
            'id' => $snippetId, 'title' => 'MCP W1b Baustein Neu',
            'shortcut' => 'mcp_w1b_2', 'content_html' => $payload,
        ], 2);
        $this->assertOkResult($updated, 'text_snippet.update');
        $stored = (string) TextSnippet::query()->whereKey($snippetId)->value('content_html');
        $this->assertStringContainsString('<p>Erlaubter Absatz</p>', $stored);
        $this->assertStringNotContainsString('<script', $stored);
        $this->assertDatabaseHas('text_snippets', [
            'id' => $snippetId, 'title' => 'MCP W1b Baustein Neu', 'shortcut' => 'mcp_w1b_2',
        ]);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_lightroom_catalog_tools_are_owner_scoped_and_names_are_unique_per_user(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER);
        $other = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $secret] = $this->issue($owner, [
            'lightroom_catalog.create', 'lightroom_catalog.read', 'lightroom_catalog.update',
        ]);
        [, $otherSecret] = $this->issue($other, [
            'lightroom_catalog.create', 'lightroom_catalog.read', 'lightroom_catalog.update',
        ]);

        $created = $this->rpcTool($secret, 'lightroom_catalog.create', ['name' => 'MCP W1b Katalog']);
        $this->assertOkResult($created, 'lightroom_catalog.create');
        $catalogId = (string) $created->json('result.structuredContent.result.lightroom_catalog.id');
        $this->assertNotSame('', $catalogId);
        $this->assertDatabaseHas('lightroom_catalogs', [
            'id' => $catalogId, 'user_id' => $owner->id, 'name' => 'MCP W1b Katalog',
        ]);

        $list = $this->rpcTool($secret, 'lightroom_catalog.list', [], 2);
        $this->assertOkResult($list, 'lightroom_catalog.list');
        $ownerIds = array_column((array) $list->json('result.structuredContent.result.lightroom_catalogs'), 'id');
        $this->assertContains($catalogId, $ownerIds);

        $otherList = $this->rpcTool($otherSecret, 'lightroom_catalog.list', [], 3);
        $this->assertOkResult($otherList, 'lightroom_catalog.list');
        $otherIds = array_column((array) $otherList->json('result.structuredContent.result.lightroom_catalogs'), 'id');
        $this->assertNotContains($catalogId, $otherIds);

        $updated = $this->rpcTool($secret, 'lightroom_catalog.update', [
            'id' => $catalogId, 'name' => 'MCP W1b Umbenannt',
        ], 4);
        $this->assertOkResult($updated, 'lightroom_catalog.update');
        $this->assertDatabaseHas('lightroom_catalogs', ['id' => $catalogId, 'name' => 'MCP W1b Umbenannt']);

        // The controller validates uniqueness per owner, so a second owner may
        // reuse the name while the same owner gets a structured tool error.
        $this->rpcTool($secret, 'lightroom_catalog.create', ['name' => 'MCP W1b Umbenannt'], 5)
            ->assertJsonPath('result.isError', true);
        $otherCreate = $this->rpcTool($otherSecret, 'lightroom_catalog.create', [
            'name' => 'MCP W1b Umbenannt',
        ], 6);
        $this->assertOkResult($otherCreate, 'lightroom_catalog.create');

        $this->rpcTool($otherSecret, 'lightroom_catalog.update', [
            'id' => $catalogId, 'name' => 'MCP W1b Fremd',
        ], 7)->assertJsonPath('result.isError', true);
        $this->assertDatabaseHas('lightroom_catalogs', ['id' => $catalogId, 'name' => 'MCP W1b Umbenannt']);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_order_tools_are_self_scoped_and_management_is_brand_scoped(): void
    {
        $client = $this->userWithRole(UserRole::CLIENT);
        $otherClient = $this->userWithRole(UserRole::CLIENT);
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($client, ['order.read']);
        [, $adminSecret] = $this->issue($admin, ['order.management.read']);

        $order = Order::factory()->create([
            'user_id' => $client->id, 'brand' => 'rp', 'status' => 'pending', 'total_amount' => 12345,
        ]);
        $foreignOrder = Order::factory()->create([
            'user_id' => $otherClient->id, 'brand' => 'rp', 'status' => 'pending',
        ]);
        Order::factory()->create([
            'user_id' => $otherClient->id, 'brand' => 'fremd', 'status' => 'pending',
        ]);

        $list = $this->rpcTool($secret, 'order.list', []);
        $this->assertOkResult($list, 'order.list');
        $ownIds = array_column((array) $list->json('result.structuredContent.result'), 'id');
        $this->assertContains($order->id, $ownIds);
        $this->assertNotContains($foreignOrder->id, $ownIds);

        $get = $this->rpcTool($secret, 'order.get', ['id' => $order->id], 2);
        $this->assertOkResult($get, 'order.get');
        $get->assertJsonPath('result.structuredContent.result.id', $order->id)
            ->assertJsonPath('result.structuredContent.result.total_amount', 12345);
        $get->assertJsonMissingPath('result.structuredContent.result.client_secret');

        $this->rpcTool($secret, 'order.get', ['id' => $foreignOrder->id], 3)
            ->assertJsonPath('result.isError', true);

        $managed = $this->rpcTool($adminSecret, 'order.list_managed', [], 4);
        $this->assertOkResult($managed, 'order.list_managed');
        $managedIds = array_column((array) $managed->json('result.structuredContent.result'), 'id');
        $this->assertContains($order->id, $managedIds);
        $this->assertContains($foreignOrder->id, $managedIds);
        $foreignBrandRows = array_filter(
            (array) $managed->json('result.structuredContent.result'),
            static fn (array $row): bool => ($row['id'] ?? null) !== $order->id
                && ($row['id'] ?? null) !== $foreignOrder->id,
        );
        $this->assertSame([], $foreignBrandRows);
    }

    public function test_quote_decode_link_reaches_the_public_handler_without_a_checkout(): void
    {
        // The quote token is a credential: it is passed as a tool argument only
        // and is never named in an assertion message, log or durable document.
        $owner = $this->userWithRole(UserRole::CLIENT);
        [, $secret] = $this->issue($owner, ['quote.read']);
        $photo = Photo::factory()->create([
            'gallery_id' => $this->gallery()->id, 'user_id' => $owner->id,
        ]);
        $token = app(OfferTokenService::class)->issueQuote(
            [$photo->id], 12345, null, 'rp', now()->addDay(),
        );

        $decoded = $this->rpcTool($secret, 'quote.decode_link', ['token' => $token]);
        $this->assertOkResult($decoded, 'quote.decode_link');
        $decoded->assertJsonPath('result.structuredContent.result.price', 12345)
            ->assertJsonPath('result.structuredContent.result.brand', 'rp')
            ->assertJsonPath('result.structuredContent.result.photos.0', $photo->id);
    }

    public function test_contract_instances_are_readable_only_inside_the_own_brand(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['contract.read']);
        $template = Contract::factory()->template()->create(['brand' => 'rp']);
        $instance = Contract::factory()->draft()->create([
            'brand' => 'rp', 'template_id' => $template->id,
        ]);
        $foreignTemplate = Contract::factory()->template()->create(['brand' => 'fremd']);
        $foreignInstance = Contract::factory()->draft()->create([
            'brand' => 'fremd', 'template_id' => $foreignTemplate->id,
        ]);

        $list = $this->rpcTool($secret, 'contract.instances', ['id' => $template->id]);
        $this->assertOkResult($list, 'contract.instances');
        $this->assertContains(
            $instance->id,
            array_column((array) $list->json('result.structuredContent.result'), 'id'),
        );
        $this->assertNotContains(
            $foreignInstance->id,
            array_column((array) $list->json('result.structuredContent.result'), 'id'),
        );

        $this->rpcTool($secret, 'contract.instances', ['id' => $foreignTemplate->id], 2)
            ->assertJsonPath('result.isError', true);
        $this->assertDatabaseHas('contracts', [
            'id' => $foreignInstance->id, 'template_id' => $foreignTemplate->id,
        ]);
    }

    #[DataProvider('newPermissions')]
    public function test_token_without_the_new_permission_is_denied(string $permission, string $tool, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    #[DataProvider('newPermissions')]
    public function test_user_without_the_live_capability_is_denied(string $permission, string $tool, string $capability): void
    {
        if ($capability === 'all') {
            // Every persisted registered user satisfies `all`; the only
            // account without it cannot authenticate an MCP token at all.
            $this->markTestSkipped('Capability all is granted to every eligible token owner.');
        }

        $client = $this->userWithRole(UserRole::CLIENT);
        [$token, $secret] = $this->issue($client, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->rpcTool($secret, $tool, [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }
}
