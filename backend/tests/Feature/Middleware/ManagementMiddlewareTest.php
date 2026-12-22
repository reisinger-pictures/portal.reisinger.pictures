<?php

namespace Tests\Feature\Middleware;

use App\Enums\UserRole;
use App\Models\Org;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ManagementMiddlewareTest extends TestCase
{
    use RefreshDatabase;

    public function test_management_route_without_token_returns_401_not_500(): void
    {
        // H4 regression: without a JWT, auth()->user() is null. Before the fix
        // the middleware dereferenced null and returned a 500. It must return 401.
        $response = $this->getJson('/api/management/galleries');

        $response->assertStatus(401);
    }

    public function test_client_gets_403_on_management_route(): void
    {
        // A client has no admin/photographer/org-admin role → management middleware must 403.
        $client = User::factory()->create();
        $client->roles()->attach(Role::firstOrCreate(['name' => UserRole::CLIENT->value]));

        $token = AuthTokenFactory::forUser($client);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/galleries');

        $response->assertStatus(403);
    }

    public function test_admin_can_access_management_route(): void
    {
        $admin = User::factory()->create();
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ADMIN->value]));

        $token = AuthTokenFactory::forUser($admin);
        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/galleries');

        $response->assertStatus(200);
    }

    public function test_photographer_is_allowed_on_gallery_routes_but_not_on_user_admin(): void
    {
        // The photographer prefix list is an allow-list, not "any management
        // route": galleries belong to the job, user administration does not.
        $photographer = User::factory()->create();
        $photographer->roles()->attach(Role::firstOrCreate(['name' => UserRole::PHOTOGRAPHER->value]));
        $token = AuthTokenFactory::forUser($photographer);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/galleries')
            ->assertStatus(200);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/users')
            ->assertStatus(403)
            ->assertJsonPath('error', 'Zutritt verweigert. Keine ausreichenden Berechtigungen.');
    }

    public function test_org_admin_is_allowed_on_user_admin_but_not_on_galleries(): void
    {
        // isOrgAdmin() also requires an org: a role without one is not an org admin.
        $orgAdmin = User::factory()->create(['org_id' => Org::factory()->create()->id]);
        $orgAdmin->roles()->attach(Role::firstOrCreate(['name' => UserRole::ORG_ADMIN->value]));
        $token = AuthTokenFactory::forUser($orgAdmin);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/users')
            ->assertStatus(200);

        $this->withHeaders(['Authorization' => "Bearer $token"])
            ->getJson('/api/management/galleries')
            ->assertStatus(403);
    }
}
