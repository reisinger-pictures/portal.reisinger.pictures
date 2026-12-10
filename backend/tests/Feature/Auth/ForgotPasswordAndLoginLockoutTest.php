<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Mail\ResetPasswordMail;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Illuminate\Support\Carbon;
use Illuminate\Support\Collection;
use Illuminate\Support\Facades\Config;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

class ForgotPasswordAndLoginLockoutTest extends TestCase
{
    use RefreshDatabase;

    private const GENERIC = [
        'success' => true,
        'message' => 'Wenn ein Konto mit dieser Adresse existiert, haben wir dir einen Link zum Zurücksetzen geschickt.',
    ];

    protected function tearDown(): void
    {
        Carbon::setTestNow();

        parent::tearDown();
    }

    // (a) Unknown address: generic 200, no mail, no token row.
    public function test_forgot_password_unknown_address_gets_generic_success_and_no_mail(): void
    {
        Mail::fake();

        $response = $this->postJson('/api/auth/forgot-password', ['email' => 'nobody@example.com']);

        $response->assertOk()->assertExactJson(self::GENERIC);
        Mail::assertNotQueued(ResetPasswordMail::class);
        $this->assertDatabaseMissing('password_reset_tokens', ['email' => 'nobody@example.com']);
    }

    // (b) Known address: generic 200 and exactly one mail with a working link.
    public function test_forgot_password_known_address_sends_exactly_one_mail_with_link(): void
    {
        Mail::fake();
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        $response = $this->postJson('/api/auth/forgot-password', ['email' => $user->email]);

        $response->assertOk()->assertExactJson(self::GENERIC);
        $this->assertSame(1, $this->resetMails()->count());
        $mail = $this->resetMails()->first();
        $this->assertInstanceOf(ResetPasswordMail::class, $mail);
        $this->assertStringContainsString('/reset-password?token=', $mail->actionUrl);
        $this->assertStringContainsString('email='.urlencode($user->email), $mail->actionUrl);
        $this->assertNotEmpty($this->tokenFromMail($mail));
    }

    // (c) Foreign-brand, reserved null-brand and system-admin addresses:
    // generic 200, no mail — indistinguishable from (a) and (b).
    public function test_forgot_password_ineligible_addresses_get_generic_success_and_no_mail(): void
    {
        Mail::fake();
        Config::set('admin.email', 'sysadmin@example.com');

        User::factory()->create(['brand' => 'test-brand', 'email' => 'foreign@example.com']);
        User::factory()->create(['brand' => null, 'email' => 'reserved@example.com']);
        User::factory()->create(['brand' => Brand::B2B, 'email' => 'sysadmin@example.com']);

        foreach (['foreign@example.com', 'reserved@example.com', 'sysadmin@example.com'] as $email) {
            $this->postJson('/api/auth/forgot-password', ['email' => $email])
                ->assertOk()
                ->assertExactJson(self::GENERIC);
        }

        Mail::assertNotQueued(ResetPasswordMail::class);
        $this->assertSame(0, DB::table('password_reset_tokens')->count());
    }

