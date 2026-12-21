<?php

namespace Tests\Feature\Auth;

use App\Enums\AutoJoinPolicy;
use App\Enums\UserRole;
use App\Models\ExternalIdentity;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request as ClientRequest;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Testing\TestResponse;
use OpenSSLAsymmetricKey;
use Tests\TestCase;

/**
 * OIDC login through a fake IdP (issues #478/#479).
 *
 * The IdP is a local RSA key plus Http::fake for discovery, JWKS and the token
 * endpoint: no real Authentik is needed and no secret leaves the test.
 */
class OidcAuthTest extends TestCase
{
    use RefreshDatabase;

    private const ISSUER = 'https://idp.test/application/o/portal';

    private const CLIENT_ID = 'portal-client';

    private const REDIRECT_URI = 'https://portal.test/api/auth/oidc/callback';

    private OpenSSLAsymmetricKey $privateKey;

    private OpenSSLAsymmetricKey $signingKey;

    private string $issuedNonce = '';

    /** @var array<string, mixed> */
    private array $tokenOverrides = [];

    protected function setUp(): void
    {
        parent::setUp();

        $this->privateKey = $this->newRsaKey();
        $this->signingKey = $this->privateKey;

        config()->set([
            'services.oidc.enabled' => true,
            'services.oidc.issuer' => self::ISSUER,
            'services.oidc.client_id' => self::CLIENT_ID,
            'services.oidc.client_secret' => 'test-client-secret',
            'services.oidc.redirect_uri' => self::REDIRECT_URI,
            'brands.rp.features.sso_oidc' => true,
        ]);
        BrandRegistry::clearCache();

        Http::fake(function (ClientRequest $request) {
            $url = $request->url();

            if (str_contains($url, '/.well-known/openid-configuration')) {
                return Http::response([
                    'issuer' => self::ISSUER,
                    'authorization_endpoint' => self::ISSUER.'/authorize/',
                    'token_endpoint' => self::ISSUER.'/token/',
                    'jwks_uri' => self::ISSUER.'/jwks/',
                ]);
            }
            if (str_contains($url, '/jwks/')) {
                return Http::response(['keys' => [$this->jwk()]]);
            }
            if (str_contains($url, '/token/')) {
                return Http::response(['id_token' => $this->signIdToken($this->claims($this->tokenOverrides))]);
            }

            return Http::response('not found', 404);
        });
    }

    protected function tearDown(): void
    {
        BrandRegistry::clearCache();
        parent::tearDown();
    }

    // ---------------------------------------------------------------- redirect

    public function test_redirect_builds_an_authorization_code_flow_with_pkce_state_and_nonce(): void
    {
        $flow = $this->startFlow();

        $this->assertStringStartsWith(self::ISSUER.'/authorize/?', $flow['location']);
        $this->assertSame('code', $flow['query']['response_type']);
        $this->assertSame(self::CLIENT_ID, $flow['query']['client_id']);
        $this->assertSame(self::REDIRECT_URI, $flow['query']['redirect_uri']);
        $this->assertSame('S256', $flow['query']['code_challenge_method']);
        $this->assertNotEmpty($flow['query']['state']);
        $this->assertNotEmpty($flow['query']['nonce']);
        $this->assertNotEmpty($flow['query']['code_challenge']);
        $this->assertNotSame($flow['query']['state'], $flow['query']['nonce']);
    }

    public function test_redirect_is_disabled_without_the_brand_feature(): void
    {
        config()->set('brands.rp.features.sso_oidc', false);
        BrandRegistry::clearCache();

        $response = $this->get('/api/auth/oidc/redirect');

        $this->assertStringContainsString('sso_error=sso_disabled', (string) $response->headers->get('Location'));
    }

    public function test_redirect_is_disabled_without_the_master_switch(): void
    {
        config()->set('services.oidc.enabled', false);

        $response = $this->get('/api/auth/oidc/redirect');

        $this->assertStringContainsString('sso_error=sso_disabled', (string) $response->headers->get('Location'));
    }

    public function test_redirect_reports_missing_configuration_instead_of_calling_the_idp(): void
    {
        config()->set('services.oidc.client_secret', '');

        $response = $this->get('/api/auth/oidc/redirect');

        $this->assertStringContainsString('sso_error=sso_not_configured', (string) $response->headers->get('Location'));
    }

