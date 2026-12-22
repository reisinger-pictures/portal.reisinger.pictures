<?php

namespace Tests\Support;

use App\Enums\Brand;
use App\Models\Role;
use App\Models\User;

/**
 * Die drei Nutzer-Fixturen, die jedes Workflow-Board- und Handoff-Testfall
 * braucht (Test-Audit #500): Rollen-Nutzer, Super-Admin und der Auth-Header.
 */
trait CreatesWorkflowUsers
{
    protected function createUserWithRole(string $roleName): User
    {
        $user = User::factory()->create([
            'brand' => $roleName === 'super_admin' ? null : Brand::B2B->value,
        ]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $roleName]));

        return $user;
    }

    protected function createSuperAdmin(): User
    {
        return $this->createUserWithRole('super_admin');
    }

    protected function authHeaders(User $user): array
    {
        return [
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($user),
            'Accept' => 'application/json',
        ];
    }
}
