<?php

namespace Tests\Feature\Auth;

use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Str;
use Laravel\Sanctum\PersonalAccessToken;
use Tests\Support\AuthTokenFactory;
use Tests\Support\BrowserSessionFactory;
use Tests\TestCase;

/**
 * Self-service API tokens for the Lightroom plugin (issue #484).
 *
 * The plugin is a browserless native client and can only use a Bearer
 * credential. These tests pin the contract the plugin and the frontend build
 * on: plaintext exactly once, only the hash at rest, no abilities, a 365-day
 * window, legacy `refresh` rows hidden but revocable, own tokens only, no
 * token store for DB-less guests, and minting only from the browser session.
 */
class ApiTokenControllerTest extends TestCase
{
    use RefreshDatabase;

    /** @return array<string, string> */
    private function headers(string $credential): array
    {
        return ['Authorization' => 'Bearer '.$credential];
    }

    private function bearerFor(User $user): string
    {
        return AuthTokenFactory::forUser($user);
    }

    /**
     * A real browser session with its CSRF credentials (the frontend path).
     *
     * @return array{plain: string, csrf: string, headers: array<string, string>}
     */
    private function browserSession(User $user): array
    {
        $session = BrowserSessionFactory::forUser($user);
        $csrf = $this->csrfCredentials($session['plain']);

        return ['plain' => $session['plain'], 'csrf' => $csrf['cookie'], 'headers' => $csrf['headers']];
    }

    /**
     * @param  array{plain: string, csrf: string, headers: array<string, string>}  $session
     */
    private function withBrowserSession(array $session): self
    {
        return $this->withUnencryptedCookie($this->sessionCookieName(), $session['plain'])
            ->withUnencryptedCookie('XSRF-TOKEN', $session['csrf'])
            ->withHeaders($session['headers'])
            ->withCredentials();
    }

    public function test_store_returns_the_plaintext_once_and_persists_only_the_hash(): void
    {
        $user = User::factory()->create();

        $response = $this->withBrowserSession($this->browserSession($user))
            ->postJson('/api/auth/tokens', ['name' => 'Lightroom Plugin']);

        $response->assertStatus(201)
            ->assertJsonPath('name', 'Lightroom Plugin')
            ->assertJsonStructure(['token', 'name', 'expires_at']);

        $plain = (string) $response->json('token');
        $this->assertMatchesRegularExpression('/^\d+\|[A-Za-z0-9]+$/', $plain);
        [$id, $secret] = explode('|', $plain, 2);

        $record = PersonalAccessToken::find((int) $id);
        $this->assertInstanceOf(PersonalAccessToken::class, $record);
        $this->assertSame(hash('sha256', $secret), $record->token);
        $this->assertNotSame($secret, $record->token);
        // Abilities are transport only (D-78): no wildcard authority.
        $this->assertSame([], $record->abilities);
        $this->assertSame($user->id, $record->tokenable_id);

        $expiresAt = Carbon::parse((string) $response->json('expires_at'));
        $this->assertTrue($expiresAt->between(now()->addDays(364), now()->addDays(366)));
        $this->assertEqualsWithDelta($expiresAt->getTimestamp(), $record->expires_at->getTimestamp(), 2);
    }

    public function test_store_defaults_the_name_and_rejects_refresh_empty_and_overlong_names(): void
    {
        $user = User::factory()->create();
        $session = $this->browserSession($user);

        $this->withBrowserSession($session)
            ->postJson('/api/auth/tokens')
            ->assertStatus(201)
            ->assertJsonPath('name', 'Lightroom Plugin');

        foreach ([
            ['name' => 'refresh'],
            ['name' => ''],
            ['name' => str_repeat('a', 65)],
        ] as $payload) {
            $this->withBrowserSession($session)
                ->postJson('/api/auth/tokens', $payload)
                ->assertStatus(422)
                ->assertJsonValidationErrors('name');
        }

        $this->assertSame(1, PersonalAccessToken::query()
            ->where('tokenable_id', $user->id)
            ->where('name', 'Lightroom Plugin')
            ->count());
    }

