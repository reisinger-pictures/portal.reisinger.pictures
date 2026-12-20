<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Config;
use Tests\Support\InteractsWithMagicLinks;
use Tests\TestCase;

/**
 * The activation link is the only passwordless login besides SSO: the
 * one-time token from the activation mail opens a session, sets no password
 * and is consumed exactly once.
 */
class ActivationLinkTest extends TestCase
{
    use InteractsWithMagicLinks;
    use RefreshDatabase;

    private const GENERIC_ERROR = 'Der Anmelde-Link ist ungültig oder abgelaufen.';

    public function test_consume_without_token_returns_a_generic_400(): void
    {
        $this->postJson('/api/auth/magic/consume', [])
            ->assertStatus(400)
            ->assertJsonPath('error', self::GENERIC_ERROR);
    }

    public function test_expired_token_is_rejected_and_not_consumed(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);
        $transaction = $this->magicTransaction($token);
        $this->expireMagicLink($token);

        $this->consumeMagicLink($token, $transaction)->assertStatus(400);

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }

    public function test_fresh_token_opens_a_session_without_setting_a_password_and_is_consumed(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => Brand::B2B]);
        $token = $this->issueMagicLink($user->email);
        $transaction = $this->magicTransaction($token);

        $this->consumeMagicLink($token, $transaction)
            ->assertOk()
            ->assertCookie($this->sessionCookieName());

        $this->assertNull($user->fresh()->password, 'Activation never sets a password.');
        $this->assertNotNull($this->magicLinkRow($token)->consumed_at);

        // One-time: the same link cannot be replayed.
        $this->consumeMagicLink($token, $transaction)->assertStatus(400);
    }

    public function test_activation_does_not_leak_the_system_admin_identity(): void
    {
        Config::set('admin.email', 'admin@example.com');
        User::factory()->create(['email' => 'admin@example.com', 'brand' => Brand::B2B]);

        $adminToken = $this->issueMagicLink('admin@example.com');
        $unknownToken = $this->issueMagicLink('unknown@example.com');

        $adminResponse = $this->consumeMagicLink($adminToken);
        $unknownResponse = $this->consumeMagicLink($unknownToken);

        $adminResponse->assertStatus(400)->assertJsonPath('error', self::GENERIC_ERROR);
        $unknownResponse->assertStatus(400)->assertJsonPath('error', self::GENERIC_ERROR);
        $this->assertSame($unknownResponse->json('error'), $adminResponse->json('error'));
        $this->assertNull($this->magicLinkRow($adminToken)->consumed_at);
    }

    public function test_activation_for_a_foreign_brand_account_is_refused_without_consuming_the_token(): void
    {
        $user = User::factory()->create(['password' => null, 'brand' => 'srp']);
        $token = $this->issueMagicLink($user->email);

        $this->consumeMagicLink($token)
            ->assertStatus(400)
            ->assertJsonPath('error', self::GENERIC_ERROR);

        $this->assertNull($this->magicLinkRow($token)->consumed_at);
    }
}
