<?php

namespace Tests\Feature;

use App\Enums\AutoJoinPolicy;
use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Org;
use App\Models\OrgInvite;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Hash;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class OrgIsolationTest extends TestCase
{
    use RefreshDatabase;

    public function test_org_admin_cannot_update_or_delete_user_from_other_org()
    {
        $roleManager = Role::firstOrCreate(['name' => UserRole::ORG_ADMIN->value]);

        $orgA = Org::create(['name' => 'Org A', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);
        $orgB = Org::create(['name' => 'Org B', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);

        $managerA = User::factory()->create(['brand' => Brand::B2B]);
        $managerA->roles()->attach($roleManager);
        $managerA->org_id = $orgA->id;
        $managerA->save();

        $userB = User::factory()->create(['brand' => Brand::B2B]);
        $userB->org_id = $orgB->id;
        $userB->save();

        $token = AuthTokenFactory::forUser($managerA);

        // Flow AI: Update attempt on cross-org user -> Expect 403
        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->putJson("/api/management/users/{$userB->id}", [
                'role_ids' => [],
                'gallery_group_ids' => [],
                'gallery_ids' => [],
                'can_edit_metadata' => false,
                'brand' => 'rp',
            ])
            ->assertStatus(403);

        // Flow AI: Delete attempt on cross-org user -> Expect 403
        $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->deleteJson("/api/management/users/{$userB->id}")
            ->assertStatus(403);

        // Flow S & U: Scope attempt -> Must not see users from Org B
        $res = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/users');

        $res->assertStatus(200);
        $usersReturned = collect($res->json('data'));
        $this->assertEmpty($usersReturned->where('id', $userB->id));
    }

    public function test_org_admin_can_only_see_own_orgs()
    {
        $roleManager = Role::firstOrCreate(['name' => 'org_admin']);

        $orgA = Org::create(['name' => 'Org A', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);
        $orgB = Org::create(['name' => 'Org B', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);

        $managerA = User::factory()->create(['brand' => Brand::B2B]);
        $managerA->roles()->attach($roleManager);
        $managerA->org_id = $orgA->id;
        $managerA->save();

        $token = AuthTokenFactory::forUser($managerA);

        $res = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/orgs');

        $res->assertStatus(200);
        $orgsReturned = collect($res->json());
        $this->assertNotEmpty($orgsReturned->where('id', $orgA->id));
        $this->assertEmpty($orgsReturned->where('id', $orgB->id));
    }

    public function test_user_is_auto_joined_to_org_based_on_domain()
    {
        $org = Org::create(['name' => 'B2B Corp', 'domain' => 'B2B-Corp.COM', 'invoice_frequency' => 'monthly', 'brand' => Brand::B2B]);

        // A passwordless account, as SSO provisioning creates it.
        $user = User::factory()->create([
            'email' => 'john.doe@b2b-corp.com',
            'brand' => Brand::B2B,
            'password' => null,
        ]);
        $this->assertNull($user->org_id, 'User should NOT be joined to org before e-mail ownership is proven');

        $rawToken = 'test-auto-join-token';
        DB::table('password_reset_tokens')->insert([
            'email' => 'john.doe@b2b-corp.com',
            'token' => Hash::make($rawToken),
            'created_at' => now(),
        ]);

        // The activation link proves e-mail ownership and triggers the deferred auto-join.
        $this->postJson('/api/auth/activate', [
            'email' => 'john.doe@b2b-corp.com',
            'token' => $rawToken,
        ])->assertStatus(200);

        $user->refresh();

        $this->assertEquals($org->id, $user->org_id);
        $this->assertTrue($user->roles->contains('name', UserRole::CLIENT->value));
    }

    public function test_deferred_auto_join_with_subdomain_email()
    {
        $org = Org::create(['name' => 'Subdomain Corp', 'domain' => 'sub.b2b-corp.com', 'invoice_frequency' => 'monthly', 'brand' => Brand::B2B]);

        $user = User::factory()->create([
            'email' => 'jane.doe@sub.b2b-corp.com',
            'brand' => Brand::B2B,
            'password' => null,
        ]);
        $this->assertNull($user->org_id, 'Should not be joined before e-mail ownership is proven');

        $rawToken = 'test-subdomain-token';
        DB::table('password_reset_tokens')->insert([
            'email' => 'jane.doe@sub.b2b-corp.com',
            'token' => Hash::make($rawToken),
            'created_at' => now(),
        ]);

        $this->postJson('/api/auth/activate', [
            'email' => 'jane.doe@sub.b2b-corp.com',
            'token' => $rawToken,
        ])->assertStatus(200);

        $user->refresh();
        $this->assertEquals($org->id, $user->org_id);
        $this->assertTrue($user->roles->contains('name', UserRole::CLIENT->value));
    }

    public function test_org_admin_cannot_view_other_org_details()
    {
        $roleManager = Role::firstOrCreate(['name' => 'org_admin']);

        $orgA = Org::create(['name' => 'Org A', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);
        $orgB = Org::create(['name' => 'Org B', 'invoice_frequency' => 'immediate', 'brand' => Brand::B2B]);

        $managerA = User::factory()->create(['brand' => Brand::B2B]);
        $managerA->roles()->attach($roleManager);
        $managerA->org_id = $orgA->id;
        $managerA->save();

        $token = AuthTokenFactory::forUser($managerA);

        // Versuch, Org B abzurufen
        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson("/api/management/orgs/{$orgB->id}");

        $response->assertStatus(403);
    }
}
