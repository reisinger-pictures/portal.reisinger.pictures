<?php

namespace Tests\Feature;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

class ContractDownloadControllerTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        // The management middleware compares the actor's brand with the
        // request brand (host-derived default 'rp' in tests). Use the real
        // brand everywhere instead of a fake config the middleware never sees.
        BrandRegistry::set(Brand::B2B);
    }

    protected function tearDown(): void
    {
        BrandRegistry::set(null);
        parent::tearDown();
    }

    public function test_super_admin_can_download_closed_contract()
    {
        // Brand-bound isolation: the actor must belong to the contract's brand.
        $admin = User::factory()->create(['brand' => Brand::B2B]);
        $admin->roles()->attach(
            Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value])
        );
        $token = AuthTokenFactory::forUser($admin);

        $contract = Contract::create([
            'status' => 'closed',
            'type' => 'contract',
            'brand' => Brand::B2B,
            'terms_html' => '<p>Test Contract</p>',
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Test'],
            'available_roles' => ['buyer'],
        ]);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/contracts/'.$contract->id.'/download');

        $response->assertStatus(200);
        $response->assertHeader('Content-Type', 'application/pdf');
    }

    public function test_cannot_download_open_contract()
    {
        // Matching brand, so the 403 proves the lifecycle check, not isolation.
        $admin = User::factory()->create(['brand' => Brand::B2B]);
        $admin->roles()->attach(
            Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value])
        );
        $token = AuthTokenFactory::forUser($admin);

        $contract = Contract::create([
            'status' => 'active',
            'type' => 'contract',
            'brand' => Brand::B2B,
            'terms_html' => '<p>Test Contract</p>',
            'items' => [],
            'discounts' => [],
            'billing_details' => ['name' => 'Test'],
            'available_roles' => ['buyer'],
        ]);

        $response = $this->withHeaders(['Authorization' => 'Bearer '.$token])
            ->getJson('/api/management/contracts/'.$contract->id.'/download');

        $response->assertStatus(403);
    }
}
