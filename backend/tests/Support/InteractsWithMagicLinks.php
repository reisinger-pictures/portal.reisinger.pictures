<?php

namespace Tests\Support;

use App\Models\MagicLink;
use App\Models\User;
use App\Services\ActivationTokenService;
use App\Services\MagicLinkService;
use Illuminate\Testing\TestResponse;

/**
 * Test-only driver for the two-step magic-link exchange (#487).
 *
 * Setup that is not the subject under test ("this user is logged in through
 * an activation link") claims the transaction through the service; tests of
 * the exchange itself call the HTTP endpoints directly.
 */
trait InteractsWithMagicLinks
{
    protected function issueMagicLink(string $email): string
    {
        $token = app(ActivationTokenService::class)->issue($email);
        $this->assertIsString($token, 'A magic link must be issuable for a fresh claim.');

        return $token;
    }

    protected function magicTransaction(string $token): string
    {
        $transaction = app(MagicLinkService::class)->beginTransaction($token);
        $this->assertNotNull($transaction, 'A valid magic link must open a transaction.');

        return $transaction['id'];
    }

    protected function consumeMagicLink(string $token, ?string $transaction = null): TestResponse
    {
        $transaction ??= $this->magicTransaction($token);

        return $this->withUnencryptedCookie(MagicLinkService::TRANSACTION_COOKIE, $transaction)
            ->withCredentials()
            ->postJson('/api/auth/magic/consume', ['token' => $token]);
    }

    protected function activateUser(User $user): TestResponse
    {
        return $this->consumeMagicLink($this->issueMagicLink($user->email))->assertOk();
    }

    protected function magicLinkRow(string $token): MagicLink
    {
        $row = MagicLink::query()->where('token_hash', MagicLinkService::hashToken($token))->first();

        if (! $row instanceof MagicLink) {
            $this->fail('The magic link row must exist.');
        }

        return $row;
    }

    protected function expireMagicLink(string $token): void
    {
        $this->magicLinkRow($token)->forceFill(['expires_at' => now()->subMinute()])->save();
    }
}
