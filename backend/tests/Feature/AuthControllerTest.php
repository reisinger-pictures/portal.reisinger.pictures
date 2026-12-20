<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Models\User;
use Illuminate\Database\UniqueConstraintViolationException;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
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

    public function test_logout_revokes_the_browser_session_and_expires_its_cookie()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        $response = $this->withUnencryptedCookie('XSRF-TOKEN', $csrf['cookie'])
            ->withHeaders($csrf['headers'])
            ->withCredentials()
            ->postJson('/api/auth/logout');

        $response->assertStatus(200)
            ->assertCookieExpired($this->sessionCookieName());

        $this->assertNotNull($session['session']->fresh()->revoked_at);
    }

    public function test_logout_without_a_session_is_still_200_and_clears_the_cookie()
    {
        $response = $this->postJson('/api/auth/logout');

        $response->assertStatus(200)
            ->assertCookieExpired($this->sessionCookieName());
    }

    public function test_me_endpoint_returns_user_data()
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $token = AuthTokenFactory::forUser($user);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])->getJson('/api/auth/me');
        $response->assertStatus(200)->assertJsonPath('email', $user->email);
    }
}
