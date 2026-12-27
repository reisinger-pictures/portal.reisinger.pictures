<?php

namespace Tests\Feature\Auth;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\BrowserSession;
use App\Models\Gallery;
use App\Models\GalleryInvite;
use App\Models\Role;
use App\Models\User;
use App\Services\Auth\BrowserSessionService;
use App\Services\Auth\TransientClaims;
use App\Support\BrandRegistry;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * The opaque browser session itself (#486): cookie shape, hash-only storage,
 * rotation, idle/absolute expiry, revocation, host-brand binding and the
 * DB-less guest case.
 */
class BrowserSessionServiceTest extends TestCase
{
    use RefreshDatabase;

    private BrowserSessionService $sessions;

    protected function setUp(): void
    {
        parent::setUp();

        BrandRegistry::set(Brand::B2B);
        $this->sessions = app(BrowserSessionService::class);
    }

    public function test_cookie_is_opaque_http_only_lax_and_host_scoped(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $cookie = $this->sessions->sessionCookie($created['plain']);

        $this->assertSame('rp_session', $cookie->getName());
        $this->assertTrue($cookie->isHttpOnly());
        $this->assertSame('lax', strtolower((string) $cookie->getSameSite()));
        $this->assertSame('/', $cookie->getPath());
        $this->assertNull($cookie->getDomain());
        $this->assertFalse($cookie->isSecure(), 'plain-HTTP testing cannot set a Secure cookie');

        // 32 random bytes, base64url without padding.
        $this->assertMatchesRegularExpression('/\A[A-Za-z0-9_-]{43}\z/', $created['plain']);

        $forget = $this->sessions->forgetSessionCookie();
        $this->assertSame('rp_session', $forget->getName());
        $this->assertLessThan(time(), $forget->getExpiresTime());
    }

    public function test_production_uses_the_host_prefixed_secure_cookie(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $this->app['env'] = 'production';

        try {
            $cookie = $this->sessions->sessionCookie($created['plain']);

            $this->assertSame('__Host-rp_session', $cookie->getName());
            $this->assertTrue($cookie->isSecure());
            $this->assertSame('/', $cookie->getPath());
            $this->assertNull($cookie->getDomain());
        } finally {
            $this->app['env'] = 'testing';
        }
    }

    public function test_only_the_sha256_hash_is_persisted(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $row = BrowserSession::query()->sole();

        $this->assertSame(hash('sha256', $created['plain']), $row->id_hash);
        $this->assertStringNotContainsString(
            $created['plain'],
            json_encode($row->getAttributes(), JSON_THROW_ON_ERROR),
        );
        $this->assertNull(BrowserSession::query()->find($created['plain']));
    }

    public function test_rotation_issues_a_new_secret_and_invalidates_the_old_one(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $first = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $this->travel(60)->minutes();
        $oldAbsolute = $first['session']->absolute_expires_at;

        $rotated = $this->sessions->rotate($first['session']);

        $this->assertNotSame($first['plain'], $rotated['plain']);
        $this->assertNull($this->sessions->resolve($first['plain']), 'the old secret is dead');
        $this->assertNotNull($this->sessions->resolve($rotated['plain']));

        $this->assertSame($user->id, $rotated['session']->user_id);
        $this->assertSame($first['session']->brand, $rotated['session']->brand);
        $this->assertSame(BrowserSessionService::AUTH_LEVEL_SSO, $rotated['session']->auth_level);
        $this->assertSame(
            $oldAbsolute->getTimestamp(),
            $rotated['session']->absolute_expires_at->getTimestamp(),
            'rotation must not restart the absolute window',
        );
        $this->assertTrue($rotated['session']->idle_expires_at->lte($rotated['session']->absolute_expires_at));
    }

    public function test_rotation_of_a_revoked_session_issues_no_successor(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $this->sessions->revoke($created['session']);

        $this->assertNull($this->sessions->rotate($created['session']->fresh()));
        $this->assertSame(1, BrowserSession::query()->count(), 'only the revoked row remains');
        $this->assertNull($this->sessions->resolve($created['plain']));
    }

    public function test_rotation_of_an_expired_session_issues_no_successor(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $created['session']->forceFill(['absolute_expires_at' => now()->subMinute()])->save();

        $this->assertNull($this->sessions->rotate($created['session']->fresh()));
        $this->assertSame(1, BrowserSession::query()->count(), 'no successor row is created');
    }

    public function test_two_rotations_of_the_same_session_issue_exactly_one_successor(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        // Two requests that both resolved the same pre-rotation cookie.
        $first = $created['session'];
        $second = $created['session']->fresh();

        $winner = $this->sessions->rotate($first);
        $loser = $this->sessions->rotate($second);

        $this->assertNotNull($winner);
        $this->assertNull($loser);
        $this->assertSame(1, BrowserSession::query()->count(), 'old row gone, exactly one successor');
        $this->assertNotNull($this->sessions->resolve($winner['plain']));
    }

    public function test_rotation_locks_the_user_before_the_session(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $queries = $this->collectQueries(fn () => $this->sessions->rotate($created['session']));
        $locks = array_values(array_filter(
            $queries,
            static fn (string $sql): bool => str_contains($sql, 'for update'),
        ));

        $this->assertCount(2, $locks);
        $this->assertStringContainsString('from "users"', $locks[0]);
        $this->assertStringContainsString('from "browser_sessions"', $locks[1]);
    }

    public function test_revoke_all_takes_the_user_lock_before_the_session_update(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $queries = $this->collectQueries(fn () => $this->sessions->revokeAll($user));

        $userLock = null;
        $sessionUpdate = null;
        foreach ($queries as $position => $sql) {
            if ($userLock === null && str_contains($sql, 'from "users"') && str_contains($sql, 'for update')) {
                $userLock = $position;
            }
            if ($sessionUpdate === null && str_starts_with(strtolower($sql), 'update "browser_sessions"')) {
                $sessionUpdate = $position;
            }
        }

        $this->assertIsInt($userLock, 'revokeAll must lock the user row');
        $this->assertIsInt($sessionUpdate, 'revokeAll must update the session rows');
        $this->assertLessThan($sessionUpdate, $userLock);
    }

    /**
     * @return list<string>
     */
    private function collectQueries(callable $callback): array
    {
        $collected = [];
        DB::listen(function (QueryExecuted $query) use (&$collected): void {
            $collected[] = $query->sql;
        });

        $callback();

        DB::getEventDispatcher()->forget(QueryExecuted::class);

        return $collected;
    }

    public function test_rotation_carries_the_transient_claims(): void
    {
        $gallery = Gallery::factory()->create(['brand' => Brand::B2B]);
        $guestId = (string) Str::uuid();
        $guest = new User;
        $guest->id = null;
        $guest->guest_id = $guestId;
        $guest->name = 'Rotate Gast';

        $created = $this->sessions->create($guest, BrowserSessionService::AUTH_LEVEL_INVITE, new TransientClaims(
            guestId: $guestId,
            guestName: 'Rotate Gast',
            transientInviteIds: [(string) Str::uuid()],
            transientGalleries: [$gallery->id],
        ));

        $rotated = $this->sessions->rotate($created['session']);
        $claims = $this->sessions->claims($rotated['session']);

        $this->assertSame($guestId, $claims->guestId);
        $this->assertSame('Rotate Gast', $claims->guestName);
        $this->assertContains($gallery->id, $claims->transientGalleries);
    }

    public function test_idle_deadline_expires_the_session(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $this->travel($this->sessions->idleTtlMinutes() + 1)->minutes();

        $this->assertNull($this->sessions->resolve($created['plain']));
    }

    public function test_admin_session_ttl_defaults_are_72_hours_idle_and_30_days_absolute(): void
    {
        $this->assertSame(4320, (int) config('auth.browser.admin_idle_ttl'));
        $this->assertSame(43200, (int) config('auth.browser.admin_absolute_ttl'));
        $this->assertSame(4320, $this->sessions->idleTtlMinutes(true));
        $this->assertSame(43200, $this->sessions->absoluteTtlMinutes(true));
    }

    public function test_absolute_deadline_is_a_hard_cap_even_with_a_fresh_idle_window(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $created['session']->forceFill([
            'idle_expires_at' => now()->addHour(),
            'absolute_expires_at' => now()->addMinute(),
        ])->save();

        $this->travel(2)->minutes();

        $this->assertNull($this->sessions->resolve($created['plain']));
    }

    public function test_active_use_slides_the_idle_window_but_never_past_the_absolute_cap(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $session = $created['session'];

        // Older than the touch interval but still inside the idle window: the
        // next authenticated request slides the deadline.
        $session->forceFill([
            'last_seen_at' => now()->subMinutes(10),
            'idle_expires_at' => now()->addMinute(),
            'absolute_expires_at' => now()->addDays(30),
        ])->save();
        $oldIdle = $session->fresh()->idle_expires_at;

        $this->sessions->user($this->sessions->resolve($created['plain']));

        $slid = $session->fresh();
        $this->assertTrue($slid->idle_expires_at->gt($oldIdle));
        $this->assertTrue($slid->idle_expires_at->lte($slid->absolute_expires_at));

        // Clamp: the slide can never exceed the hard cap.
        $slid->forceFill([
            'last_seen_at' => now()->subMinutes(10),
            'idle_expires_at' => now()->addMinute(),
            'absolute_expires_at' => now()->addMinutes(5),
        ])->save();

        $this->sessions->user($this->sessions->resolve($created['plain']));

        $this->assertSame(
            $slid->fresh()->absolute_expires_at->getTimestamp(),
            $slid->fresh()->idle_expires_at->getTimestamp(),
        );
    }

    public function test_last_seen_is_written_at_most_once_per_touch_interval(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $lastSeen = $created['session']->last_seen_at;

        $this->travel(1)->minutes();
        $this->sessions->user($this->sessions->resolve($created['plain']));

        $this->assertSame(
            $lastSeen->getTimestamp(),
            $created['session']->fresh()->last_seen_at->getTimestamp(),
        );
    }

    public function test_extend_uses_the_configured_idle_ttl_and_clamps_to_the_absolute_cap(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $session = $created['session'];

        // A stale, nearly expired idle window must be renewed from the
        // configured TTL, not from the old (short) window.
        $session->forceFill([
            'last_seen_at' => now()->subMinutes(10),
            'idle_expires_at' => now()->addMinute(),
            'absolute_expires_at' => now()->addDays(30),
        ])->save();

        $this->sessions->extend($session);

        $this->assertEqualsWithDelta(
            now()->addMinutes($this->sessions->idleTtlMinutes())->getTimestamp(),
            $session->fresh()->idle_expires_at->getTimestamp(),
            2,
        );

        // The hard cap still wins when the TTL window would exceed it.
        $session->forceFill(['absolute_expires_at' => now()->addMinutes(5)])->save();
        $this->sessions->extend($session);

        $this->assertSame(
            $session->fresh()->absolute_expires_at->getTimestamp(),
            $session->fresh()->idle_expires_at->getTimestamp(),
        );
    }

    public function test_extend_uses_the_admin_window_for_an_admin_session(): void
    {
        $admin = User::factory()->create(['brand' => null]);
        $admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));

        $created = $this->sessions->create($admin, BrowserSessionService::AUTH_LEVEL_SSO);
        $session = $created['session'];
        $session->forceFill(['last_seen_at' => now()->subMinutes(10)])->save();

        $this->sessions->extend($session);

        $this->assertEqualsWithDelta(
            now()->addMinutes($this->sessions->idleTtlMinutes(true))->getTimestamp(),
            $session->fresh()->idle_expires_at->getTimestamp(),
            2,
        );
    }

    public function test_revocation_is_immediate_and_idempotent(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);

        $this->sessions->revoke($created['session']);
        $this->sessions->revoke($created['session']->fresh());

        $this->assertNull($this->sessions->resolve($created['plain']));
        $this->assertNotNull($created['session']->fresh()->revoked_at);
    }

    public function test_revoke_all_ends_every_session_of_an_account(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $other = User::factory()->create(['brand' => Brand::B2B]);
        $first = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $second = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_ACTIVATION);
        $foreign = $this->sessions->create($other, BrowserSessionService::AUTH_LEVEL_SSO);

        $this->assertSame(2, $this->sessions->revokeAll($user));

        $this->assertNull($this->sessions->resolve($first['plain']));
        $this->assertNull($this->sessions->resolve($second['plain']));
        $this->assertNotNull($this->sessions->resolve($foreign['plain']));
    }

    public function test_a_session_is_not_valid_on_another_brand_host(): void
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $created = $this->sessions->create($user, BrowserSessionService::AUTH_LEVEL_SSO);
        $this->assertNotNull($this->sessions->resolve($created['plain']));

        // Same cookie, foreign host brand.
        $created['session']->forceFill(['brand' => 'srp'])->save();
        $this->assertNull($this->sessions->resolve($created['plain']));

        // And a session without any brand is unusable too.
        $created['session']->forceFill(['brand' => null])->save();
        $this->assertNull($this->sessions->resolve($created['plain']));
    }

    public function test_guest_session_resolves_while_its_invite_is_active_and_is_revoked_after(): void
    {
        $gallery = Gallery::factory()->create(['brand' => Brand::B2B, 'is_public' => false]);
        $invite = GalleryInvite::create(['gallery_id' => $gallery->id, 'token' => 'session-guest-invite']);

        $guestId = (string) Str::uuid();
        $guest = new User;
        $guest->id = null;
        $guest->guest_id = $guestId;
        $guest->name = 'Session Guest';

        $created = $this->sessions->create($guest, BrowserSessionService::AUTH_LEVEL_INVITE, new TransientClaims(
            guestId: $guestId,
            guestName: 'Session Guest',
            transientInviteIds: [(string) $invite->getKey()],
            transientGalleries: [$gallery->id],
        ));

        $actor = $this->sessions->user($this->sessions->resolve($created['plain']));
        $this->assertNotNull($actor);
        $this->assertNull($actor->getKey());
        $this->assertSame($guestId, $actor->guest_id);

        $invite->delete();

        // The row is still live, but its only grant is gone: the actor check
        // fails closed and revokes the session.
        $this->assertNull($this->sessions->user($this->sessions->resolve($created['plain'])));
        $this->assertNotNull($created['session']->fresh()->revoked_at);
    }

    public function test_guest_session_without_an_active_invite_is_not_authenticated(): void
    {
        $guestId = (string) Str::uuid();
        $guest = new User;
        $guest->id = null;
        $guest->guest_id = $guestId;

        $created = $this->sessions->create($guest, BrowserSessionService::AUTH_LEVEL_INVITE, new TransientClaims(
            guestId: $guestId,
            transientGalleries: [(string) Str::uuid()],
        ));

        $this->assertNull($this->sessions->user($this->sessions->resolve($created['plain'])));
    }
}
