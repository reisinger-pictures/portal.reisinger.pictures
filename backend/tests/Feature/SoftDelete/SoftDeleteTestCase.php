<?php

declare(strict_types=1);

namespace Tests\Feature\SoftDelete;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Tests\TestCase;

/** Shared auth/brand helpers for the soft-delete and Papierkorb API tests. */
abstract class SoftDeleteTestCase extends TestCase
{
    use RefreshDatabase;

    protected User $admin;

    protected User $photographer;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        BrandRegistry::clearCache();
        BrandRegistry::set(Brand::B2B);
        Mail::fake();

        $this->admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
    }

    protected function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    protected function assertTrashed(string $table, mixed $id, User $actor): void
    {
        $row = DB::table($table)->where('id', $id)->first();
        $this->assertNotNull($row, 'The soft-deleted row must still exist.');
        $this->assertNotNull($row->deleted_at);
        $this->assertSame((string) $actor->getKey(), (string) $row->deleted_by);
    }

    protected function assertRestored(string $table, mixed $id): void
    {
        $row = DB::table($table)->where('id', $id)->first();
        $this->assertNotNull($row);
        $this->assertNull($row->deleted_at);
        $this->assertNull($row->deleted_by);
    }

    protected function restore(string $domain, mixed $id, ?User $actor = null)
    {
        return $this->actingAs($actor ?? $this->admin, 'api')
            ->postJson("/api/management/trash/{$domain}/{$id}/restore");
    }
}
