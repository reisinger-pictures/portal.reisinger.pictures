<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\Contract;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\Gallery;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Testing\TestResponse;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * D-139 review follow-ups: the brand context of an internal tool call, real
 * write payloads and the boundary between the browser cookie and the RPC route.
 */
final class McpBrandWriteAndCookieTest extends TestCase
{
    use RefreshDatabase;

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

    /**
     * @param  list<string>  $scopes
     * @return array{0: McpAccessToken, 1: string}
     */
    private function issue(User $user, array $scopes, ?string $brand = null): array
    {
        return app(McpAccessTokenService::class)->issue(
            'Testzugang', null, $scopes, $user, BrandRegistry::normalizeId($brand ?? $user->brand),
        );
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    public function test_brand_scoped_tool_sees_only_the_authenticated_brands_data(): void
    {
        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER, 'rp');
        [$token, $secret] = $this->issue($owner, ['gallery.read'], 'rp');
        $own = Gallery::factory()->create(['name' => 'Eigene Galerie', 'brand' => 'rp']);
        $foreign = Gallery::factory()->create(['name' => 'Fremde Galerie', 'brand' => 'fremd']);

        // The inbound host is carried into the internal request so brand
        // middleware cannot resolve `localhost` for the tool call.
        $response = $this->withHeaders(['Host' => 'rp.localhost'])
            ->postJson('/api/mcp/'.$secret, [
                'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/call',
                'params' => ['name' => 'gallery.list_managed', 'arguments' => []],
            ])->assertOk();

        $json = (string) $response->getContent();
        $this->assertStringContainsString($own->id, $json);
        $this->assertStringNotContainsString($foreign->id, $json);
        $this->assertStringNotContainsString('Fremde Galerie', $json);
        $this->assertSame('rp', $token->fresh()->brand);
    }

    public function test_brand_bound_owner_cannot_reach_the_other_brand(): void
    {
        // Only `rp` is an enum brand, so the second brand is installed directly
        // in the container; global host middleware is disabled for this case.
        $this->withoutMiddleware(BrandContextMiddleware::class);
        BrandRegistry::set(new BrandConfig('fremd', 'Fremd', 'rp', 'Fremd Portal', null, null));

        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER, 'fremd');
        [, $secret] = $this->issue($owner, ['gallery.read'], 'fremd');
        $foreign = Gallery::factory()->create(['name' => 'Fremde Galerie', 'brand' => 'rp']);

        $denied = $this->rpcTool($secret, 'gallery.get', ['slug' => $foreign->slug], 1)
            ->assertJsonPath('result.isError', true);
        $this->assertStringNotContainsString('Fremde Galerie', (string) $denied->getContent());
        $this->assertDatabaseHas('galleries', ['id' => $foreign->id]);

        // A token bound to brand A is refused while brand B is active.
        $other = $this->userWithRole(UserRole::CLIENT, 'rp');
        [, $otherSecret] = $this->issue($other, ['search.read'], 'rp');
        $this->postJson('/api/mcp/'.$otherSecret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'initialize',
        ])->assertUnauthorized();
    }

    public function test_write_tools_execute_with_minimal_valid_payloads(): void
    {
        $photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $gallerySecret] = $this->issue($photographer, ['gallery.create']);
        $this->rpcTool($gallerySecret, 'gallery.create', [
            'name' => 'MCP Galerie', 'type' => 'delivery',
        ])->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertDatabaseHas('galleries', ['name' => 'MCP Galerie', 'brand' => 'rp']);

        // Contract routes sit behind `super_admin` middleware.
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $contractSecret] = $this->issue($admin, ['contract.create']);
        $this->rpcTool($contractSecret, 'contract.create_draft', [
            'available_roles' => '["Fotograf"]',
        ], 2)->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertSame(1, Contract::query()->where('status', 'draft')->count());

        // An accounting write tool runs with a minimal valid payload; the
        // preparation stays a draft without booking (booking is a human action).
        $accountant = $this->userWithRole(UserRole::ACCOUNTING);
        [, $preparationSecret] = $this->issue($accountant, ['ea.invoice_preparation.create']);
        $this->rpcTool($preparationSecret, 'ea.invoice_preparation.create', [
            'year' => 2026, 'month' => 5, 'day' => 5, 'amount_cents' => 1000,
        ], 3)->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertSame(1, EaInvoicePreparation::query()->count());
        $preparation = EaInvoicePreparation::query()->firstOrFail();
        $this->assertSame(2026, $preparation->year);
        $this->assertSame(5, $preparation->month);
        $this->assertSame(1000, $preparation->amount_cents);
        $this->assertNull($preparation->paid_at);
    }

    public function test_invoice_preparation_mark_paid_mcp_persists_one_brand_scoped_booking_on_replay(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [
            'ea.invoice_preparation.create',
            'ea.invoice_preparation.mark_paid',
        ]);

        $this->rpcTool($secret, 'ea.invoice_preparation.create', [
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'amount_cents' => 11900,
        ])->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');

        $preparation = EaInvoicePreparation::forCurrentBrand()->firstOrFail();
        $this->assertDatabaseHas('ea_invoice_preparations', [
            'id' => $preparation->id,
            'brand' => 'rp',
            'amount_cents' => 11900,
            'invoice_number' => null,
            'paid_at' => null,
        ]);

        $arguments = ['id' => $preparation->id, 'paid_date' => '2026-05-05'];
        $this->rpcTool($secret, 'ea.invoice_preparation.mark_paid', $arguments)
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');

        $entry = EaEntry::forCurrentBrand()
            ->where('external_id', 'invoice-preparation:'.$preparation->id)
            ->firstOrFail();
        $this->assertDatabaseHas('ea_entries', [
            'id' => $entry->id,
            'brand' => 'rp',
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'income',
            'amount_cents' => 11900,
            'business_amount_cents' => 11900,
            'receipt_no' => null,
            'external_id' => 'invoice-preparation:'.$preparation->id,
        ]);
        $paidAt = $preparation->fresh()->paid_at?->toDateTimeString();
        $this->assertNotNull($paidAt);

        $this->rpcTool($secret, 'ea.invoice_preparation.mark_paid', [
            'id' => $preparation->id,
            'paid_date' => '2026-06-05',
        ])->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');

        $this->assertDatabaseCount('ea_entries', 1);
        $this->assertSame($entry->id, EaEntry::forCurrentBrand()
            ->where('external_id', 'invoice-preparation:'.$preparation->id)
            ->value('id'));
        $this->assertSame($paidAt, $preparation->fresh()->paid_at?->toDateTimeString());
    }

    public function test_browser_cookie_works_on_self_service_routes_but_not_on_the_rpc_route(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT);
        $jwt = AuthTokenFactory::forUser($user);
        Auth::forgetGuards();
        $csrf = $this->csrfCredentials();

        $browser = $this->withUnencryptedCookie('rp_jwt', $jwt)
            ->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials();

        $browser->getJson('/api/mcp/tokens')->assertOk()->assertJsonPath('tokens', []);
        $browser->getJson('/api/mcp/catalog')->assertOk()->assertJsonStructure(['permissions']);

        // No path secret and no Bearer: the cookie is not an MCP credential.
        $this->withUnencryptedCookie('rp_jwt', $jwt)
            ->withCredentials()
            ->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize'])
            ->assertUnauthorized();
    }
}
