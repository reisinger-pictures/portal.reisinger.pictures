<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\FtpPasswordReset;
use App\Models\Role;
use App\Models\User;
use App\Services\FtpCredentialService;
use App\Support\FtpSlug;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\ConnectionException;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Das gemeinsame HTTP-Gerüst der beiden Kamera-Passwort-Endpunkte (Test-Audit #500).
 *
 * `reset-password` gibt ein verlorenes Passwort neu aus, `change-password`
 * ersetzt ein bekanntes. Beide tragen dieselbe `management/ftp*`-Berechtigung,
 * dieselbe Stundungsquote, dieselbe Audit-Zeile und denselben Show-once-Vertrag;
 * die Fehlerabbildung von `fromCredentialException()`/`statusForServiceFailure()`
 * ist buchstäblich dieselbe Methode im Controller. Deshalb stehen die
 * identischen Fälle hier einmal, und die konkreten Klassen liefern nur Route und
 * Request-Payload sowie ihre endpunkt-spezifischen Fälle (Validierung,
 * current-password, Lock bzw. Re-Provisionierung).
 */
abstract class FtpCredentialEndpointTestCase extends TestCase
{
    use RefreshDatabase;

    protected const CURRENT_PASSWORD = 'kamerapasswort01';

    /** Der Pfad des Endpunkts, z. B. `/api/management/ftp/reset-password`. */
    abstract protected function endpointPath(): string;

    /**
     * Die Request-Nutzlast; `change-password` ergänzt das aktuelle Passwort.
     *
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    abstract protected function requestPayload(array $overrides = []): array;

    /**
     * Ein reales, beschreibbares Inbox-Root: das Konto eines Fotografen ist ein
     * produktives, die Inbox des Slugs muss auf der Platte existieren.
     */
    private string $inboxRoot;

    protected function setUp(): void
    {
        parent::setUp();

        $this->inboxRoot = $this->useTemporaryFtpInboxRoot();

        config([
            'services.sftpgo' => [
                'base_url' => 'http://sftpgo.test:8080',
                'api_key' => 'test-api-key',
                'admin_username' => null,
                'admin_password' => null,
            ],
            'filesystems.disks.ftp_inbox.root' => $this->inboxRoot,
        ]);
    }

    /** @param array<string, mixed> $overrides */
    protected function callAs(User $user, array $overrides = []): TestResponse
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)])
            ->postJson($this->endpointPath(), $this->requestPayload($overrides));
    }

    /**
     * Der Dienst antwortet wie bei einer korrekten Bestätigung: das Token wird
     * ausgegeben, das Konto ist lesbar und schreibbar. Eine Closure statt einer
     * Sequenz, weil ein Wechsel drei Requests kostet und mehrfach laufen darf.
     */
    protected function fakeSuccessfulService(): void
    {
        Http::fake(function (Request $request) {
            if (str_contains($request->url(), '/api/v2/user/token')) {
                return Http::response([
                    'access_token' => 'user-token',
                    'expires_at' => '2099-01-01T00:00:00Z',
                ], 200);
            }

            if ($request->method() === 'PUT') {
                return Http::response(['message' => 'user updated'], 200);
            }

            return Http::response($this->account(), 200);
        });
    }

    protected function photographer(array $attributes = [], string $status = FtpCredentialService::STATUS_ACTIVE): User
    {
        $user = User::factory()->create($attributes);
        $user->roles()->attach(Role::firstOrCreate(['name' => UserRole::PHOTOGRAPHER->value]));

        // Der Slug ist der SFTPGo-Kontoname und muss FtpSlug::isValid()
        // erfüllen; ein explizit übergebener Slug bleibt erhalten.
        if (! is_string($user->ftp_slug) || ! FtpSlug::isValid($user->ftp_slug)) {
            $user->forceFill(['ftp_slug' => 'florian'])->save();
        }

        // Diese Datei rotiert ein *produktives* Konto, deshalb wird der Zustand
        // benannt statt der Spalten-Default zu übernehmen. Die Spalte ist nicht
        // mass-assignable und wird so geschrieben, wie der Service sie schreibt.
        $user->forceFill(['ftp_account_status' => $status])->save();

        return $user->fresh();
    }

    protected function account(): array
    {
        return [
            'id' => 7,
            'username' => 'florian',
            'status' => 1,
            'home_dir' => $this->inboxRoot.'/florian',
            'permissions' => ['/' => ['*']],
        ];
    }

    public function test_a_photographer_receives_the_new_password(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        $response = $this->callAs($user);

        $response->assertOk();
        $response->assertJsonPath('success', true);
        $this->assertMatchesRegularExpression(
            FtpCredentialService::PASSWORD_PATTERN,
            (string) $response->json('password'),
        );
        // Show-once ist die eigentliche Sicherheits-Eigenschaft des Flows.
        $response->assertJsonStructure(['success', 'password', 'password_notice']);
    }

    public function test_the_call_past_the_hourly_limit_is_answered_with_429(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();
        $token = AuthTokenFactory::forUser($user);

        for ($attempt = 1; $attempt <= FtpCredentialService::RESET_LIMIT_PER_HOUR; $attempt++) {
            $this->withHeaders(['Authorization' => "Bearer $token"])
                ->postJson($this->endpointPath(), $this->requestPayload())
                ->assertOk();
        }

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson($this->endpointPath(), $this->requestPayload());

        $response->assertStatus(429);
        $this->assertNotEmpty($response->headers->get('Retry-After'));
        $this->assertMatchesRegularExpression(
            '/\p{L}/u',
            (string) $response->json('error'),
            'The message must be human-readable text, not a code.',
        );
    }

    public function test_a_throttled_call_does_not_change_anything(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();
        $token = AuthTokenFactory::forUser($user);

        for ($attempt = 0; $attempt < FtpCredentialService::RESET_LIMIT_PER_HOUR; $attempt++) {
            $this->withHeaders(['Authorization' => "Bearer $token"])
                ->postJson($this->endpointPath(), $this->requestPayload())
                ->assertOk();
        }

        $requestsBefore = count(Http::recorded());
        $rowsBefore = FtpPasswordReset::query()->count();

        $response = $this->withHeaders(['Authorization' => "Bearer $token"])
            ->postJson($this->endpointPath(), $this->requestPayload());

        $response->assertStatus(429);
        $this->assertNull($response->json('password'));
        $this->assertCount($requestsBefore, Http::recorded());
        $this->assertSame($rowsBefore, FtpPasswordReset::query()->count());
    }

    public function test_the_endpoint_cannot_be_pointed_at_another_account(): void
    {
        $this->fakeSuccessfulService();
        $caller = $this->photographer(['ftp_slug' => 'florian', 'email' => 'florian@example.com']);
        $victim = $this->photographer(['ftp_slug' => 'sabine', 'email' => 'sabine@example.com']);

        $response = $this->callAs($caller, [
            'user_id' => $victim->id,
            'ftp_slug' => 'sabine',
        ]);

        $response->assertOk();
        $this->assertSame(1, FtpPasswordReset::query()->where('user_id', $caller->id)->count());
        $this->assertSame(0, FtpPasswordReset::query()->where('user_id', $victim->id)->count());

        Http::assertSent(function (Request $request): bool {
            if ($request->method() !== 'PUT') {
                return true;
            }

            $this->assertStringContainsString('/users/florian', $request->url());

            return true;
        });
    }

    public function test_a_client_cannot_use_the_endpoint(): void
    {
        $this->fakeSuccessfulService();
        $client = User::factory()->create();

        $response = $this->callAs($client);

        $response->assertStatus(403);
        $this->assertSame(0, FtpPasswordReset::query()->count());
        Http::assertNothingSent();
    }

    public function test_an_unauthenticated_caller_is_rejected(): void
    {
        $this->fakeSuccessfulService();

        $this->postJson($this->endpointPath(), $this->requestPayload())->assertStatus(401);
    }

    public function test_a_missing_account_name_is_reported_as_an_unprocessable_request(): void
    {
        Http::fake();
        $user = $this->photographer();
        $user->forceFill(['ftp_slug' => null])->saveQuietly();

        $response = $this->callAs($user);

        $response->assertStatus(422);
        $this->assertNull($response->json('password'));
        Http::assertNothingSent();
    }

    public function test_a_failing_audit_write_does_not_hand_out_a_password(): void
    {
        $this->fakeSuccessfulService();
        $user = $this->photographer();

        // Ein vetoierender `creating`-Listener lässt Eloquent ein ungespeichertes
        // Modell zurückgeben, statt zu werfen; der Service muss daraus einen 500
        // machen.
        FtpPasswordReset::creating(static fn (): bool => false);

        $response = $this->callAs($user);

        $response->assertStatus(500);
        $this->assertNull(
            $response->json('password'),
            'A password whose rotation cannot be audited must not leave the system.',
        );
        $this->assertSame(0, FtpPasswordReset::query()->count());

        $this->assertFailingAuditWriteDetails($response);
    }

    /** Endpunkt-spezifische Zusatz-Assertions nach dem fehlgeschlagenen Audit-Write. */
    protected function assertFailingAuditWriteDetails(TestResponse $response): void {}

    /**
     * Das gemeinsame Fehler-Mapping: ein toter Dienst ist 503, ein im Dienst
     * unbekanntes Konto 404 (die gecachte Spalte ist nur ein Cache, P1-M30).
     *
     * @return array<string, array{0: string, 1: int}>
     */
    public static function serviceFailureCases(): array
    {
        return [
            'unreachable service' => ['unreachable', 503],
            'account missing in service' => ['account missing', 404],
        ];
    }

    #[DataProvider('serviceFailureCases')]
    public function test_a_service_failure_is_reported_with_the_matching_status(string $failure, int $expectedStatus): void
    {
        $this->fakeServiceFailure($failure);

        $response = $this->callAs($this->photographer());

        $response->assertStatus($expectedStatus);
        $this->assertNull($response->json('password'));
        $this->assertFalse(FtpPasswordReset::query()->sole()->success);
    }

    protected function fakeServiceFailure(string $failure): void
    {
        match ($failure) {
            'unreachable' => Http::fake([
                'sftpgo.test:8080/*' => fn () => throw new ConnectionException('connection refused'),
            ]),
            'account missing' => Http::fake([
                'sftpgo.test:8080/api/v2/user/token' => Http::response([
                    'access_token' => 'user-token',
                    'expires_at' => '2099-01-01T00:00:00Z',
                ], 200),
                'sftpgo.test:8080/api/v2/users/*' => Http::response(['message' => 'not found'], 404),
            ]),
        };
    }
}
