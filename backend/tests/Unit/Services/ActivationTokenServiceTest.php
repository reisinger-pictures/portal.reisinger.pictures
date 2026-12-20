<?php

namespace Tests\Unit\Services;

use App\Models\MagicLink;
use App\Services\ActivationTokenService;
use App\Services\MagicLinkService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Carbon;
use Tests\TestCase;

/**
 * The token claim of `magic_links` (V111, D-17 in
 * features/infrastructure/02-email-system.md): a still valid token is never
 * replaced, so a second issuance cannot invalidate the link an earlier one
 * already handed out.
 *
 * Scope: the service contract only — the returned plaintext is the signal the
 * callers gate their mail on (`null` → do not mail). No mail fake here on
 * purpose; the call sites are covered by their own flow tests.
 */
class ActivationTokenServiceTest extends TestCase
{
    use RefreshDatabase;

    private const EMAIL = 'model@example.com';

    private ActivationTokenService $service;

    protected function setUp(): void
    {
        parent::setUp();

        // Frozen clock: the claim compares `expires_at` against `now`, so the
        // boundary cases are only reproducible with a fixed "now".
        $this->travelTo('2026-01-01 12:00:00');

        $this->service = app(ActivationTokenService::class);
    }

    private function claimKey(string $email = self::EMAIL, string $purpose = 'activation'): string
    {
        return hash('sha256', $email.'|'.$purpose);
    }

    private function insertLink(Carbon $expiresAt, string $plaintext = 'foreign-token'): MagicLink
    {
        return MagicLink::create([
            'token_hash' => hash('sha256', $plaintext),
            'claim_key' => $this->claimKey(),
            'purpose' => 'activation',
            'email' => self::EMAIL,
            'brand' => 'rp',
            'expires_at' => $expiresAt,
        ]);
    }

    private function rowForToken(string $token): ?MagicLink
    {
        return MagicLink::query()->where('token_hash', hash('sha256', $token))->first();
    }

    public function test_first_issuance_claims_the_slot_and_stores_only_the_hash(): void
    {
        $token = $this->service->issue(self::EMAIL);

        $this->assertNotNull($token);
        $row = $this->rowForToken($token);
        $this->assertNotNull($row);
        $this->assertSame($this->claimKey(), $row->claim_key);
        $this->assertSame('activation', $row->purpose);
        $this->assertSame(self::EMAIL, $row->email);
        $this->assertSame('rp', $row->brand);
        $this->assertSame(60, $this->service->lifetimeMinutes());
        $this->assertTrue($row->expires_at->equalTo(Carbon::now()->addMinutes(60)));

        // Hash-only at rest: the plaintext never appears in any column.
        $this->assertNotSame($token, $row->token_hash);
        foreach ($row->getAttributes() as $value) {
            $this->assertNotSame($token, $value);
        }
    }

    public function test_second_issuance_preserves_the_live_token_and_signals_no_second_mail(): void
    {
        $first = $this->service->issue(self::EMAIL);
        $rowAfterFirst = $this->rowForToken((string) $first);

        $second = $this->service->issue(self::EMAIL);

        // `null` is the documented signal for "a still valid token already
        // exists" — the caller must not overwrite it and must not send a
        // second mail.
        $this->assertNull($second);

        $rowAfterSecond = $this->rowForToken((string) $first);
        $this->assertNotNull($rowAfterFirst);
        $this->assertNotNull($rowAfterSecond);
        $this->assertSame($rowAfterFirst->token_hash, $rowAfterSecond->token_hash, 'The live token hash must survive a second issuance.');
        $this->assertSame($rowAfterFirst->expires_at->toDateTimeString(), $rowAfterSecond->expires_at->toDateTimeString());
    }

    public function test_token_is_untouched_one_second_before_the_expiry_boundary(): void
    {
        $this->insertLink(Carbon::now()->addSecond());

        $this->assertNull($this->service->issue(self::EMAIL));
        $this->assertNotNull($this->rowForToken('foreign-token'));
    }

    public function test_takeover_happens_exactly_at_the_expiry_boundary(): void
    {
        $existing = $this->insertLink(Carbon::now());

        $token = $this->service->issue(self::EMAIL);

        $this->assertNotNull($token);
        $row = $this->rowForToken($token);
        $this->assertNotNull($row);
        // Taken over in place: same row, new token.
        $this->assertSame($existing->id, $row->id);
    }

    public function test_expired_token_is_taken_over(): void
    {
        $this->insertLink(Carbon::now()->subMinutes(61));

        $token = $this->service->issue(self::EMAIL);

        $this->assertNotNull($token);
        $row = $this->rowForToken($token);
        $this->assertNotNull($row);
        $this->assertNull($this->rowForToken('foreign-token'));
        $this->assertTrue($row->expires_at->equalTo(Carbon::now()->addMinutes(60)));
    }

    public function test_consumed_row_releases_the_claim_for_the_next_issuance(): void
    {
        $first = $this->service->issue(self::EMAIL);
        $row = $this->rowForToken((string) $first);
        $this->assertNotNull($row);
        $row->forceFill(['consumed_at' => Carbon::now(), 'claim_key' => null])->save();

        $second = $this->service->issue(self::EMAIL);

        $this->assertNotNull($second);
        $this->assertNotSame($first, $second);
        $this->assertSame(2, MagicLink::query()->count());
    }

    public function test_purpose_is_part_of_the_claim(): void
    {
        $activation = $this->service->issue(self::EMAIL);
        $login = app(MagicLinkService::class)->issue(self::EMAIL, 'login');

        $this->assertNotNull($activation);
        $this->assertNotNull($login, 'A different purpose is a different claim, not a duplicate.');
        $this->assertSame(2, MagicLink::query()->count());
    }

    public function test_losing_takeover_returns_null_and_keeps_the_winning_token(): void
    {
        // Post-race state: a concurrent caller inserted a fresh row after this
        // call's `insertOrIgnore` and before its conditional `UPDATE`, so the
        // takeover matches 0 rows. The winner's token is what survives.
        $this->insertLink(Carbon::now()->addHour(), 'winner-token');

        $this->assertNull($this->service->issue(self::EMAIL));
        $this->assertNotNull($this->rowForToken('winner-token'));
    }
}
