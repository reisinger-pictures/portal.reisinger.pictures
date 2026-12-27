<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\Contract;
use App\Models\Customer;
use App\Models\Gallery;
use App\Models\McpAccessToken;
use App\Models\McpTokenReveal;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpExecutionContext;
use App\Services\Mcp\McpToolRegistry;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Mail\Transport\ArrayTransport;
use Illuminate\Routing\Events\RouteMatched;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Illuminate\Testing\TestResponse;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\Support\McpDenialScaffold;
use Tests\TestCase;

/**
 * #537 role/restriction parity across UI ↔ CLI ↔ MCP (D-139/D-140, Web-MCP §8).
 *
 * All checks use real HTTP/JSON-RPC requests with scoped credentials. The CLI
 * runtime credential sends the same secret URL / Bearer as `portal-mcp login`,
 * so the server enforces the same live role ceiling, token scopes, brand
 * isolation, browser-session-only token administration and runtime send guard.
 * Shared denial oracles come from {@see McpDenialScaffold}; the runtime send
 * matrix lives in {@see McpOutboundSendBlockTest} (referenced, not duplicated).
 */
final class McpSurfaceRestrictionParityTest extends TestCase
{
    use McpDenialScaffold;
    use RefreshDatabase;

    /** @var array{session: string, cookie: string, headers: array<string, string>}|null */
    private ?array $browserState = null;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set([
            'scout.driver' => 'collection',
            'mail.default' => 'array',
            'queue.default' => 'sync',
        ]);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
    }

    private function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** CLI/MCP requests carry no browser cookie, CSRF token or Origin header. */
    private function clearBrowserState(): void
    {
        $this->flushHeaders();
        $this->defaultCookies = [];
        $this->unencryptedCookies = [];
        $this->withCredentials = false;
    }

    /** @return array{0: string, 1: string} browser cookie, CSRF token */
    private function browserCredentials(User $user): array
    {
        $this->clearBrowserState();
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);
        $this->browserState = [
            'session' => $session['plain'],
            'cookie' => $csrf['cookie'],
            'headers' => $csrf['headers'],
        ];
        $this->restoreBrowserState();

        return [$session['plain'], $csrf['cookie']];
    }

    private function restoreBrowserState(): void
    {
        self::assertNotNull($this->browserState, 'Keine Browser-Sitzung aktiv.');
        $this->flushHeaders();
        $this->withUnencryptedCookie($this->sessionCookieName(), $this->browserState['session']);
        $this->withUnencryptedCookie('XSRF-TOKEN', $this->browserState['cookie'])
            ->withHeaders($this->browserState['headers'])
            ->withCredentials();
    }

    /** @param  array<string, mixed>  $arguments */
    private function assertDeniedTool(string $secret, string $tool, array $arguments = [], int $id = 1): void
    {
        $this->clearBrowserState();
        $this->assertToolCallIsDenied($secret, $tool, $arguments, $id);
    }

    /** @param  list<string>  $scopes */
    private function rpcList(string $secret): TestResponse
    {
        $this->clearBrowserState();

        $response = $this->withHeaders([
            'Accept' => 'application/json, text/event-stream',
            'Content-Type' => 'application/json',
            'MCP-Protocol-Version' => '2025-11-25',
        ])->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk();
        $this->assertPrivateNoStore($response);

        return $response;
    }

    /** @param  array<string, mixed>  $arguments */
    private function rpcCall(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        $this->clearBrowserState();

        $response = $this->withHeaders([
            'Accept' => 'application/json, text/event-stream',
            'Content-Type' => 'application/json',
            'MCP-Protocol-Version' => '2025-11-25',
        ])->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
        $this->assertPrivateNoStore($response);

        return $response;
    }

    /** CLI-equivalent: extracts the opaque secret path segment from a secret URL. */
    private function secretFromUrl(string $url): string
    {
        $path = (string) parse_url($url, PHP_URL_PATH);

        return preg_match('~/api/mcp/([^/?#]+)~', $path, $matches) === 1 ? $matches[1] : '';
    }

    private function arrayTransport(): ArrayTransport
    {
        $transport = app('mail.manager')->mailer()->getSymfonyTransport();
        self::assertInstanceOf(ArrayTransport::class, $transport);

        return $transport;
    }

    private function rawMail(): void
    {
        Mail::raw('Test', function ($message): void {
            $message->to('kunde@example.test')->subject('Test');
        });
    }

    public function test_narrowed_ui_token_and_cli_style_runtime_login_allow_only_role_ceiling_intersection(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->browserCredentials($owner);

        // UI creates a narrowed token; the CLI logs in with the returned secret URL.
        $created = $this->postJson('/api/mcp/tokens', [
            'name' => 'CLI-Laufzeit',
            'scopes' => ['search.read', 'notification.read'],
        ])->assertCreated();
        $url = (string) $created->json('url');
        $secret = $this->secretFromUrl($url);
        $this->assertNotSame('', $secret);
        $this->assertStringEndsWith('/api/mcp/'.$secret, $url);

        $registry = app(McpToolRegistry::class);
        $expected = [];
        foreach ($registry->catalogFor($owner) as $name => $tool) {
            if (in_array($tool['permission'], ['search.read', 'notification.read'], true)) {
                $expected[] = $name;
            }
        }
        sort($expected);

        $listed = array_column($this->rpcList($secret)->json('result.tools'), 'name');
        sort($listed);
        $this->assertSame($expected, $listed, 'CLI/tools/list zeigt mehr als live Rolle ∩ Token-Scopes.');
        $this->assertNotSame([], $listed);

        // The Bearer form used by MCP clients and the CLI's `status` count agree.
        $this->withHeader('Authorization', 'Bearer '.$secret)
            ->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 2, 'method' => 'tools/list'])
            ->assertOk()
            ->assertJsonCount(count($expected), 'result.tools');

        $this->rpcCall($secret, 'search.query', ['q' => 'MCP'], 3)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        // Super-admin capabilities outside the token opt-in stay hidden and
        // fail on direct credentialed tools/call without leaking their existence.
        foreach (['contract.get', 'gallery.list_managed', 'ea.entry.list'] as $index => $tool) {
            $this->assertNotContains($tool, $listed);
            $this->assertDeniedTool($secret, $tool, ['id' => 'missing'], $index + 4);
        }
    }

    public function test_runtime_credential_cannot_administer_tokens_but_sanctum_bearer_allowances_stay_unchanged(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = app(McpAccessTokenService::class)->issue('Laufzeit', null, ['search.read'], $owner);
        $hash = $token->fresh()->token_hash;

        // Runtime MCP secret as Bearer: no Sanctum identity, never falls back to a session.
        foreach ([
            ['postJson', '/api/mcp/tokens', ['name' => 'Nachfolger', 'scopes' => ['search.read']]],
            ['putJson', '/api/mcp/tokens/'.$token->id, ['scopes' => ['contract.read']]],
            ['postJson', '/api/mcp/tokens/'.$token->id.'/secret', []],
        ] as [$method, $uri, $payload]) {
            $response = $this->withHeader('Authorization', 'Bearer '.$secret)
                ->{$method}($uri, $payload)
                ->assertUnauthorized();
            $this->assertStringNotContainsString($secret, (string) $response->getContent());
            $this->assertArrayNotHasKey('secret', (array) $response->json());
            $this->assertArrayNotHasKey('url', (array) $response->json());
        }
        $this->assertSame(1, McpAccessToken::query()->count());
        $this->assertSame($hash, $token->fresh()->token_hash);
        $this->assertSame(0, McpTokenReveal::query()->count());

        foreach (['mcp.token_create', 'mcp.token_update', 'mcp.token_reveal'] as $index => $tool) {
            $this->assertDeniedTool($secret, $tool, [], $index + 1);
        }

        // §7 Bearer allowances via a real Sanctum API token remain intact.
        $apiToken = AuthTokenFactory::forUser($owner);
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/catalog')->assertOk()->assertJsonStructure(['permissions', 'ttl_days_max']);
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->getJson('/api/mcp/tokens')->assertOk()->assertJsonPath('tokens.0.id', $token->id);

        // An admin browser session obeys the exact same live role ceiling.
        $admin = $this->userWithRole(UserRole::ADMIN);
        $this->browserCredentials($admin);
        $this->postJson('/api/mcp/tokens', ['name' => 'Zu weit', 'scopes' => ['contract.read']])
            ->assertStatus(422)->assertJsonValidationErrors('scopes');
        $this->putJson('/api/mcp/tokens/'.$token->id, ['scopes' => ['contract.read']])
            ->assertNotFound();

        // Sanctum Bearer revocation stays allowed (unchanged from the existing contract).
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->deleteJson('/api/mcp/tokens/'.$token->id)
            ->assertOk()->assertJsonPath('revoked', true);
        $this->assertNotNull($token->fresh()->revoked_at);
    }

    public function test_scope_narrowing_and_live_role_reduction_apply_immediately_without_secret_rotation(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->browserCredentials($owner);
        $contract = Contract::factory()->draft()->create(['brand' => 'rp']);

        $created = $this->postJson('/api/mcp/tokens', [
            'name' => 'Schrittweise',
            'scopes' => ['search.read', 'gallery.read', 'contract.read'],
        ])->assertCreated();
        $id = (string) $created->json('token');
        $secret = $this->secretFromUrl((string) $created->json('url'));
        $this->assertNotSame('', $secret);
        $hash = McpAccessToken::query()->findOrFail($id)->token_hash;

        $this->assertContains('contract.get', array_column($this->rpcList($secret)->json('result.tools'), 'name'));
        $this->rpcCall($secret, 'contract.get', ['id' => $contract->id], 2)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        // Scope narrowing through the UI's PUT route: no secret rotation.
        $this->restoreBrowserState();
        $this->putJson('/api/mcp/tokens/'.$id, ['scopes' => ['search.read', 'gallery.read']])
            ->assertOk()->assertJsonPath('scopes', ['search.read', 'gallery.read']);
        $this->assertSame($hash, McpAccessToken::query()->findOrFail($id)->token_hash);
        $this->assertNotContains('contract.get', array_column($this->rpcList($secret)->json('result.tools'), 'name'));
        $this->assertDeniedTool($secret, 'contract.get', ['id' => $contract->id], 3);
        $this->rpcCall($secret, 'gallery.list_managed', [], 4)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        // Live role reduction: same secret, same scopes, but `gallery.read`
        // (photographer+) is now outside the owner's role ceiling.
        $owner->roles()->sync([Role::firstOrCreate(['name' => UserRole::CLIENT->value])->getKey()]);
        $this->assertNotContains('gallery.list_managed', array_column($this->rpcList($secret)->json('result.tools'), 'name'));
        $this->assertDeniedTool($secret, 'gallery.list_managed', [], 5);
        $this->rpcCall($secret, 'search.query', ['q' => 'MCP'], 6)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        // Explicit audited reveal returns the very same secret.
        $this->restoreBrowserState();
        $revealed = $this->postJson('/api/mcp/tokens/'.$id.'/secret')->assertOk();
        $this->assertStringContainsString('no-store', (string) $revealed->headers->get('Cache-Control'));
        $this->assertSame($secret, $revealed->json('secret'));
        $this->assertSame($hash, McpAccessToken::query()->findOrFail($id)->token_hash);
    }

    public function test_cross_brand_and_cross_tenant_isolation_hold_and_cookies_never_authenticate_mcp(): void
    {
        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER, 'rp');
        [, $secret] = app(McpAccessTokenService::class)->issue('Marken-Zugang', null, ['gallery.read'], $owner, 'rp');
        $own = Gallery::factory()->create(['name' => 'Eigene Galerie', 'brand' => 'rp']);
        $foreign = Gallery::factory()->create(['name' => 'Fremde Galerie', 'brand' => 'fremd']);

        $list = $this->withHeaders(['Host' => 'rp.localhost'])
            ->rpcCall($secret, 'gallery.list_managed', [], 1)
            ->assertJsonMissingPath('error');
        $this->assertStringContainsString($own->id, (string) $list->getContent());
        $this->assertStringNotContainsString($foreign->id, (string) $list->getContent());
        $this->assertStringNotContainsString('Fremde Galerie', (string) $list->getContent());

        $foreignRead = $this->withHeaders(['Host' => 'rp.localhost'])
            ->rpcCall($secret, 'gallery.get', ['slug' => $foreign->slug], 2);
        $this->assertTrue($foreignRead->json('result.isError'));
        $this->assertStringNotContainsString('Fremde Galerie', (string) $foreignRead->getContent());

        // A token bound to `rp` is refused while brand `fremd` is active.
        $this->withoutMiddleware(BrandContextMiddleware::class);
        BrandRegistry::set(new BrandConfig('fremd', 'Fremd', 'rp', 'Fremd Portal', null, null));
        $this->assertRpcIsUnauthenticated($secret, 3);

        // Browser cookies, CSRF headers and MCP protocol headers are not an MCP credential.
        BrandRegistry::set(Brand::B2B);
        $this->browserCredentials($owner);
        $this->withHeaders(['MCP-Protocol-Version' => '2025-11-25'])
            ->postJson('/api/mcp', ['jsonrpc' => '2.0', 'id' => 4, 'method' => 'initialize'])
            ->assertUnauthorized();
    }

    public function test_draft_only_flows_return_a_confirmation_url_and_never_send(): void
    {
        Mail::fake();
        Bus::fake();
        Notification::fake();

        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = app(McpAccessTokenService::class)->issue('Entwurf', null, [
            'action.draft.create', 'action.draft.get', 'contract.create', 'contract.signer.add',
        ], $owner);

        $created = $this->rpcCall($secret, 'action.draft.create', [
            'action' => 'quote', 'payload' => ['order_id' => 'mcp-order-1'], 'summary' => 'MCP Angebotsentwurf',
        ], 1)->assertJsonMissingPath('error')->assertJsonMissingPath('result.isError');
        $draftId = (string) $created->json('result.structuredContent.result.draft.id');
        $this->assertNotSame('', $draftId);
        $this->assertStringContainsString('/admin-orders?draft='.$draftId, (string) $created->json('result.structuredContent.result.confirmation_url'));

        $fetched = $this->rpcCall($secret, 'action.draft.get', ['id' => $draftId], 2)
            ->assertJsonMissingPath('error')->assertJsonMissingPath('result.isError');
        $this->assertStringContainsString('/admin-orders?draft='.$draftId, (string) $fetched->json('result.structuredContent.result.confirmation_url'));

        $contract = $this->rpcCall($secret, 'contract.create_draft', ['title' => 'MCP Entwurf'], 3)
            ->assertJsonMissingPath('error')->assertJsonMissingPath('result.isError');
        $this->assertStringContainsString('/admin-contracts?contract=', (string) $contract->getContent());

        $draft = Contract::factory()->draft()->create(['brand' => 'rp', 'available_roles' => ['Kunde']]);
        $customer = Customer::factory()->create(['brand' => 'rp', 'email' => 'mcp-signer@example.test']);
        $signer = $this->rpcCall($secret, 'contract.signer.add', [
            'id' => $draft->id, 'customer_id' => $customer->id, 'roles' => ['Kunde'],
        ], 4)->assertJsonMissingPath('error')->assertJsonMissingPath('result.isError');
        $signer->assertJsonPath('result.structuredContent.result.mail_sent', false);
        $this->assertNotEmpty($signer->json('result.structuredContent.result.sign_link'));
        $this->assertPrivateNoStore($signer);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
        Bus::assertNothingDispatched();
        Notification::assertNothingSent();
    }

    public function test_json_rpc_error_response_is_private_no_store(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = app(McpAccessTokenService::class)->issue('JSON-RPC-Fehler', null, ['search.read'], $owner);

        $this->clearBrowserState();
        $response = $this->withHeaders([
            'Accept' => 'application/json, text/event-stream',
            'Content-Type' => 'application/json',
            'MCP-Protocol-Version' => '2025-11-25',
        ])->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0',
            'id' => 1,
            'method' => 'unknown/method',
        ])
            ->assertOk()
            ->assertJsonPath('error.code', -32601);
        $this->assertPrivateNoStore($response);
    }

    public function test_a_planted_send_path_is_blocked_by_the_runtime_guard_on_a_json_rpc_call(): void
    {
        // Full send-guard matrix (mail, notification, queue, outside-MCP) is
        // covered by McpOutboundSendBlockTest; this proves the guard on a real
        // JSON-RPC tools/call with a planted send path inside an allowed tool.
        Event::listen(RouteMatched::class, function (RouteMatched $event): void {
            if ($event->request->path() === 'api/notifications/preferences') {
                $this->rawMail();
            }
        });

        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = app(McpAccessTokenService::class)->issue('Sendewächter', null, ['notification.read'], $owner);

        $result = $this->rpcCall($secret, 'notification.preferences_get', []);
        $this->assertTrue($result->json('result.isError'));
        $this->assertSame('error', $result->json('result.structuredContent.status'));
        $this->assertSame(
            'Über MCP wird keine Benachrichtigung versendet.',
            $result->json('result.structuredContent.error'),
        );
        $this->assertCount(0, $this->arrayTransport()->messages());
        $this->assertFalse(app(McpExecutionContext::class)->isActive());
    }
}