    public function test_store_uses_the_configured_ttl_and_falls_back_for_invalid_values(): void
    {
        $user = User::factory()->create();
        $session = $this->browserSession($user);

        config()->set('auth.api_tokens.ttl_days', 7);
        $configured = $this->withBrowserSession($session)
            ->postJson('/api/auth/tokens', ['name' => 'Kurz'])
            ->assertStatus(201);
        $expiresAt = Carbon::parse((string) $configured->json('expires_at'));
        $this->assertTrue($expiresAt->between(now()->addDays(6), now()->addDays(8)));

        // A zero/negative/absent setting never issues an immediately expiring
        // token: the documented default applies.
        config()->set('auth.api_tokens.ttl_days', 0);
        $fallback = $this->withBrowserSession($session)
            ->postJson('/api/auth/tokens', ['name' => 'Standard'])
            ->assertStatus(201);
        $fallbackExpiry = Carbon::parse((string) $fallback->json('expires_at'));
        $this->assertTrue($fallbackExpiry->between(now()->addDays(364), now()->addDays(366)));
    }

    public function test_index_reports_the_same_default_name_the_store_applies(): void
    {
        $user = User::factory()->create();

        $response = $this->actingAs($user, 'api')->getJson('/api/auth/tokens');

        $response->assertOk()
            ->assertJsonPath('default_name', 'Lightroom Plugin');
    }

    public function test_the_issued_token_authenticates_as_a_bearer_credential(): void
    {
        $user = User::factory()->create();
        $plain = $user->createToken('Lightroom Plugin', [], now()->addDays(365))->plainTextToken;

        Auth::forgetGuards();

        $this->withHeaders($this->headers($plain))
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $user->id);

        // The portal bearer driver maintains "last used", so the profile list
        // shows whether a long-lived token is actually in use.
        $this->assertNotNull(
            PersonalAccessToken::find(explode('|', $plain, 2)[0])?->last_used_at
        );

