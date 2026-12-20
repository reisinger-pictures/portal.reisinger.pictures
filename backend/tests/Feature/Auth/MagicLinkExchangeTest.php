<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\BrowserSession;
use App\Models\Role;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\MagicLinkService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Config;
use Illuminate\Testing\TestResponse;
use Tests\Support\BrowserSessionFactory;
use Tests\Support\InteractsWithMagicLinks;
use Tests\TestCase;

/**
 * The two-step magic-link exchange (#487): GET validates and binds a
 * transaction without consuming, POST consumes exactly once and opens the
 * opaque browser session. Every rejection is the same generic answer and
 * leaves the token unconsumed where the token itself is still legitimate.
 */
class MagicLinkExchangeTest extends TestCase
{
    use InteractsWithMagicLinks;
    use RefreshDatabase;

    private const GENERIC_ERROR = 'Der Anmelde-Link ist ungültig oder abgelaufen.';

    private function validateViaHttp(string $token): TestResponse
    {
        return $this->getJson('/api/auth/magic/validate?token='.urlencode($token));
    }

    private function transactionFrom(TestResponse $response): string
    {
        $cookie = $response->getCookie(MagicLinkService::TRANSACTION_COOKIE, false);
        $this->assertNotNull($cookie, 'The validate response must set the transaction cookie.');

        return (string) $cookie->getValue();
    }

    public function test_get_validate_returns_the_purpose_and_binds_the_browser_without_consuming(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);

        $response = $this->validateViaHttp($token);