    // ---------------------------------------------------------------- callback

    public function test_callback_provisions_a_pending_account_and_issues_the_normal_session_cookie(): void
    {
        $flow = $this->startFlow();

        $response = $this->completeCallback($flow);

        $response->assertRedirect(rtrim((string) config('app.frontend_url'), '/').'/');

        // #486: the browser gets exactly one opaque session cookie.
        $sessionCookie = $response->getCookie($this->sessionCookieName(), false);
        $this->assertNotNull($sessionCookie);
        $this->assertTrue($sessionCookie->isHttpOnly());
        $this->assertSame('lax', strtolower((string) $sessionCookie->getSameSite()));
        $this->assertSame('/', $sessionCookie->getPath());
        $this->assertNull($sessionCookie->getDomain());
        $this->assertFalse($sessionCookie->isSecure(), 'plain-HTTP testing cannot set a Secure cookie');
        $this->assertGreaterThan(time(), $sessionCookie->getExpiresTime());

        $user = User::query()->matchingEmail('sso@example.com')->first();
        $this->assertNotNull($user);
        $this->assertNull($user->password, 'SSO accounts start passwordless like registrations');
        $this->assertSame('rp', $user->brand->value);
        $this->assertSame(0, $user->roles()->count(), 'an IdP identity grants no local role');

        $this->assertDatabaseHas('external_identities', [
            'user_id' => $user->id,
            'issuer' => self::ISSUER,
            'subject' => 'authentik-user-1',
        ]);
    }

    public function test_a_second_login_reuses_the_linked_account(): void
    {
        $this->completeCallback($this->startFlow())->assertRedirect();

        $this->completeCallback($this->startFlow())->assertRedirect();

        $this->assertSame(1, User::query()->count());
        $this->assertSame(1, ExternalIdentity::query()->count());
    }

    public function test_an_existing_email_is_linked_after_the_idp_verified_it(): void
    {
        $existing = User::factory()->create(['email' => 'sso@example.com']);

        $response = $this->completeCallback($this->startFlow());

        $response->assertRedirect(rtrim((string) config('app.frontend_url'), '/').'/');
        $this->assertNotNull($response->getCookie($this->sessionCookieName(), false));
        $this->assertDatabaseHas('external_identities', [
            'user_id' => $existing->id,
            'issuer' => self::ISSUER,
            'subject' => 'authentik-user-1',
        ]);
        $this->assertSame(1, User::query()->count());
    }

    public function test_an_existing_email_without_a_verified_claim_is_refused_and_not_linked(): void
    {
        $existing = User::factory()->create(['email' => 'sso@example.com']);
        $this->tokenOverrides = ['email_verified' => false];

        $response = $this->completeCallback($this->startFlow());

        $this->assertStringContainsString('sso_error=email_unverified', (string) $response->headers->get('Location'));
        $this->assertNull($response->getCookie($this->sessionCookieName(), false));
        $this->assertSame(0, ExternalIdentity::query()->count());
        $this->assertSame($existing->id, User::query()->where('email', 'sso@example.com')->firstOrFail()->id);
    }

    public function test_an_existing_email_of_another_brand_is_refused_without_persisting_the_link(): void
    {
        User::factory()->create(['email' => 'sso@example.com', 'brand' => 'other']);

        $response = $this->completeCallback($this->startFlow());

        $this->assertStringContainsString('sso_error=brand_mismatch', (string) $response->headers->get('Location'));
        $this->assertNull($response->getCookie($this->sessionCookieName(), false));
        $this->assertSame(0, ExternalIdentity::query()->count());
    }

    public function test_an_authenticated_browser_links_the_identity_to_its_own_account(): void
    {
        $owner = User::factory()->create(['email' => 'owner@example.com']);
        $this->actingAs($owner, 'api');

        $response = $this->completeCallback($this->startFlow());

        $response->assertRedirect();
        $this->assertDatabaseHas('external_identities', [
            'user_id' => $owner->id,
            'issuer' => self::ISSUER,
            'subject' => 'authentik-user-1',
        ]);
        $this->assertSame(1, User::query()->count());
    }

