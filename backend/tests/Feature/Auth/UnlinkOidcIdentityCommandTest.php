<?php

namespace Tests\Feature\Auth;

use App\Enums\UserRole;
use App\Models\ExternalIdentity;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * SSO recovery command (issue #479): removes only the external identity link,
 * keeps account and roles, filters by issuer, is idempotent and needs an
 * explicit confirmation (or --force on non-interactive servers).
 */
class UnlinkOidcIdentityCommandTest extends TestCase
{
    use RefreshDatabase;

    private function linkedUser(string $issuer = 'https://auth.example.test/application/o/portal/'): User
    {
        $user = User::factory()->create();
        ExternalIdentity::query()->create([
            'user_id' => $user->getKey(),
            'issuer' => $issuer,
            'subject' => 'subject-1',
            'linked_at' => now(),
        ]);

        return $user;
    }

    public function test_removes_the_link_but_keeps_the_account_and_its_roles(): void
    {
        Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $user = $this->linkedUser();
        $user->roles()->attach(Role::query()->where('name', UserRole::SUPER_ADMIN->value)->firstOrFail()->getKey());

        $this->artisan('admin:unlink-oidc', ['email' => $user->email, '--force' => true])->assertSuccessful();

        $this->assertSame(0, ExternalIdentity::query()->where('user_id', $user->getKey())->count());
        $this->assertNotNull($user->fresh());
        $this->assertTrue($user->fresh()->roles()->where('name', UserRole::SUPER_ADMIN->value)->exists());
    }

    public function test_issuer_filter_removes_only_matching_links(): void
    {
        $user = $this->linkedUser('https://auth.example.test/application/o/portal/');
        ExternalIdentity::query()->create([
            'user_id' => $user->getKey(),
            'issuer' => 'https://other-idp.example.test/',
            'subject' => 'subject-2',
            'linked_at' => now(),
        ]);

        $this->artisan('admin:unlink-oidc', [
            'email' => $user->email,
            '--issuer' => 'https://auth.example.test/application/o/portal/',
            '--force' => true,
        ])->assertSuccessful();

        $remaining = ExternalIdentity::query()->where('user_id', $user->getKey())->pluck('issuer')->all();
        $this->assertSame(['https://other-idp.example.test/'], $remaining);
    }

    public function test_is_idempotent_without_a_link(): void
    {
        $user = User::factory()->create();

        $this->artisan('admin:unlink-oidc', ['email' => $user->email, '--force' => true])->assertSuccessful();

        $this->assertSame(0, ExternalIdentity::query()->count());
    }

    public function test_refuses_an_unknown_address(): void
    {
        $this->artisan('admin:unlink-oidc', ['email' => 'nobody@example.com', '--force' => true])->assertFailed();

        $this->assertSame(0, ExternalIdentity::query()->count());
    }

    public function test_requires_confirmation_without_force(): void
    {
        $user = $this->linkedUser();

        $this->artisan('admin:unlink-oidc', ['email' => $user->email])
            ->expectsConfirmation('Remove these SSO identity links? The account keeps its roles and sessions.', 'no')
            ->assertFailed();

        $this->assertSame(1, ExternalIdentity::query()->where('user_id', $user->getKey())->count());
    }
}