        $response->assertOk()
            ->assertJson(['valid' => true, 'purpose' => 'activation'])
            ->assertCookie(MagicLinkService::TRANSACTION_COOKIE)
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNotSame('', $this->transactionFrom($response));
        $this->assertNull($this->magicLinkRow($token)->consumed_at, 'Validation must not consume the token.');
        $this->assertSame(0, BrowserSession::query()->count(), 'A scanner preview must not open a session.');
    }

    public function test_get_validate_rejects_unknown_and_expired_tokens_with_the_same_answer(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);
        $this->magicLinkRow($token)->forceFill(['expires_at' => now()->subMinute()])->save();

        $unknown = $this->validateViaHttp('unknown-token');
        $expired = $this->validateViaHttp($token);

        $unknown->assertStatus(400)->assertJsonPath('error', self::GENERIC_ERROR);
        $expired->assertStatus(400)->assertJsonPath('error', self::GENERIC_ERROR);
        $this->assertSame($unknown->json('error'), $expired->json('error'));
    }

    public function test_post_without_transaction_cookie_is_rejected_without_consuming(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);

        $this->postJson('/api/auth/magic/consume', ['token' => $token])
            ->assertStatus(400)
            ->assertJsonPath('error', self::GENERIC_ERROR)
            ->assertCookieMissing($this->sessionCookieName());

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_post_with_a_transaction_for_another_token_is_rejected_without_consuming(): void
    {
        $first = User::factory()->create(['brand' => Brand::B2B]);
        $second = User::factory()->create(['brand' => Brand::B2B]);
        $firstToken = $this->issueMagicLink($first->email);
        $secondToken = $this->issueMagicLink($second->email);

        $firstTransaction = $this->transactionFrom($this->validateViaHttp($firstToken));

        $this->withUnencryptedCookie(MagicLinkService::TRANSACTION_COOKIE, $firstTransaction)
            ->withCredentials()
            ->postJson('/api/auth/magic/consume', ['token' => $secondToken])
            ->assertStatus(400);

        $this->assertNull($this->magicLinkRow($secondToken)->consumed_at);
    }

    public function test_post_consumes_the_token_once_and_opens_the_browser_session(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => null]);
        $token = $this->issueMagicLink($user->email);
        $transaction = $this->transactionFrom($this->validateViaHttp($token));

        $response = $this->withUnencryptedCookie(MagicLinkService::TRANSACTION_COOKIE, $transaction)
            ->withCredentials()
            ->postJson('/api/auth/magic/consume', ['token' => $token]);

        $response->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('redirect', '/')
            ->assertCookie($this->sessionCookieName());

        $row = $this->magicLinkRow($token);
        $this->assertNotNull($row->consumed_at);
        $this->assertNull($row->claim_key, 'Consumption releases the claim for the next issuance.');

        $plain = (string) $response->getCookie($this->sessionCookieName(), false)->getValue();
        $session = BrowserSession::query()->find(BrowserSessionService::hashSecret($plain));
        $this->assertNotNull($session);
        $this->assertSame($user->id, $session->user_id);
        $this->assertSame(BrowserSessionService::AUTH_LEVEL_ACTIVATION, $session->auth_level);
        $this->assertSame($session->id_hash, $row->consumed_by_session_hash);
        $this->assertNull($user->fresh()->password, 'Activation never sets a password.');

        // Replay: the token and its transaction are gone.
        $this->withUnencryptedCookie(MagicLinkService::TRANSACTION_COOKIE, $transaction)
            ->withCredentials()
            ->postJson('/api/auth/magic/consume', ['token' => $token])
            ->assertStatus(400)
            ->assertJsonPath('error', self::GENERIC_ERROR);
    }

    public function test_post_rejects_an_expired_token(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);
        $transaction = $this->magicTransaction($token);
        $this->magicLinkRow($token)->forceFill(['expires_at' => now()->subMinute()])->save();

        $this->consumeMagicLink($token, $transaction)->assertStatus(400);

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_foreign_brand_account_is_rejected_without_consuming(): void
    {
        $user = User::factory()->create(['brand' => 'srp']);
        $token = $this->issueMagicLink($user->email);

        $this->consumeMagicLink($token)
            ->assertStatus(400)
            ->assertJsonPath('error', self::GENERIC_ERROR);

        $this->assertNull($this->magicLinkRow($token)->consumed_at, 'A brand mismatch must not burn the token.');
    }

    public function test_reserved_null_brand_account_is_rejected_without_consuming(): void
    {
        $user = User::factory()->create(['brand' => null]);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));
        $token = $this->issueMagicLink($user->email);

        $this->consumeMagicLink($token)->assertStatus(400);

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_null_brand_super_admin_can_consume_cross_brand(): void
    {
        $user = User::factory()->create(['brand' => null]);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = $this->issueMagicLink($user->email);

        $this->consumeMagicLink($token)
            ->assertOk()
            ->assertCookie($this->sessionCookieName());

        $this->assertNotNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_system_admin_email_is_rejected_generically_without_consuming(): void
    {
        Config::set('admin.email', 'admin@example.com');
        User::factory()->create(['email' => 'admin@example.com', 'brand' => Brand::B2B]);

        $adminToken = $this->issueMagicLink('admin@example.com');
        $unknownToken = $this->issueMagicLink('unknown@example.com');

        $admin = $this->consumeMagicLink($adminToken);
        $unknown = $this->consumeMagicLink($unknownToken);

        $admin->assertStatus(400);
        $unknown->assertStatus(400);
        $this->assertSame($unknown->json('error'), $admin->json('error'));
        $this->assertNull($this->magicLinkRow($adminToken)->consumed_at);
    }

    public function test_link_issued_on_another_brand_is_rejected(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);
        $this->magicLinkRow($token)->forceFill(['brand' => 'srp'])->save();

        $this->consumeMagicLink($token)->assertStatus(400);

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_successful_exchange_revokes_every_earlier_session(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $earlier = BrowserSessionFactory::forUser($user);

        $this->consumeMagicLink($this->issueMagicLink($user->email))->assertOk();

        $this->assertNotNull($earlier['session']->fresh()->revoked_at);
        $this->assertSame(1, BrowserSession::query()
            ->where('user_id', $user->id)
            ->whereNull('revoked_at')
            ->count());
    }

    public function test_every_exchange_response_is_not_cacheable(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);

        // Symfony appends `private` to a bare `no-store`; the directive that
        // matters is no-store on every path.
        $this->assertNotCacheable($this->validateViaHttp($token));
        $this->assertNotCacheable($this->validateViaHttp('unknown-token'));
        $this->assertNotCacheable($this->consumeMagicLink($token));
        $this->assertNotCacheable($this->postJson('/api/auth/magic/consume', ['token' => 'unknown-token']));
    }

    private function assertNotCacheable(TestResponse $response): void
    {
        $this->assertStringContainsString(
            'no-store',
            (string) $response->headers->get('Cache-Control'),
        );
    }

    public function test_only_the_token_hash_is_stored(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);

        $row = $this->magicLinkRow($token);

        $this->assertSame(hash('sha256', $token), $row->token_hash);
        $this->assertNotSame($token, $row->token_hash);
        $this->assertDatabaseMissing('magic_links', ['token_hash' => $token]);
    }
}
