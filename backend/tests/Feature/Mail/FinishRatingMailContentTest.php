<?php

namespace Tests\Feature\Mail;

use App\Enums\UserRole;
use App\Mail\RatingFinishedMail;
use App\Models\Gallery;
use App\Models\GalleryNotificationSubscription;
use App\Models\Role;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Bindet die tatsächlich versendete RatingFinishedMail an Klasse, Empfänger
 * und Inhalt. Die bestehenden Tests prüfen nur `assertQueuedCount(1)` bzw.
 * `assertNothingSent()` – sie würden eine Mailable mit falschem Empfänger
 * oder falschem Galerie-/Kundennamen nicht fangen.
 *
 * Gefangene Defekte:
 *  - `Mail::to($client->email)` statt an den abonnierten Fotografen;
 *  - vertauschte Konstruktor-Parameter (Kunde als "notifiedUser");
 *  - eine andere Mailable-Klasse am selben Aufruf;
 *  - ein leerer/falscher View, der die Galerie oder den Kunden nicht nennt.
 */
class FinishRatingMailContentTest extends TestCase
{
    use RefreshDatabase;

    private function role(UserRole $role): Role
    {
        return Role::firstOrCreate(['name' => $role->value]);
    }

    public function test_finish_rating_queues_the_rating_mail_to_the_subscribed_photographer_with_content(): void
    {
        Mail::fake();

        $gallery = Gallery::factory()->create(['type' => 'delivery', 'brand' => 'rp']);

        $photographer = User::factory()->create(['brand' => 'rp', 'name' => 'Fotografin Frida']);
        $photographer->roles()->attach($this->role(UserRole::PHOTOGRAPHER));
        $photographer->galleries()->attach($gallery->id);
        GalleryNotificationSubscription::subscribe($photographer->id, $gallery->id);

        $unsubscribed = User::factory()->create(['brand' => 'rp', 'name' => 'Fotograf Udo']);
        $unsubscribed->roles()->attach($this->role(UserRole::PHOTOGRAPHER));
        $unsubscribed->galleries()->attach($gallery->id);

        $client = User::factory()->create(['brand' => 'rp', 'name' => 'Kunde Karl']);
        $client->roles()->attach($this->role(UserRole::CLIENT));
        $client->galleries()->attach($gallery->id);

        $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($client)])
            ->postJson("/api/galleries/{$gallery->id}/finish-rating")
            ->assertOk()
            ->assertJsonPath('success', true);

        Mail::assertQueued(RatingFinishedMail::class, function (RatingFinishedMail $mail) use ($photographer, $client, $gallery): bool {
            return $mail->hasTo($photographer->email)
                && $mail->notifiedUserName === $photographer->name
                && $mail->clientName === $client->name
                && $mail->clientEmail === $client->email
                && $mail->galleryName === $gallery->name;
        });
        Mail::assertQueuedCount(1);
        Mail::assertNotQueued(RatingFinishedMail::class, fn (RatingFinishedMail $mail): bool => $mail->hasTo($unsubscribed->email)
            || $mail->hasTo($client->email));

        $mail = Mail::queued(RatingFinishedMail::class)->first();
        $this->assertNotNull($mail);
        $html = $mail->render();

        $this->assertStringContainsString($gallery->name, $html);
        $this->assertStringContainsString($client->name, $html);
        $this->assertStringContainsString($client->email, $html);
        $this->assertStringContainsString($photographer->name, $html);
        $this->assertSame("Auswahl abgeschlossen: {$gallery->name}", $mail->subject);
    }
}
