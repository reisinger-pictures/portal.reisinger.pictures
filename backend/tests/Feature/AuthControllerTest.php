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