        // The same Bearer token also administers the token list: the guard
        // resolves the identical account.
        $this->withHeaders($this->headers($plain))
            ->getJson('/api/auth/tokens')
            ->assertOk()
            ->assertJsonPath('tokens.0.name', 'Lightroom Plugin');
    }

    public function test_a_bearer_credential_cannot_mint_a_successor_token(): void
    {
        $user = User::factory()->create();

        // A leaked long-lived PAT must not extend its own credential graph.
        $this->withHeaders($this->headers($this->bearerFor($user)))
            ->postJson('/api/auth/tokens', ['name' => 'Nachfolger'])
            ->assertForbidden();

        $this->assertDatabaseMissing('personal_access_tokens', ['name' => 'Nachfolger']);
    }

    public function test_index_lists_only_own_non_legacy_tokens_newest_first_without_plaintext(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();

        $this->travelTo(now()->subMinutes(5));
        $older = $user->createToken('Älterer Token', ['*'], now()->addDays(30));
        $this->travelBack();
        $newer = $user->createToken('Neuer Token', ['*'], now()->addDays(30));
        $user->createToken('refresh', ['*'], now()->addDay());
        $other->createToken('Fremder Token', ['*'], now()->addDay());

        $response = $this->actingAs($user, 'api')->getJson('/api/auth/tokens');

        $response->assertOk()->assertJsonCount(2, 'tokens');
        $this->assertSame(['Neuer Token', 'Älterer Token'], array_column($response->json('tokens'), 'name'));
        $this->assertSame(
            ['id', 'name', 'created_at', 'last_used_at', 'expires_at'],
            array_keys($response->json('tokens.0')),
        );
        $this->assertIsString($response->json('tokens.0.id'));
        $this->assertNull($response->json('tokens.0.last_used_at'));

        $body = (string) $response->getContent();
        foreach ([$older, $newer] as $issued) {
            $secret = explode('|', $issued->plainTextToken, 2)[1];
            $this->assertStringNotContainsString($secret, $body);
        }
    }

    public function test_destroy_revokes_an_own_token_and_the_bearer_stops_working(): void
    {
        $user = User::factory()->create();

        $plain = $user->createToken('Lightroom Plugin', [], now()->addDays(365))->plainTextToken;
        $id = explode('|', $plain, 2)[0];

        // The profile revokes through the browser session with CSRF.
        $this->withBrowserSession($this->browserSession($user))
            ->deleteJson('/api/auth/tokens/'.$id)
            ->assertOk()
            ->assertJson(['success' => true]);

        $this->assertDatabaseMissing('personal_access_tokens', ['id' => (int) $id]);

        Auth::forgetGuards();
        $this->withHeaders($this->headers($plain))
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }

    public function test_revocation_is_audited_without_the_token_value(): void
    {
        Log::spy();
        $user = User::factory()->create();
        $plain = $user->createToken('Lightroom Plugin', [], now()->addDays(365))->plainTextToken;
        $id = (string) explode('|', $plain, 2)[0];

        $this->withBrowserSession($this->browserSession($user))
            ->deleteJson('/api/auth/tokens/'.$id)
            ->assertOk();

        Log::shouldHaveReceived('info')->withArgs(
            static function (string $message, array $context) use ($id, $user): bool {
                return $message === 'api_token.revoked'
                    && $context['token_id'] === $id
                    && $context['token_name'] === 'Lightroom Plugin'
                    && $context['user_id'] === (string) $user->getKey()
                    && ! array_key_exists('token', $context);
            },
        )->once();
    }

    public function test_sanctum_expiration_does_not_cap_tokens_with_an_explicit_expiry(): void
    {
        config()->set('sanctum.expiration', 60);
        $user = User::factory()->create();

        // The token was created before the global window but carries its own
        // 365-day expiry: only that explicit bound may decide.
        $this->travelTo(now()->subDays(2));
        $plain = $user->createToken('Lightroom Plugin', [], now()->addDays(365))->plainTextToken;
        $this->travelBack();

        Auth::forgetGuards();
        $this->withHeaders($this->headers($plain))
            ->getJson('/api/auth/me')
            ->assertOk()
            ->assertJsonPath('id', $user->id);
    }

    public function test_sanctum_expiration_still_caps_tokens_without_their_own_expiry(): void
    {
        config()->set('sanctum.expiration', 60);
        $user = User::factory()->create();

        $this->travelTo(now()->subDays(2));
        $plain = $user->createToken('api', [])->plainTextToken;
        $this->travelBack();

        Auth::forgetGuards();
        $this->withHeaders($this->headers($plain))
            ->getJson('/api/auth/me')
            ->assertStatus(401);
    }

    public function test_legacy_refresh_tokens_are_never_listed_but_are_revocable(): void
    {
        $user = User::factory()->create();
        $bearer = $this->bearerFor($user);
        $refresh = $user->createToken('refresh', ['*'], now()->addDay());
        $refreshId = $refresh->accessToken->getKey();

        $listed = $this->withHeaders($this->headers($bearer))->getJson('/api/auth/tokens');
        $listed->assertOk();
        $this->assertNotContains('refresh', array_column($listed->json('tokens'), 'name'));

        // Revoking an old credential is desirable even though it is not offered.
        $this->withHeaders($this->headers($bearer))
            ->deleteJson('/api/auth/tokens/'.$refreshId)
            ->assertOk()
            ->assertJson(['success' => true]);

        $this->assertDatabaseMissing('personal_access_tokens', ['id' => $refreshId]);
    }

    public function test_destroy_answers_404_for_foreign_unknown_and_non_numeric_ids(): void
    {
        $user = User::factory()->create();
        $other = User::factory()->create();
        $bearer = $this->bearerFor($user);
        $foreign = $other->createToken('Fremder Token', ['*'], now()->addDay());

        $this->withHeaders($this->headers($bearer))
            ->deleteJson('/api/auth/tokens/'.$foreign->accessToken->getKey())
            ->assertNotFound();
        $this->assertDatabaseHas('personal_access_tokens', ['id' => $foreign->accessToken->getKey()]);

        $this->withHeaders($this->headers($bearer))
            ->deleteJson('/api/auth/tokens/999999999')
            ->assertNotFound();

        // A non-numeric segment must be a 404, never a PostgreSQL 22P02 error.
        $this->withHeaders($this->headers($bearer))
            ->deleteJson('/api/auth/tokens/not-a-number')
            ->assertNotFound();
    }

    public function test_db_less_guests_cannot_manage_tokens(): void
    {
        $gallery = Gallery::factory()->create(['type' => 'selection', 'is_public' => false]);
        $invite = GalleryInvite::create([
            'gallery_id' => $gallery->id,
            'token' => 'api-token-guest-'.Str::uuid(),
            'name' => 'API Guest',
        ]);
        $guest = AuthTokenFactory::forGuest([
            'guest_id' => (string) Str::uuid(),
            'guest_name' => 'Gast',
            'guest_invite_id' => (string) $invite->getKey(),
        ]);

        $this->withHeaders($this->headers($guest))
            ->postJson('/api/auth/tokens')
            ->assertForbidden();
        $this->withHeaders($this->headers($guest))
            ->getJson('/api/auth/tokens')
            ->assertForbidden();

        $this->assertSame(0, PersonalAccessToken::query()->where('name', 'Lightroom Plugin')->count());
    }
}
