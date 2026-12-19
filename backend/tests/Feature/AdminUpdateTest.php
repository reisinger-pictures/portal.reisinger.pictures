<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use Illuminate\Console\Command;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Config;
use Tests\TestCase;

class AdminUpdateTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();

        Config::set('admin.email', 'bootstrap-admin@example.test');
    }

    public function test_admin_update_creates_the_admin_with_every_role_and_no_password(): void
    {
        foreach (UserRole::cases() as $role) {
            Role::firstOrCreate(['name' => $role->value]);
        }

        $this->artisan('admin:update')->assertExitCode(Command::SUCCESS);

        $admin = User::where('email', 'bootstrap-admin@example.test')->firstOrFail();
        // Web login is SSO-only: the bootstrap account must not carry a
        // password that would look like a usable login.
        $this->assertNull($admin->password);
        $this->assertEqualsCanonicalizing(
            array_map(static fn (UserRole $role): string => $role->value, UserRole::cases()),
            $admin->roles()->pluck('name')->all(),
        );
    }

    public function test_admin_update_clears_a_legacy_password_hash(): void
    {
        $admin = User::factory()->create([
            'email' => 'bootstrap-admin@example.test',
            'password' => 'legacy-password-hash',
        ]);

        $this->artisan('admin:update')->assertExitCode(Command::SUCCESS);

        $this->assertNull($admin->refresh()->password);
    }

    public function test_admin_update_is_idempotent(): void
    {
        $this->artisan('admin:update')->assertExitCode(Command::SUCCESS);
        $this->artisan('admin:update')->assertExitCode(Command::SUCCESS);

        $this->assertSame(1, User::where('email', 'bootstrap-admin@example.test')->count());
    }

    public function test_admin_update_fails_closed_without_an_email(): void
    {
        Config::set('admin.email');

        $this->artisan('admin:update')->assertExitCode(Command::FAILURE);

        $this->assertDatabaseCount('users', 0);
    }
}
