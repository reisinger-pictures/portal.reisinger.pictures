<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Photo;
use App\Models\PhotoMetadataVersion;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Str;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * IDOR-Regel (features/tech/04-testing-guidelines.md §3) für
 * GET /api/photos/{id}/versions.
 *
 * Der Endpunkt gibt die Metadaten-Historie eines Fotos heraus. `viewVersions`
 * ist bewusst strenger als `view`: nur wer die Galerie *verwalten* darf
 * (Fotograf/Admin), sieht die Versionen. Ein Test, der nur den 200-Fall prüft,
 * würde eine Policy fangen, die versehentlich `view` statt `viewVersions`
 * verwendet und damit jedem Galerie-Zugriff (Kunde, Gast) die Historie
 * inklusive interner Bearbeiternamen öffnet.
 */
class PhotoVersionsAuthorizationTest extends TestCase
{
    use RefreshDatabase;

    private function role(UserRole $role): Role
    {
        return Role::firstOrCreate(['name' => $role->value]);
    }

    private function photographer(): User
    {
        $user = User::factory()->create();
        $user->roles()->attach($this->role(UserRole::PHOTOGRAPHER));

        return $user;
    }

    private function galleryWithPhoto(): array
    {
        $gallery = Gallery::factory()->create([
            'type' => 'delivery',
            'restricted_photographers' => true,
        ]);
        $photo = Photo::factory()->create([
            'gallery_id' => $gallery->id,
            'title' => 'Aktueller Titel',
        ]);
        PhotoMetadataVersion::create([
            'photo_id' => $photo->id,
            'user_id' => User::factory()->create()->id,
            'title' => 'Vertraulicher Vorzustand',
        ]);

        return [$gallery, $photo];
    }

    public function test_assigned_photographer_sees_the_versions_of_their_photo(): void
    {
        [$gallery, $photo] = $this->galleryWithPhoto();
        $photographer = $this->photographer();
        $photographer->photographerGalleries()->attach($gallery->id);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($photographer),
        ])->getJson("/api/photos/{$photo->id}/versions");

        $response->assertOk();
        $response->assertJsonCount(1);
        $response->assertJsonPath('0.photo_id', $photo->id);
        $response->assertJsonPath('0.title', 'Vertraulicher Vorzustand');
    }

    public function test_foreign_photographer_is_denied_the_versions(): void
    {
        [$gallery, $photo] = $this->galleryWithPhoto();
        $owner = $this->photographer();
        $owner->photographerGalleries()->attach($gallery->id);
        $foreign = $this->photographer();

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($foreign),
        ])->getJson("/api/photos/{$photo->id}/versions");

        $response->assertForbidden();
        $response->assertJsonMissing(['title' => 'Vertraulicher Vorzustand']);
    }

    public function test_client_with_gallery_access_is_denied_the_versions(): void
    {
        [$gallery, $photo] = $this->galleryWithPhoto();
        $client = User::factory()->create();
        $client->roles()->attach($this->role(UserRole::CLIENT));
        $client->galleries()->attach($gallery->id);

        $response = $this->withHeaders([
            'Authorization' => 'Bearer '.AuthTokenFactory::forUser($client),
        ])->getJson("/api/photos/{$photo->id}/versions");

        $response->assertForbidden();
        $response->assertJsonMissing(['title' => 'Vertraulicher Vorzustand']);
    }

    public function test_guest_with_active_gallery_invite_is_denied_the_versions(): void
    {
        [$gallery, $photo] = $this->galleryWithPhoto();
        $invite = GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => 'versions-guest-invite-'.Str::uuid(),
        ]);
        $guestId = (string) Str::uuid();

        $token = AuthTokenFactory::claims([
            'sub' => 'guest_'.$guestId,
            'guest_id' => $guestId,
            'guest_name' => 'Gast',
            'guest_invite_id' => $invite->id,
            'transient_galleries' => [$gallery->id],
        ])->asGuest();

        $response = $this->withHeaders([
            'Authorization' => "Bearer {$token}",
        ])->getJson("/api/photos/{$photo->id}/versions");

        $response->assertForbidden();
        $response->assertJsonMissing(['title' => 'Vertraulicher Vorzustand']);
    }
}
