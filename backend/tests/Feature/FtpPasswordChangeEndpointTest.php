<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\FtpPasswordReset;
use App\Services\FtpCredentialService;
use Closure;
use Illuminate\Contracts\Cache\Lock;
use Illuminate\Contracts\Cache\LockTimeoutException;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\RateLimiter;
use Illuminate\Testing\TestResponse;
use Tests\Support\AuthTokenFactory;

/**
 * `POST /api/management/ftp/change-password` (D-51).
 *
 * Die service-level Garantien (Quote, Audit-Zeile, Show-once) deckt
 * `FtpPasswordChangeTest` ab; das gemeinsame HTTP-Gerüst mit
 * `reset-password` liegt in {@see FtpCredentialEndpointTestCase}. Hier bleibt,
 * was nur den Wechsel betrifft: die Bestätigung mit dem aktuellen Passwort, ihr
 * Transport, die Lock-/Validierungs-Antworten und die Konto-Zustände.
 */
class FtpPasswordChangeEndpointTest extends FtpCredentialEndpointTestCase
{
    protected function endpointPath(): string
    {
        return '/api/management/ftp/change-password';
    }

    protected function requestPayload(array $overrides = []): array
    {
        return array_merge(['current_password' => self::CURRENT_PASSWORD], $overrides);
    }

    /**
     * The new password is the one the service received. A photographer has to
     * be able to type it into a camera, so it cannot be a second value.
     */
    public function test_the_returned_password_is_the_one_written_to_the_service(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $response = $this->callAs($user);

        $password = (string) $response->json('password');

        Http::assertSent(function (Request $request) use ($password): bool {
            if ($request->method() !== 'PUT') {
                return true;
            }

            $this->assertSame($password, $request->data()['password']);

            return true;
        });
    }

    /**
     * A wrong current password is the case the whole endpoint exists for: it
     * must be refused with a message the photographer can act on, and it must
     * not touch the credential the camera is holding right now.
     */
    public function test_a_wrong_current_password_is_refused_and_writes_nothing(): void
    {
        Http::fake([
            'sftpgo.test:8080/api/v2/user/token' => Http::response(['error' => 'invalid credentials'], 401),
            'sftpgo.test:8080/api/v2/users/*' => Http::response($this->account(), 200),
        ]);
        $user = $this->photographer();

        $response = $this->callAs($user, ['current_password' => 'falschesPasswort01']);

        $response->assertStatus(422);
        $this->assertNull($response->json('password'));
        $this->assertMatchesRegularExpression(
            '/\p{L}/u',
            (string) $response->json('error'),
            'The message must be human-readable text, not a code.',
        );
        $this->assertStringContainsString(
            'Kamera-Passwort',
            (string) $response->json('error'),
            'The message has to name the camera password, not the portal password.',
        );

        Http::assertNotSent(
            fn (Request $request): bool => $request->method() === 'PUT',
            'A refused confirmation must not rotate the credential.',
        );

        // The refused attempt is still an attempt: it belongs in the trail.
        $this->assertFalse(FtpPasswordReset::query()->sole()->success);
    }

    /**
     * The confirmation is checked *before* the rotation, and the rotation
     * happens exactly once.
     */
    public function test_the_correct_current_password_rotates_the_account_exactly_once(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $this->callAs($user)->assertOk();

        $writes = 0;
        Http::assertSent(function (Request $request) use (&$writes): bool {
            if ($request->method() === 'PUT') {
                $writes++;
            }

            return true;
        });

        $this->assertSame(1, $writes, 'A change replaces one credential, it does not mint a second one.');

        $row = FtpPasswordReset::query()->sole();

        $this->assertTrue($row->success);
        $this->assertSame($user->id, $row->user_id);
    }

