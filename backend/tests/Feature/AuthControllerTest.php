<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Models\Org;
use App\Models\User;
use App\Services\Auth\AuthTokenService;
use App\Support\BrandRegistry;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\Support\MailpitAssertions;
use Tests\TestCase;

class AuthControllerTest extends TestCase
{
    use MailpitAssertions, RefreshDatabase;

    public function test_user_can_login_with_correct_credentials()
    {
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => bcrypt('password123')]);
        $response = $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123']);
        $response->assertStatus(200)->assertCookie('rp_jwt');
    }

    public function test_user_cannot_login_with_incorrect_credentials()
    {
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => bcrypt('password123')]);
        $response = $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass']);
        $response->assertStatus(401);
    }

    public function test_user_can_register_and_mail_is_sent_to_mailpit_and_can_reset_password()
    {
        $response = $this->postJson('/api/auth/register', [
            'name' => 'New User',
            'email' => 'new@user.com',
        ]);

        $response->assertStatus(200);
        $this->assertDatabaseHas('users', ['email' => 'new@user.com']);

        $this->assertMailpitSentTo('new@user.com');
        $message = $this->getMailpitMessageByEmail('new@user.com');
        $this->assertNotNull($message, 'E-Mail an new@user.com nicht in Mailpit gefunden');
        $htmlBody = $message['HTML'] ?? '';

        // Regex für die Token-Extraktion (berücksichtigt evtl. &amp;)
        preg_match('/reset-password\\?token=([a-zA-Z0-9]+)&(?:amp;)?email=/', $htmlBody, $matches);
        $this->assertNotEmpty($matches, 'Reset-Link bzw. Token wurde nicht in der E-Mail gefunden.');
        $token = $matches[1];

        // Passwort-Reset mit extrahiertem Token ausführen
        $resetResponse = $this->postJson('/api/auth/reset-password', [
            'email' => 'new@user.com',
            'token' => $token,
            'password' => 'newSecurePassword123',
        ]);

        $resetResponse->assertStatus(200)->assertCookie('rp_jwt');

        // Finale DB-Prüfung: Hat der User jetzt ein gehashtes Passwort?
        $user = User::where('email', 'new@user.com')->first();
        $this->assertNotNull($user->password);
        $this->assertTrue(Hash::check('newSecurePassword123', $user->password));
    }

    public function test_email_identity_is_case_insensitive_for_registration_and_login(): void
    {
        Mail::fake();

        $registration = $this->postJson('/api/auth/register', [
            'name' => 'Case Sensitive User',
            'email' => 'Foo@X.com',
        ]);
        $registration->assertExactJson([
            'success' => true,
            'message' => 'Registrierung erfolgreich. Bitte prüfe deine E-Mails.',
        ]);

        $user = User::query()->whereRaw('LOWER(email) = ?', ['foo@x.com'])->firstOrFail();
        $user->password = Hash::make('password123');
        $user->save();

        $login = $this->postJson('/api/auth/login', [
            'email' => 'foo@x.com',
            'password' => 'password123',
        ]);
        $login->assertOk()->assertCookie('rp_jwt');

        $secondRegistration = $this->postJson('/api/auth/register', [
            'name' => 'Duplicate Case User',
            'email' => 'foo@x.com',
        ]);
        $secondRegistration->assertExactJson($registration->json());
        $this->assertSame(1, User::query()->count());
        $this->assertSame('foo@x.com', $user->fresh()->email);
    }

    public function test_database_rejects_case_variant_emails_even_for_raw_writes(): void
    {
        $user = User::factory()->create(['email' => 'identity@example.com']);
        $attributes = $user->getAttributes();
        $attributes['id'] = (string) Str::uuid();
        $attributes['email'] = 'IDENTITY@EXAMPLE.COM';

        try {
            DB::transaction(fn () => DB::table('users')->insert($attributes));
            $this->fail('The database accepted a raw case-variant duplicate email.');
        } catch (UniqueConstraintViolationException) {
            $this->assertSame(1, User::query()->count());
        }
    }

    public function test_foreign_brand_registration_rolls_back_user_and_reset_state()
    {
        Mail::fake();
        $email = 'foreign-registration@foreign.example.com';
        Org::factory()->create([
            'domain' => 'foreign.example.com',
            'brand' => 'srp',
        ]);

        $response = $this->postJson('/api/auth/register', [
            'name' => 'Foreign User',
            'email' => $email,
        ]);

        $response->assertStatus(403)->assertJson([
            'error' => 'Registrierung für diese Domain ist auf diesem Portal nicht möglich.',
        ]);

        $this->assertDatabaseMissing('users', ['email' => $email]);
        $this->assertDatabaseMissing('password_reset_tokens', ['email' => $email]);
        Mail::assertNothingSent();
    }

    public function test_me_endpoint_returns_billing_and_metadata_permission_contract()
    {
        $user = User::factory()->create([
            'brand' => Brand::B2B,
            'billing_name' => 'Billing Name',
            'billing_company' => 'Billing Company',
            'billing_street' => 'Billing Street 1',
            'billing_zip' => '1010',
            'billing_city' => 'Vienna',
            'can_edit_metadata' => true,
            'can_purchase_upgrades' => true,
        ]);
        $token = AuthTokenFactory::forUser($user);

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/auth/me');

        $response->assertStatus(200)->assertJsonPaths([
            'billing_name' => 'Billing Name',
            'billing_company' => 'Billing Company',
            'billing_street' => 'Billing Street 1',
            'billing_zip' => '1010',
            'billing_city' => 'Vienna',
            'can_edit_metadata' => true,
            'can_purchase_upgrades' => true,
        ]);
    }

    public function test_auth_issues_separate_http_only_refresh_cookie_with_refresh_ttl()
    {
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => bcrypt('password123')]);

        $response = $this->postJson('/api/auth/login', [
            'email' => $user->email,
            'password' => 'password123',
        ]);

        $response->assertStatus(200)
            ->assertCookie('rp_jwt')
            ->assertCookie('rp_jwt_refresh');

        $accessCookie = $response->getCookie('rp_jwt', false);
        $refreshCookie = $response->getCookie('rp_jwt_refresh', false);

        $this->assertTrue($accessCookie->isHttpOnly());
        $this->assertTrue($refreshCookie->isHttpOnly());
        $this->assertSame('lax', strtolower((string) $refreshCookie->getSameSite()));
        $this->assertGreaterThan(
            $accessCookie->getExpiresTime(),
            $refreshCookie->getExpiresTime()
        );
    }

    public function test_expired_access_token_can_be_refreshed_by_dedicated_cookie()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = $this->issueExpiredAccessToken($user);

        $this->assertFalse(AuthTokenFactory::check($token));

        // Sanctum issues a separate refresh token (D-76); the expired access
        // token alone cannot be rotated.
        $refreshCredential = app(AuthTokenService::class)->issueRefresh($user);

        // The expired access token is sent as a bearer header to prove that
        // auth:api is not involved. A browser would have removed rp_jwt by now;
        // only the longer-lived refresh cookie is sent below.
        $response = $this->withValidCsrf()
            ->withHeader('Authorization', "Bearer $token")
            ->withUnencryptedCookie('rp_jwt_refresh', $refreshCredential)
            ->withCredentials()
            ->postJson('/api/auth/refresh');

        $response->assertStatus(200)
            ->assertCookie('rp_jwt')
            ->assertCookie('rp_jwt_refresh');

        $newAccessToken = $response->getCookie('rp_jwt', false)->getValue();
        $newRefreshToken = $response->getCookie('rp_jwt_refresh', false)->getValue();

        $this->assertNotSame($token, $newAccessToken);
        $this->assertNotSame($token, $newRefreshToken);
        $this->assertTrue(AuthTokenFactory::check($newAccessToken));
    }

    public function test_refresh_rotates_and_blacklists_previous_refresh_cookie()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = AuthTokenFactory::forUser($user);

        $first = $this->withValidCsrf()
            ->withUnencryptedCookie('rp_jwt_refresh', $token)
            ->withCredentials()
            ->postJson('/api/auth/refresh');
        $first->assertStatus(200)->assertCookie('rp_jwt')->assertCookie('rp_jwt_refresh');
        $rotatedRefreshToken = $first->getCookie('rp_jwt_refresh', false)->getValue();

        $this->assertNotSame($token, $rotatedRefreshToken);

        $second = $this->withValidCsrf()
            ->withUnencryptedCookie('rp_jwt_refresh', $token)
            ->withCredentials()
            ->postJson('/api/auth/refresh');
        $second->assertStatus(401)
            ->assertJson(['error' => 'Token konnte nicht aktualisiert werden.']);
    }

    public function test_logout_expires_access_and_refresh_cookies()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = AuthTokenFactory::forUser($user);

        $response = $this->withValidCsrf()
            ->withUnencryptedCookie('rp_jwt', $token)
            ->withCredentials()
            ->postJson('/api/auth/logout');

        $response->assertStatus(200)
            ->assertCookieExpired('rp_jwt')
            ->assertCookieExpired('rp_jwt_refresh');
    }

    public function test_me_endpoint_returns_user_data()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = AuthTokenFactory::forUser($user);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/auth/me');
        $response->assertStatus(200)->assertJsonPath('email', $user->email);
    }

    public function test_password_reset_revokes_all_other_sessions_but_issues_a_fresh_working_pair(): void
    {
        // F3: a password reset used to delete only the reset-token row, so a
        // stolen 7-day refresh cookie from another session kept working.
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => bcrypt('password123')]);

        // Two independent sessions (A = the browser that resets, B = the
        // stolen/other one). Each login mints a real Sanctum access+refresh pair.
        $sessionA = $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123']);
        $sessionA->assertStatus(200)->assertCookie('rp_jwt')->assertCookie('rp_jwt_refresh');
        $accessA = $sessionA->getCookie('rp_jwt', false)->getValue();
        $refreshA = $sessionA->getCookie('rp_jwt_refresh', false)->getValue();

        $sessionB = $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123']);
        $sessionB->assertStatus(200)->assertCookie('rp_jwt')->assertCookie('rp_jwt_refresh');
        $accessB = $sessionB->getCookie('rp_jwt', false)->getValue();
        $refreshB = $sessionB->getCookie('rp_jwt_refresh', false)->getValue();

        $this->assertTrue(AuthTokenFactory::check($accessB));

        $tokenValue = 'valid-reset-token-f3';
        DB::table('password_reset_tokens')->insert([
            'email' => $user->email,
            'token' => Hash::make($tokenValue),
            'created_at' => now(),
        ]);

        $reset = $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $tokenValue,
            'password' => 'newSecurePassword123',
        ]);
        $reset->assertStatus(200)->assertCookie('rp_jwt')->assertCookie('rp_jwt_refresh');
        $freshAccess = $reset->getCookie('rp_jwt', false)->getValue();

        // Session B (and A's pre-reset pair) are dead: access rejected, and
        // the 7-day refresh cookie can no longer mint a new pair.
        $this->assertFalse(AuthTokenFactory::check($accessB));
        $this->assertFalse(AuthTokenFactory::check($accessA));

        $this->withHeaders(['Authorization' => "Bearer {$accessB}"])
            ->getJson('/api/auth/me')
            ->assertStatus(401);

        $this->withValidCsrf()
            ->withUnencryptedCookie('rp_jwt_refresh', $refreshB)
            ->withCredentials()
            ->postJson('/api/auth/refresh')
            ->assertStatus(401)
            ->assertJson(['error' => 'Token konnte nicht aktualisiert werden.']);

        $this->withValidCsrf()
            ->withUnencryptedCookie('rp_jwt_refresh', $refreshA)
            ->withCredentials()
            ->postJson('/api/auth/refresh')
            ->assertStatus(401);

        // The pair issued by the reset itself survives and works.
        $this->assertTrue(AuthTokenFactory::check($freshAccess));
        $this->withHeaders(['Authorization' => "Bearer {$freshAccess}"])
            ->getJson('/api/auth/me')
            ->assertStatus(200)
            ->assertJsonPath('email', $user->email);

        // New credentials work; the old password does not.
        $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123'])
            ->assertStatus(401);
        $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'newSecurePassword123'])
            ->assertStatus(200)
            ->assertCookie('rp_jwt');
    }

    public function test_password_reset_on_wrong_brand_returns_403_and_does_not_change_password()
    {
        // B-09: Brand-Check before password mutation.
        $user = User::factory()->create([
            'brand' => 'test-brand',
            'password' => null,
        ]);

        $tokenValue = 'valid-reset-token-123';
        DB::table('password_reset_tokens')->insert([
            'email' => $user->email,
            'token' => Hash::make($tokenValue),
            'created_at' => now(),
        ]);

        // BrandRegistry is set to B2B (default from TestCase setUp),
        // but the user has brand=test-brand → mismatch.
        $response = $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $tokenValue,
            'password' => 'newPassword123',
        ]);

        $response->assertStatus(403);
        $response->assertJson(['error' => 'Dieser Account ist für ein anderes Portal registriert.']);

        $user->refresh();
        $this->assertNull($user->password, 'Password must remain unchanged on brand mismatch');
    }

    public function test_password_reset_for_super_admin_is_rejected_without_enumeration()
    {
        // T5/S5b: The system admin identity comes from config('admin.email')
        // (env ADMIN_EMAIL, generic fallback). Reset is disabled, but the response
        // must be indistinguishable from any other invalid token (no oracle).
        Config::set('admin.email', 'admin@example.com');

        $response = $this->postJson('/api/auth/reset-password', [
            'email' => 'admin@example.com',
            'token' => 'any-token-value',
            'password' => 'newPassword123',
        ]);

        $response->assertStatus(400);
        $response->assertJson(['error' => 'Der Setup-Link ist ungültig oder abgelaufen.']);
    }

    private function issueExpiredAccessToken(User $user): string
    {
        // The access window is read from the driver-independent service (D-76).
        $accessTtl = app(AuthTokenService::class)->accessTtlMinutes();
        Carbon::setTestNow(Carbon::now()->subMinutes($accessTtl + 1));

        try {
            return AuthTokenFactory::forUser($user);
        } finally {
            Carbon::setTestNow();
        }
    }

    private function withValidCsrf(): static
    {
        $csrf = $this->csrfCredentials();

        return $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers']);
    }
}
