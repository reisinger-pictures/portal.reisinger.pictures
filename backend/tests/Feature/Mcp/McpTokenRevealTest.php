<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\McpTokenReveal;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Log;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/** D-139: the owner may re-copy a URL; the secret stays hash-verified and audited. */
final class McpTokenRevealTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
    }

    private function userWithRole(string $role): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes, ?int $ttlDays = null): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', $ttlDays, $scopes, $user);
    }

    public function test_owner_reveals_the_identical_url_without_rotating_the_hash(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        $created = $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens', ['name' => 'Assistent', 'scopes' => ['search.read']])
            ->assertCreated();
        $this->assertStringContainsString('no-store', (string) $created->headers->get('Cache-Control'));
        $url = $created->json('url');
        $plain = basename(parse_url($url, PHP_URL_PATH) ?? '');
        $token = McpAccessToken::query()->firstOrFail();
        $hash = $token->token_hash;
        $ciphertext = (string) DB::table('mcp_access_tokens')->where('id', $token->id)->value('secret_encrypted');

        $this->assertNotSame('', $plain);
        $this->assertNotNull($ciphertext);
        $this->assertStringNotContainsString($plain, $ciphertext);
        $this->assertStringNotContainsString($url, $ciphertext);
        $this->assertTrue($created->json('secret_available'));

        $reveal = $this->postJson('/api/mcp/tokens/'.$token->id.'/secret')
            ->assertOk()
            ->assertJsonPath('token', $token->id)
            ->assertJsonPath('secret', $plain)
            ->assertJsonPath('url', $url)
            ->assertJsonPath('reveal_count', 1);
        $this->assertNotEmpty($reveal->json('revealed_at'));
        $this->assertStringContainsString('no-store', (string) $reveal->headers->get('Cache-Control'));

        $this->assertSame($hash, $token->fresh()->token_hash);
        $this->postJson('/api/mcp/'.$plain, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize',
        ])->assertOk();
    }

    public function test_foreign_anonymous_and_super_admin_reveals_are_refused(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [$token] = $this->issue($user, ['search.read']);

        $this->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertUnauthorized();

        $foreign = AuthTokenFactory::forUser($this->userWithRole(UserRole::CLIENT->value));
        $this->withHeader('Authorization', 'Bearer '.$foreign)
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')
            ->assertNotFound();

        $admin = AuthTokenFactory::forUser($this->userWithRole(UserRole::SUPER_ADMIN->value));
        $this->withHeader('Authorization', 'Bearer '.$admin)
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')
            ->assertNotFound();
        $this->withHeader('Authorization', 'Bearer '.$admin)
            ->postJson('/api/mcp/tokens/'.fake()->uuid().'/secret')
            ->assertNotFound();

        $this->assertSame(0, McpTokenReveal::query()->count());
    }

    public function test_reveal_is_audited_without_logging_or_serializing_secret_material(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token, $plain] = $this->issue($user, ['search.read']);
        $url = url('/api/mcp/'.$plain);
        $hash = McpAccessToken::hashSecret($plain);
        Log::spy();

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')
            ->assertOk();

        $row = McpTokenReveal::query()->firstOrFail();
        $this->assertSame($token->id, $row->token_id);
        $this->assertSame($user->id, $row->user_id);
        $this->assertSame('127.0.0.1', $row->ip_address);
        $json = json_encode($row->toArray(), JSON_THROW_ON_ERROR);
        foreach ([$plain, $url, $hash] as $needle) {
            $this->assertStringNotContainsString($needle, $json);
        }
        Log::shouldNotHaveReceived('info');

        $list = $this->getJson('/api/mcp/tokens')->assertOk()
            ->assertJsonPath('tokens.0.secret_available', true)
            ->assertJsonMissingPath('tokens.0.secret_encrypted')
            ->assertJsonMissingPath('tokens.0.token_hash');
        foreach ([$plain, $url, $hash] as $needle) {
            $this->assertStringNotContainsString($needle, (string) $list->getContent());
        }
    }

    public function test_revoked_expired_and_legacy_tokens_cannot_be_revealed(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$revoked, $revokedSecret] = $this->issue($user, ['search.read']);
        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->deleteJson('/api/mcp/tokens/'.$revoked->id)->assertOk();
        $this->postJson('/api/mcp/tokens/'.$revoked->id.'/secret')->assertNotFound();
        $this->postJson('/api/mcp/'.$revokedSecret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'initialize',
        ])->assertUnauthorized();

        [$expired] = $this->issue($user, ['search.read']);
        $expired->forceFill(['expires_at' => now()->subMinute()])->save();
        $this->postJson('/api/mcp/tokens/'.$expired->id.'/secret')->assertNotFound();

        [$legacy, $legacySecret] = $this->issue($user, ['search.read']);
        DB::table('mcp_access_tokens')->where('id', $legacy->id)->update(['secret_encrypted' => null]);
        $list = $this->getJson('/api/mcp/tokens')->assertOk();
        $listed = collect($list->json('tokens'))->firstWhere('id', $legacy->id);
        $this->assertIsArray($listed);
        $this->assertFalse($listed['secret_available']);
        $this->postJson('/api/mcp/tokens/'.$legacy->id.'/secret')->assertNotFound();
        // Authentication stays hash-only: a legacy row still works.
        $this->postJson('/api/mcp/'.$legacySecret, [
            'jsonrpc' => '2.0', 'id' => 2, 'method' => 'initialize',
        ])->assertOk();

        $this->assertSame(0, McpTokenReveal::query()->count());
    }

    public function test_repeated_reveals_do_not_rotate_and_revocation_stays_idempotent(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token, $plain] = $this->issue($user, ['search.read']);
        $hash = $token->token_hash;

        for ($i = 1; $i <= 2; $i++) {
            $this->withHeader('Authorization', 'Bearer '.$apiToken)
                ->postJson('/api/mcp/tokens/'.$token->id.'/secret')
                ->assertOk()
                ->assertJsonPath('secret', $plain)
                ->assertJsonPath('url', url('/api/mcp/'.$plain))
                ->assertJsonPath('reveal_count', $i);
        }

        $this->assertSame($hash, $token->fresh()->token_hash);
        $this->assertSame(2, McpTokenReveal::query()->where('token_id', $token->id)->count());

        $this->deleteJson('/api/mcp/tokens/'.$token->id)->assertOk()->assertJsonPath('revoked', true);
        $first = $token->fresh()->revoked_at?->toIso8601String();
        $this->deleteJson('/api/mcp/tokens/'.$token->id)->assertOk();
        $this->assertNotNull($first);
        $this->assertSame($first, $token->fresh()->revoked_at?->toIso8601String());
        $this->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertNotFound();
    }

    public function test_reveals_are_rate_limited_per_user_and_token(): void
    {
        config()->set('mcp.reveal_max_attempts', 2);
        $user = $this->userWithRole(UserRole::CLIENT->value);
        $apiToken = AuthTokenFactory::forUser($user);
        [$token] = $this->issue($user, ['search.read']);

        $this->withHeader('Authorization', 'Bearer '.$apiToken)
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertOk();
        $this->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertOk();
        $this->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertStatus(429);
        $this->assertSame(2, McpTokenReveal::query()->count());
    }

    public function test_deleting_a_token_keeps_its_reveal_audit_row_with_a_null_token_id(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT->value);
        [$token] = $this->issue($user, ['search.read']);
        $this->withHeader('Authorization', 'Bearer '.AuthTokenFactory::forUser($user))
            ->postJson('/api/mcp/tokens/'.$token->id.'/secret')->assertOk();

        $token->forceDelete();
        $row = McpTokenReveal::query()->firstOrFail();
        $this->assertNull($row->token_id);
        $this->assertSame($user->id, $row->user_id);
    }
}