    public function test_a_linked_account_of_another_brand_is_refused_without_tokens(): void
    {
        $foreign = User::factory()->create(['brand' => 'other']);
        ExternalIdentity::query()->create([
            'user_id' => $foreign->id,
            'issuer' => self::ISSUER,
            'subject' => 'authentik-user-1',
            'linked_at' => now(),
        ]);

        $response = $this->completeCallback($this->startFlow());

        $this->assertStringContainsString('sso_error=brand_mismatch', (string) $response->headers->get('Location'));
        $this->assertNull($response->getCookie($this->sessionCookieName(), false));
    }

    public function test_refused_foreign_brand_link_persists_no_identity(): void
    {
        $foreign = User::factory()->create(['brand' => 'other']);
        $this->actingAs($foreign, 'api');

        $response = $this->completeCallback($this->startFlow());

        $this->assertStringContainsString('sso_error=brand_mismatch', (string) $response->headers->get('Location'));
        $this->assertSame(0, ExternalIdentity::query()->count());
    }

    public function test_unverified_email_does_not_create_an_account(): void
    {
        $this->tokenOverrides = ['email_verified' => false];

        $response = $this->completeCallback($this->startFlow());

        $this->assertStringContainsString('sso_error=email_unverified', (string) $response->headers->get('Location'));
        $this->assertSame(0, User::query()->count());
        $this->assertSame(0, ExternalIdentity::query()->count());
    }

    public function test_verified_identity_applies_the_deferred_domain_auto_join(): void
    {
        $org = Org::create([
            'name' => 'Domain Corp',
            'domain' => 'example.com',
            'invoice_frequency' => 'monthly',
            'brand' => BrandRegistry::currentId(),
            'auto_join_policy' => AutoJoinPolicy::IMMEDIATE,
        ]);

        $this->completeCallback($this->startFlow())->assertRedirect();

        $user = User::query()->where('email', 'sso@example.com')->firstOrFail();
        $this->assertSame($org->id, $user->org_id);
        $this->assertTrue($user->roles->contains('name', UserRole::CLIENT->value));
    }

    public function test_missing_state_or_code_is_rejected(): void
    {
        $response = $this->get('/api/auth/oidc/callback');

        $this->assertStringContainsString('sso_error=invalid_state', (string) $response->headers->get('Location'));
    }

    public function test_state_mismatch_is_rejected(): void
    {
        $flow = $this->startFlow();

        $response = $this->withUnencryptedCookies(['rp_oidc_tx' => $flow['transaction']])
            ->get('/api/auth/oidc/callback?state=wrong&code=auth-code');

        $this->assertStringContainsString('sso_error=invalid_state', (string) $response->headers->get('Location'));
    }

    public function test_a_callback_cannot_be_replayed(): void
    {
        $flow = $this->startFlow();

        $this->completeCallback($flow)->assertRedirect();
        $replay = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_state', (string) $replay->headers->get('Location'));
    }

    public function test_idp_error_is_not_reflected(): void
    {
        $response = $this->get('/api/auth/oidc/callback?error=access_denied&error_description='.urlencode('<script>alert(1)</script>'));

        $location = (string) $response->headers->get('Location');
        $this->assertStringContainsString('sso_error=idp_error', $location);
        $this->assertStringNotContainsString('script', $location);
    }

    // ------------------------------------------------------------ token checks

    public function test_wrong_nonce_is_rejected(): void
    {
        $flow = $this->startFlow();
        $this->tokenOverrides = ['nonce' => 'not-the-nonce'];

        $response = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_token', (string) $response->headers->get('Location'));
        $this->assertSame(0, User::query()->count());
    }

    public function test_expired_token_is_rejected(): void
    {
        $flow = $this->startFlow();
        $this->tokenOverrides = ['exp' => time() - 3600];

        $response = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_token', (string) $response->headers->get('Location'));
    }

    public function test_wrong_issuer_is_rejected(): void
    {
        $flow = $this->startFlow();
        $this->tokenOverrides = ['iss' => 'https://evil.test/application/o/portal'];

        $response = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_token', (string) $response->headers->get('Location'));
    }

    public function test_wrong_audience_is_rejected(): void
    {
        $flow = $this->startFlow();
        $this->tokenOverrides = ['aud' => 'another-client'];

        $response = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_token', (string) $response->headers->get('Location'));
    }

