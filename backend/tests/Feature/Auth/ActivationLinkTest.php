<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Tests\TestCase;

/**
 * The activation link is the only passwordless login besides SSO: the
 * one-time token from the activation mail opens a session, sets no password
 * and is consumed exactly once.
 */
class ActivationLinkTest extends TestCase
{
    use RefreshDatabase;

    private function insertToken(User $user, string $plain, ?Carbon $createdAt = null): void
    {
        DB::table('password_reset_tokens')->insert([
            'email' => $user->email,
            'token' => Hash::make($plain),
            'created_at' => $createdAt ?? now(),
        ]);
    }

    public function test_activation_without_email_or_token_returns_422(): void
    {
        $this->postJson('/api/auth/activate', [])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['email', 'token']);
    }

    public function test_expired_token_is_rejected_and_not_consumed(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => Brand::B2B]);
        $this->insertToken($user, 'expired-token', now()->subMinutes((int) config('auth.passwords.users.expire', 60) + 1));

        $this->postJson('/api/auth/activate', [
            'email' => $user->email,
            'token' => 'expired-token',
        ])->assertStatus(400);

        $this->assertDatabaseHas('password_reset_tokens', ['email' => $user->email]);
    }

    public function test_fresh_token_opens_a_session_without_setting_a_password_and_is_consumed(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => Brand::B2B]);
        $this->insertToken($user, 'fresh-token');

        $response = $this->postJson('/api/auth/activate', [
            'email' => $user->email,
            'token' => 'fresh-token',
        ]);

        $response->assertOk()
            ->assertCookie('rp_jwt')
            ->assertCookie('rp_jwt_refresh');

        $this->assertNull($user->fresh()->password, 'Activation never sets a password');
        $this->assertDatabaseMissing('password_reset_tokens', ['email' => $user->email]);

        // One-time: the same link cannot be replayed.
        $this->postJson('/api/auth/activate', [
            'email' => $user->email,
            'token' => 'fresh-token',
        ])->assertStatus(400);
    }

    public function test_activation_accepts_a_mixed_case_legacy_token_row(): void
    {
        $email = 'legacy.activate@example.test';
        $user = User::factory()->create(['email' => $email, 'password' => null, 'brand' => Brand::B2B]);

        DB::table('password_reset_tokens')->insert([
            'email' => 'Legacy.Activate@Example.test',
            'token' => Hash::make('legacy-case-token'),
            'created_at' => now(),
        ]);

        $this->postJson('/api/auth/activate', [
            'email' => $email,
            'token' => 'legacy-case-token',
        ])->assertOk();

        $this->assertSame(
            0,
            DB::table('password_reset_tokens')->whereRaw('LOWER(email) = ?', [$email])->count(),
        );
    }

    public function test_activation_does_not_leak_the_system_admin_identity(): void
    {
        Config::set('admin.email', 'admin@example.com');

        $adminResponse = $this->postJson('/api/auth/activate', [
            'email' => 'admin@example.com',
            'token' => 'irrelevant',
        ]);
        $unknownResponse = $this->postJson('/api/auth/activate', [
            'email' => 'unknown@example.com',
            'token' => 'irrelevant',
        ]);

        $adminResponse->assertStatus(400);
        $this->assertSame($unknownResponse->json('error'), $adminResponse->json('error'));
    }

    public function test_activation_for_a_foreign_brand_account_is_refused_without_consuming_the_token(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => 'srp']);
        $this->insertToken($user, 'foreign-brand-token');

        $this->postJson('/api/auth/activate', [
            'email' => $user->email,
            'token' => 'foreign-brand-token',
        ])->assertForbidden();

        $this->assertDatabaseHas('password_reset_tokens', ['email' => $user->email]);
    }
}
