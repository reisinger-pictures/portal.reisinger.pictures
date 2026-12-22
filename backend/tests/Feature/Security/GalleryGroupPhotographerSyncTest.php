<?php

namespace Tests\Feature\Security;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * POST /api/management/gallery-groups/{id}/sync-photographers schreibt die
 * Fotografen-Zuweisung einer Gruppe (attach/detach). Die Suite bindet:
 *
 *  - die Wirkung: attach legt die Pivot-Zeile an, detach entfernt sie;
 *  - das Gate: eine fremde Marke, eine Gruppe ohne Beziehung zum Fotografen
 *    und ein Nicht-Manager dürfen nicht schreiben;
 *  - die Brand-Grenze des Ziels: ein Fotograf einer fremden Marke darf nicht
 *    in die Gruppe eines anderen Brands gezogen werden.
 *
 * Gefangene Defekte: ein fehlender `Gate`/`canManageGalleryGroup`-Check
 * (jeder Fotograf könnte sich in fremde Gruppen eintragen), ein `detach`
 * ohne Wirkung bzw. ein attach, das die Pivot-Zeile nur im Speicher setzt,
 * und ein `SyncGalleryAccessRequest`, das die Zielmarke nicht prüft.
 */
class GalleryGroupPhotographerSyncTest extends TestCase
{
    use RefreshDatabase;

    private function role(UserRole $role): Role
    {
        return Role::firstOrCreate(['name' => $role->value]);
    }

    private function user(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach($this->role($role));

        return $user;
    }

    private function as(User $user): static
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)]);
    }

    public function test_manager_photographer_can_attach_a_photographer_to_the_group(): void
    {
        $group = GalleryGroup::factory()->create();
        $manager = $this->user(UserRole::PHOTOGRAPHER);
        $manager->photographerGalleryGroups()->attach($group->id);
        $target = $this->user(UserRole::PHOTOGRAPHER);

        $this->as($manager)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $target->id,
                'action' => 'attach',
            ])
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseHas('photographer_gallery_groups', [
            'user_id' => $target->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_manager_photographer_can_detach_a_photographer_from_the_group(): void
    {
        $group = GalleryGroup::factory()->create();
        $manager = $this->user(UserRole::PHOTOGRAPHER);
        $manager->photographerGalleryGroups()->attach($group->id);
        $target = $this->user(UserRole::PHOTOGRAPHER);
        $target->photographerGalleryGroups()->attach($group->id);

        $this->as($manager)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $target->id,
                'action' => 'detach',
            ])
            ->assertOk();

        $this->assertDatabaseMissing('photographer_gallery_groups', [
            'user_id' => $target->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_photographer_cannot_sync_a_group_of_a_foreign_brand(): void
    {
        $group = GalleryGroup::factory()->create(['brand' => 'srp']);
        $actor = $this->user(UserRole::PHOTOGRAPHER);
        $target = $this->user(UserRole::PHOTOGRAPHER);

        $this->as($actor)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $target->id,
                'action' => 'attach',
            ])
            ->assertForbidden();

        $this->assertDatabaseMissing('photographer_gallery_groups', [
            'user_id' => $target->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_photographer_without_relation_to_a_non_empty_group_cannot_sync(): void
    {
        $group = GalleryGroup::factory()->create();
        Gallery::factory()->create([
            'gallery_group_id' => $group->id,
            'restricted_photographers' => true,
        ]);
        $actor = $this->user(UserRole::PHOTOGRAPHER);
        $target = $this->user(UserRole::PHOTOGRAPHER);

        $this->as($actor)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $target->id,
                'action' => 'attach',
            ])
            ->assertForbidden();

        $this->assertDatabaseMissing('photographer_gallery_groups', [
            'user_id' => $target->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_client_is_not_a_manager_and_cannot_sync(): void
    {
        $group = GalleryGroup::factory()->create();
        $client = $this->user(UserRole::CLIENT);
        $target = $this->user(UserRole::PHOTOGRAPHER);

        $this->as($client)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $target->id,
                'action' => 'attach',
            ])
            ->assertForbidden();

        $this->assertDatabaseMissing('photographer_gallery_groups', [
            'user_id' => $target->id,
            'gallery_group_id' => $group->id,
        ]);
    }

    public function test_target_photographer_of_a_foreign_brand_is_rejected(): void
    {
        $group = GalleryGroup::factory()->create();
        $manager = $this->user(UserRole::PHOTOGRAPHER);
        $manager->photographerGalleryGroups()->attach($group->id);
        $foreignTarget = $this->user(UserRole::PHOTOGRAPHER, 'srp');

        $this->as($manager)
            ->postJson("/api/management/gallery-groups/{$group->id}/sync-photographers", [
                'user_id' => $foreignTarget->id,
                'action' => 'attach',
            ])
            ->assertForbidden();

        $this->assertDatabaseMissing('photographer_gallery_groups', [
            'user_id' => $foreignTarget->id,
            'gallery_group_id' => $group->id,
        ]);
    }
}
