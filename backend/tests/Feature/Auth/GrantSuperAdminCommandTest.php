<?php

namespace Tests\Feature\Auth;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\TestCase;

/**
 * Explicit super-admin grant (issue #479, option b): existing account only,
 * idempotent, audited.
 */
class GrantSuperAdminCommandTest extends TestCase
{
    use RefreshDatabase;

    public function test_grants_super_admin_to_an_existing_account(): void
    {
        Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $user = User::factory()->create();

        $this->artisan('admin:grant-super-admin', ['email' => $user->email])->assertSuccessful();

        $this->assertTrue($user->fresh()->roles()->where('name', UserRole::SUPER_ADMIN->value)->exists());
    }

    public function test_is_idempotent(): void
    {
        Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);
        $user = User::factory()->create();

        $this->artisan('admin:grant-super-admin', ['email' => $user->email])->assertSuccessful();
        $this->artisan('admin:grant-super-admin', ['email' => $user->email])->assertSuccessful();

        $this->assertSame(1, $user->fresh()->roles()->where('name', UserRole::SUPER_ADMIN->value)->count());
    }

    public function test_refuses_an_unknown_address_and_creates_no_account(): void
    {
        Role::query()->firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]);

        $this->artisan('admin:grant-super-admin', ['email' => 'nobody@example.com'])->assertFailed();

        $this->assertSame(0, User::query()->count());
    }
}