    // (d) The token from the mail resets the password and is then invalid.
    public function test_forgot_password_mail_token_resets_once_then_is_invalid(): void
    {
        Mail::fake();
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        $this->postJson('/api/auth/forgot-password', ['email' => $user->email])->assertOk();
        $token = $this->tokenFromMail($this->resetMails()->first());

        $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $token,
            'password' => 'newSecurePassword123',
        ])->assertOk()->assertCookie('rp_jwt');

        $this->assertTrue(Hash::check('newSecurePassword123', $user->fresh()->password));

        $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $token,
            'password' => 'anotherPassword123',
        ])->assertStatus(400);
    }

    // A newer request invalidates the earlier token (replacement semantics).
    public function test_forgot_password_newer_token_invalidates_earlier_one(): void
    {
        Mail::fake();
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        $this->postJson('/api/auth/forgot-password', ['email' => $user->email])->assertOk();
        $firstToken = $this->tokenFromMail($this->resetMails()->first());

        $this->postJson('/api/auth/forgot-password', ['email' => $user->email])->assertOk();
        $secondToken = $this->tokenFromMail($this->resetMails()->last());
        $this->assertNotSame($firstToken, $secondToken);

        $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $firstToken,
            'password' => 'newSecurePassword123',
        ])->assertStatus(400);

        $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $secondToken,
            'password' => 'newSecurePassword123',
        ])->assertOk();
    }

    // (e) An expired token is rejected.
    public function test_expired_reset_token_is_rejected(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => null]);
        $token = 'expired-token-value';

        DB::table('password_reset_tokens')->insert([
            'email' => $user->email,
            'token' => Hash::make($token),
            'created_at' => now()->subMinutes(61),
        ]);

        $this->postJson('/api/auth/reset-password', [
            'email' => $user->email,
            'token' => $token,
            'password' => 'newSecurePassword123',
        ])->assertStatus(400)->assertExactJson(['error' => 'Der Setup-Link ist ungültig oder abgelaufen.']);
    }

    // (f) Five failures lock the (e-mail, IP) pair: 423, German text,
    // Retry-After; while locked even the correct password gets the same 423.
    public function test_login_locks_out_after_five_failures(): void
    {
        $this->freezeClock();
        $this->withoutMiddleware(ThrottleRequests::class);
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        for ($i = 1; $i <= 4; $i++) {
            $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass'])
                ->assertStatus(401)
                ->assertExactJson(['error' => 'Ungültige Zugangsdaten.']);
        }

        $locked = $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass']);
        $locked->assertStatus(423)
            ->assertExactJson(['error' => 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.'])
            ->assertHeader('Retry-After', '900');

        $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123'])
            ->assertStatus(423);
    }

    // (g) After the window expires the correct password works again, and a
    // successful login clears the counter (fresh failures start at 401).
    public function test_login_succeeds_after_lock_expiry_and_counter_resets(): void
    {
        $this->freezeClock();
        $this->withoutMiddleware(ThrottleRequests::class);
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        for ($i = 1; $i <= 5; $i++) {
            $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass']);
        }

        Carbon::setTestNow(Carbon::now()->addMinutes(16));

        $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123'])
            ->assertOk()
            ->assertCookie('rp_jwt');

        $this->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass'])
            ->assertStatus(401);

        // Success clears an in-window counter too: 4 failures, a success,
        // then failures again must not lock before the fifth new failure.
        $other = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password456')]);
        for ($i = 1; $i <= 4; $i++) {
            $this->postJson('/api/auth/login', ['email' => $other->email, 'password' => 'wrongpass'])->assertStatus(401);
        }
        $this->postJson('/api/auth/login', ['email' => $other->email, 'password' => 'password456'])->assertOk();
        for ($i = 1; $i <= 4; $i++) {
            $this->postJson('/api/auth/login', ['email' => $other->email, 'password' => 'wrongpass'])->assertStatus(401);
        }
        $this->postJson('/api/auth/login', ['email' => $other->email, 'password' => 'wrongpass'])->assertStatus(423);
    }

    // (h) A non-existent address locks identically — no existence oracle.
    public function test_login_lockout_also_applies_to_unknown_address(): void
    {
        $this->freezeClock();
        $this->withoutMiddleware(ThrottleRequests::class);

        for ($i = 1; $i <= 4; $i++) {
            $this->postJson('/api/auth/login', ['email' => 'ghost@example.com', 'password' => 'wrongpass'])
                ->assertStatus(401);
        }

        $this->postJson('/api/auth/login', ['email' => 'ghost@example.com', 'password' => 'wrongpass'])
            ->assertStatus(423)
            ->assertExactJson(['error' => 'Zu viele fehlgeschlagene Anmeldeversuche. Bitte in 15 Minuten erneut versuchen.'])
            ->assertHeader('Retry-After', '900');
    }

    // The IP half of the key: failures from one IP must not lock the same
    // address from another IP (no victim denial-of-service by e-mail alone).
    public function test_login_lockout_is_scoped_to_the_attempting_ip(): void
    {
        $this->withoutMiddleware(ThrottleRequests::class);
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        for ($i = 1; $i <= 5; $i++) {
            $this->withServerVariables(['REMOTE_ADDR' => '198.51.100.23'])
                ->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'wrongpass']);
        }

        $this->withServerVariables(['REMOTE_ADDR' => '203.0.113.7'])
            ->postJson('/api/auth/login', ['email' => $user->email, 'password' => 'password123'])
            ->assertOk();
    }

    // (i) Stricter per-address limit: at most 3 mails per 15 minutes per
    // (e-mail, IP); further requests still answer the generic 200, silently.
    public function test_forgot_password_per_address_limit_stops_further_mail(): void
    {
        Mail::fake();
        $user = User::factory()->create(['brand' => Brand::B2B, 'password' => Hash::make('password123')]);

        for ($i = 1; $i <= 4; $i++) {
            $this->postJson('/api/auth/forgot-password', ['email' => $user->email])
                ->assertOk()
                ->assertExactJson(self::GENERIC);
        }

        $this->assertSame(3, $this->resetMails()->count());
    }

    /** @return Collection<int, ResetPasswordMail> */
    private function resetMails(): Collection
    {
        return Mail::queued(ResetPasswordMail::class);
    }

    private function tokenFromMail(ResetPasswordMail $mail): string
    {
        parse_str((string) parse_url($mail->actionUrl, PHP_URL_QUERY), $query);

        return (string) ($query['token'] ?? '');
    }

    private function freezeClock(): void
    {
        Carbon::setTestNow(Carbon::create(2026, 1, 1, 12, 0, 0));
    }
}