    public function test_a_change_lock_timeout_returns_conflict_without_starting_an_attempt(): void
    {
        $user = $this->photographer();
        $lock = \Mockery::mock(Lock::class);
        $lock->shouldReceive('block')
            ->once()
            ->with(10, \Mockery::type(Closure::class))
            ->andThrow(new LockTimeoutException);
        Cache::shouldReceive('lock')
            ->once()
            ->with(FtpCredentialService::rotationLockKey((string) $user->getKey()), 120)
            ->andReturn($lock);

        $response = $this->callAs($user);

        $response->assertStatus(409);
        $this->assertNull($response->json('password'));
        $this->assertSame(0, FtpPasswordReset::query()->count());
        $this->assertSame(
            0,
            RateLimiter::attempts(FtpCredentialService::resetQuotaKey((string) $user->getKey())),
            'A timeout before lock acquisition is not a credential-change attempt.',
        );
        Http::assertNothingSent();
    }

    /**
     * The confirmation has to travel to the service as the account's own
     * credentials — and in the header, not in the URL: SFTPGo's access log
     * contains the full request URL.
     */
    public function test_the_current_password_travels_in_the_header_and_not_in_the_url(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $this->callAs($user)->assertOk();

        $slug = (string) $user->ftp_slug;

        Http::assertSent(function (Request $request) use ($slug): bool {
            if (! str_contains($request->url(), '/api/v2/user/token')) {
                return true;
            }

            $this->assertStringNotContainsString(self::CURRENT_PASSWORD, $request->url());
            $this->assertSame(
                'Basic '.base64_encode($slug.':'.self::CURRENT_PASSWORD),
                $request->header('Authorization')[0],
            );

            return true;
        });
    }

    public function test_a_missing_current_password_is_refused(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $response = $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)])
            ->postJson($this->endpointPath());

        $response->assertStatus(422);
        $this->assertNotEmpty($response->json('error'));
        $this->assertNull($response->json('password'));
        Http::assertNothingSent();
    }

    public function test_a_pending_account_is_refused(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer(status: FtpCredentialService::STATUS_PENDING);

        $response = $this->callAs($user);

        $response->assertStatus(409);
        $response->assertJsonMissingPath('password')->assertJsonMissingPath('password_notice');
        Http::assertNothingSent();
        $this->assertFalse(FtpPasswordReset::query()->sole()->success);
        $this->assertTrue($user->fresh()->roles->contains('name', UserRole::PHOTOGRAPHER->value));
        $this->assertSame(FtpCredentialService::STATUS_PENDING, $user->fresh()->ftp_account_status);
    }

    public function test_a_revoked_account_is_refused(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer(status: FtpCredentialService::STATUS_REVOKED);

        $response = $this->callAs($user);

        $response->assertStatus(409);
        $response->assertJsonMissingPath('password')->assertJsonMissingPath('password_notice');
        Http::assertNothingSent();
        $this->assertFalse(FtpPasswordReset::query()->sole()->success);
        $this->assertTrue($user->fresh()->roles->contains('name', UserRole::PHOTOGRAPHER->value));
        $this->assertSame(FtpCredentialService::STATUS_REVOKED, $user->fresh()->ftp_account_status);
    }

    public static function serviceFailureCases(): array
    {
        return parent::serviceFailureCases() + [
            'unusable service answer' => ['unusable answer', 502],
        ];
    }

    protected function fakeServiceFailure(string $failure): void
    {
        if ($failure === 'unusable answer') {
            Http::fake([
                'sftpgo.test:8080/api/v2/user/token' => Http::response(['error' => 'boom'], 500),
            ]);

            return;
        }

        parent::fakeServiceFailure($failure);
    }

    protected function assertFailingAuditWriteDetails(TestResponse $response): void
    {
        $verification = Http::recorded()->first(
            static fn (array $pair): bool => str_contains($pair[0]->url(), '/api/v2/user/token'),
        );
        $this->assertNotNull($verification, 'The current password must be checked before the write.');
        $this->assertSame(200, $verification[1]->status(), 'The fake accepts the current password.');

        $writes = Http::recorded()->filter(
            static fn (array $pair): bool => $pair[0]->method() === 'PUT',
        );
        $this->assertCount(1, $writes, 'The SFTPGo password write must have happened.');
        $writtenPassword = $writes->sole()[0]->data()['password'];
        $this->assertMatchesRegularExpression(FtpCredentialService::PASSWORD_PATTERN, $writtenPassword);
        $this->assertStringNotContainsString($writtenPassword, $response->getContent());
    }
}
