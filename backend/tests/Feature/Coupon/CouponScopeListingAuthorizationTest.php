<?php

namespace Tests\Feature\Coupon;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Http\Middleware\BrandContextMiddleware;
use App\Models\Coupon;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * GET-Pendants zu den POST-Tests aus CouponOwnershipAuthorizationTest:
 * die Listen-Endpunkte
 *   GET /api/management/galleries/{id}/coupons
 *   GET /api/management/gallery-groups/{id}/coupons
 * dürfen nur Manager der jeweiligen Galerie/Gruppe bedienen und nur Coupons
 * der aktuellen Marke ausliefern.
 *
 * Gefangene Defekte:
 *  - fehlende `authorizeGalleryManage`/`authorizeGroupManage`-Prüfung: jeder
 *    Fotograf läse die Coupons fremder Galerien/Gruppen (Rabattcodes sind
 *    geldwert);
 *  - fehlende Brand-Prüfung: eine Galerie/Gruppe einer fremden Marke wäre
 *    über die ID erreichbar (404 erwartet);
 *  - fehlendes `forCurrentBrand()`: die Liste vermischte Coupons anderer
 *    Marken, obwohl der Kontext eine Marke vorgibt.
 */
class CouponScopeListingAuthorizationTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        $this->withoutMiddleware(BrandContextMiddleware::class);
        BrandRegistry::set(Brand::B2B);
    }

    protected function tearDown(): void
    {
        BrandRegistry::set(null);
        parent::tearDown();
    }

    private function role(UserRole $role): Role
    {
        return Role::firstOrCreate(['name' => $role->value]);
    }

    private function photographer(): User
    {
        $user = User::factory()->create(['brand' => 'rp']);
        $user->roles()->attach($this->role(UserRole::PHOTOGRAPHER));

        return $user;
    }

    private function coupon(string $brand, string $scopeType, string $scopeId, ?User $creator = null): Coupon
    {
        return Coupon::create([
            'brand' => $brand,
            'code' => 'CPN'.strtoupper(Str::random(10)),
            'type' => 'fixed',
            'value' => 500,
            'scope_type' => $scopeType,
            'scope_id' => $scopeId,
            'created_by' => $creator?->id,
            'active' => true,
        ]);
    }

    private function as(User $user): static
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)]);
    }

    private function managedGallery(User $manager): Gallery
    {
        $gallery = Gallery::factory()->create([
            'brand' => 'rp',
            'restricted_photographers' => true,
        ]);
        $manager->photographerGalleries()->attach($gallery->id);

        return $gallery;
    }

    public function test_gallery_manager_lists_only_current_brand_coupons_of_that_gallery(): void
    {
        $manager = $this->photographer();
        $gallery = $this->managedGallery($manager);
        $own = $this->coupon('rp', 'gallery', $gallery->id, $manager);
        $foreignBrand = $this->coupon('srp', 'gallery', $gallery->id, $manager);

        $response = $this->as($manager)
            ->getJson("/api/management/galleries/{$gallery->id}/coupons");

        $response->assertOk();
        $response->assertJsonCount(1, 'data');
        $response->assertJsonPath('data.0.id', $own->id);
        $response->assertJsonMissing(['id' => $foreignBrand->id]);
    }

    public function test_photographer_cannot_list_coupons_of_a_foreign_gallery(): void
    {
        $gallery = Gallery::factory()->create([
            'brand' => 'rp',
            'restricted_photographers' => true,
        ]);
        $this->coupon('rp', 'gallery', $gallery->id);

        $this->as($this->photographer())
            ->getJson("/api/management/galleries/{$gallery->id}/coupons")
            ->assertForbidden()
            ->assertJsonMissing(['scope_id' => $gallery->id]);
    }

    public function test_gallery_of_a_foreign_brand_answers_not_found(): void
    {
        $gallery = Gallery::factory()->create(['brand' => 'srp']);
        $this->coupon('srp', 'gallery', $gallery->id);

        $this->as($this->photographer())
            ->getJson("/api/management/galleries/{$gallery->id}/coupons")
            ->assertNotFound();
    }

    public function test_group_manager_lists_only_current_brand_coupons_of_that_group(): void
    {
        $manager = $this->photographer();
        $group = GalleryGroup::factory()->create(['brand' => 'rp']);
        $manager->photographerGalleryGroups()->attach($group->id);
        $own = $this->coupon('rp', 'meta_gallery', $group->id, $manager);
        $foreignBrand = $this->coupon('srp', 'meta_gallery', $group->id, $manager);

        $response = $this->as($manager)
            ->getJson("/api/management/gallery-groups/{$group->id}/coupons");

        $response->assertOk();
        $response->assertJsonCount(1, 'data');
        $response->assertJsonPath('data.0.id', $own->id);
        $response->assertJsonMissing(['id' => $foreignBrand->id]);
    }

    public function test_photographer_cannot_list_coupons_of_a_foreign_group(): void
    {
        $group = GalleryGroup::factory()->create(['brand' => 'rp']);
        $this->coupon('rp', 'meta_gallery', $group->id);

        $this->as($this->photographer())
            ->getJson("/api/management/gallery-groups/{$group->id}/coupons")
            ->assertForbidden()
            ->assertJsonMissing(['scope_id' => $group->id]);
    }

    public function test_group_of_a_foreign_brand_answers_not_found(): void
    {
        $group = GalleryGroup::factory()->create(['brand' => 'srp']);
        $this->coupon('srp', 'meta_gallery', $group->id);

        $this->as($this->photographer())
            ->getJson("/api/management/gallery-groups/{$group->id}/coupons")
            ->assertNotFound();
    }

    public function test_client_cannot_list_gallery_coupons(): void
    {
        $gallery = Gallery::factory()->create(['brand' => 'rp']);
        $this->coupon('rp', 'gallery', $gallery->id);
        $client = User::factory()->create(['brand' => 'rp']);
        $client->roles()->attach($this->role(UserRole::CLIENT));

        $this->as($client)
            ->getJson("/api/management/galleries/{$gallery->id}/coupons")
            ->assertForbidden();
    }
}