    public function test_a_token_signed_by_another_key_is_rejected(): void
    {
        $flow = $this->startFlow();
        $this->signingKey = $this->newRsaKey();

        $response = $this->completeCallback($flow);

        $this->assertStringContainsString('sso_error=invalid_token', (string) $response->headers->get('Location'));
    }

    public function test_super_admin_survives_linking(): void
    {
        $role = Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $admin = User::factory()->create(['brand' => null]);
        $admin->roles()->attach($role->getKey());

        $this->actingAs($admin, 'api');
        $this->completeCallback($this->startFlow())->assertRedirect();

        $this->assertTrue($admin->fresh()->roles()->where('name', UserRole::SUPER_ADMIN->value)->exists());
    }

    public function test_the_idp_cannot_create_a_super_admin(): void
    {
        Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $this->tokenOverrides = ['sub' => 'another-idp-user', 'email' => 'new@example.com', 'name' => 'admin'];

        $this->completeCallback($this->startFlow())->assertRedirect();

        $new = User::query()->matchingEmail('new@example.com')->firstOrFail();
        $this->assertFalse($new->roles()->where('name', UserRole::SUPER_ADMIN->value)->exists());
    }

    private function startFlow(): array
    {
        $response = $this->get('/api/auth/oidc/redirect');
        $response->assertRedirect();

        $location = (string) $response->headers->get('Location');
        parse_str((string) parse_url($location, PHP_URL_QUERY), $query);

        $transaction = (string) $response->getCookie('rp_oidc_tx', false)?->getValue();
        $entry = Cache::get('oidc:tx:'.hash('sha256', $transaction));
        $this->issuedNonce = (string) ($entry['nonce'] ?? '');

        return [
            'state' => (string) ($query['state'] ?? ''),
            'transaction' => $transaction,
            'location' => $location,
            'query' => $query,
        ];
    }

    /**
     * @param  array{state: string, transaction: string}  $flow
     */
    private function completeCallback(array $flow): TestResponse
    {
        return $this->withUnencryptedCookies(['rp_oidc_tx' => $flow['transaction']])
            ->get('/api/auth/oidc/callback?'.http_build_query([
                'state' => $flow['state'],
                'code' => 'auth-code',
            ]));
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function claims(array $overrides = []): array
    {
        return array_merge([
            'iss' => self::ISSUER,
            'aud' => self::CLIENT_ID,
            'sub' => 'authentik-user-1',
            'exp' => time() + 300,
            'iat' => time(),
            'nonce' => $this->issuedNonce,
            'email' => 'sso@example.com',
            'email_verified' => true,
            'name' => 'SSO User',
        ], $overrides);
    }

    /**
     * @param  array<string, mixed>  $claims
     */
    private function signIdToken(array $claims): string
    {
        $header = $this->base64UrlEncode((string) json_encode(['alg' => 'RS256', 'typ' => 'JWT', 'kid' => 'test-key']));
        $payload = $this->base64UrlEncode((string) json_encode($claims));
        $signature = '';
        openssl_sign($header.'.'.$payload, $signature, $this->signingKey, OPENSSL_ALGO_SHA256);

        return $header.'.'.$payload.'.'.$this->base64UrlEncode($signature);
    }

    /**
     * @return array{kty: string, kid: string, use: string, alg: string, n: string, e: string}
     */
    private function jwk(): array
    {
        $details = openssl_pkey_get_details($this->privateKey);
        $rsa = $details['rsa'] ?? [];

        return [
            'kty' => 'RSA',
            'kid' => 'test-key',
            'use' => 'sig',
            'alg' => 'RS256',
            'n' => $this->base64UrlEncode((string) ($rsa['n'] ?? '')),
            'e' => $this->base64UrlEncode((string) ($rsa['e'] ?? '')),
        ];
    }

    private function newRsaKey(): OpenSSLAsymmetricKey
    {
        $key = openssl_pkey_new([
            'private_key_bits' => 2048,
            'private_key_type' => OPENSSL_KEYTYPE_RSA,
        ]);
        $this->assertInstanceOf(OpenSSLAsymmetricKey::class, $key);

        return $key;
    }

    private function base64UrlEncode(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }
}
