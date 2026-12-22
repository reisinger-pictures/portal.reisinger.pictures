<?php

namespace Tests\Feature\Security;

use App\Enums\UserRole;
use App\Models\Role;
use App\Models\User;
use App\Services\FtpCredentialService;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\Client\Request;
use Illuminate\Support\Facades\Http;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * SEC-20261018-04: only a photographer may change the SFTP account name.
 *
 * `PUT /api/auth/profile` used to accept `ftp_slug` from any authenticated
 * account and called `FtpCredentialService::provisionAndShow()` for it. That
 * handed an ordinary client — or an admin who is not a photographer — a camera
 * account, contradicting §7.16, where the account exists exactly as long as the
 * photographer role does.
 *
 * Two halves matter and both are pinned here:
 *
 * - a rejected change runs *nothing*: no directory, no SFTPGo call, and the
 *   rest of the same request (the name) is not persisted either,
 * - an unchanged, already-assigned slug is not a change. That path provisions
 *   nothing, so it must keep working for every account instead of making the
 *   profile form unsavable for clients.
 *
 * Die Rollen-/Datenvarianten derselben Slug-Regel laufen als Provider
 * (Test-Audit #500); der volle Provisionierungs-Erfolg bleibt ein eigener Test.
 */
class ProfileFtpProvisioningTest extends TestCase
{
    use RefreshDatabase;

    private const SFTPGO_BASE_URL = 'http://sftpgo.test:8080';

    private string $inboxRoot;

    protected function setUp(): void
    {
        parent::setUp();

        $this->inboxRoot = $this->useTemporaryFtpInboxRoot();

        config([
            'services.sftpgo' => [
                'base_url' => self::SFTPGO_BASE_URL,
                'api_key' => 'test-api-key',
                'admin_username' => null,
                'admin_password' => null,
            ],
        ]);

        Http::fake([
            'sftpgo.test:8080/api/v2/users*' => function (Request $request) {
                $account = $request->method() === 'POST'
                    ? (string) ($request->data()['username'] ?? 'unknown')
                    : rawurldecode(basename((string) parse_url($request->url(), PHP_URL_PATH)));

                return $request->method() === 'POST'
                    ? Http::response([
                        'id' => 7,
                        'username' => $account,
                        'status' => 1,
                        'home_dir' => $this->inboxRoot.'/'.$account,
                        'permissions' => ['/' => ['*']],
                    ], 201)
                    : Http::response(['message' => 'user deleted'], 200);
            },
        ]);
    }

    /**
     * @param  array<int, UserRole>  $roles
     */
    private function account(string $slug, array $roles): User
    {
        $user = User::factory()->create(['name' => 'Max Mustermann']);

        foreach ($roles as $role) {
            $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));
        }

        $user->forceFill([
            'ftp_slug' => $slug,
            'ftp_account_status' => FtpCredentialService::STATUS_PENDING,
        ])->save();

        return $user->fresh();
    }

    private function as(User $user)
    {
        return $this->withHeaders(['Authorization' => 'Bearer '.AuthTokenFactory::forUser($user)]);
    }

    /**
     * Wer darf den Slug ändern? Nur ein Fotograf; jede andere Rolle wird vom
     * Rollen-Gate abgewiesen, ein ungültiger Slug eingeschlossen (die
     * Autorisierung läuft vor der Validierung).
     *
     * @return array<string, array{0: array<int, UserRole>, 1: string, 2: bool}>
     */
    public static function slugChangeAuthorizationCases(): array
    {
        return [
            'client' => [[UserRole::CLIENT], 'j-doe', false],
            'power user' => [[UserRole::POWER_USER], 'j-doe', false],
            'org admin' => [[UserRole::ORG_ADMIN], 'j-doe', false],
            'admin without photographer' => [[UserRole::ADMIN], 'j-doe', false],
            'client with an invalid slug' => [[UserRole::CLIENT], 'a/b', false],
            'photographer' => [[UserRole::PHOTOGRAPHER], 'j-doe', true],
            'admin with photographer' => [[UserRole::ADMIN, UserRole::PHOTOGRAPHER], 'j-doe', true],
        ];
    }

    /**
     * @param  array<int, UserRole>  $roles
     */
    #[DataProvider('slugChangeAuthorizationCases')]
    public function test_the_ftp_slug_change_is_gated_by_the_photographer_role(array $roles, string $slug, bool $allowed): void
    {
        $user = $this->account('max', $roles);

        $response = $this->as($user)->putJson('/api/auth/profile', [
            'name' => 'Neuer Name',
            'ftp_slug' => $slug,
        ]);

        if (! $allowed) {
            $response->assertForbidden()
                ->assertJsonPath('error', 'Der FTP-Login kann nur von Fotografen geändert werden.');

            $fresh = $user->fresh();
            $this->assertSame('max', $fresh->ftp_slug);
            $this->assertSame('Max Mustermann', $fresh->name, 'The same request must not persist the name change either.');
            $this->assertSame(FtpCredentialService::STATUS_PENDING, $fresh->ftp_account_status);
            $this->assertNull($fresh->ftp_provisioned_at);

            Http::assertNothingSent();
            $this->assertDirectoryDoesNotExist($this->inboxRoot.'/j-doe');

            return;
        }

        $response->assertOk();
        $this->assertSame($slug, $user->fresh()->ftp_slug);
    }

    public function test_a_photographer_slug_change_provisions_the_account(): void
    {
        $photographer = $this->account('max', [UserRole::PHOTOGRAPHER]);

        $response = $this->as($photographer)
            ->putJson('/api/auth/profile', [
                'name' => 'Max Mustermann',
                'ftp_slug' => 'j-doe',
            ]);

        $response->assertOk();
        $this->assertIsString($response->json('ftp_password'));
        $this->assertMatchesRegularExpression(
            FtpCredentialService::PASSWORD_PATTERN,
            (string) $response->json('ftp_password'),
        );

        $fresh = $photographer->fresh();
        $this->assertSame('j-doe', $fresh->ftp_slug);
        $this->assertSame(FtpCredentialService::STATUS_ACTIVE, $fresh->ftp_account_status);
        $this->assertDirectoryExists($this->inboxRoot.'/j-doe');

        Http::assertSent(fn (Request $request): bool => $request->method() === 'POST'
            && (string) ($request->data()['username'] ?? '') === 'j-doe');
    }

    /**
     * Ein nicht geänderter Slug ist keine Änderung: dieser Pfad provisioniert
     * nichts und muss für jedes Konto offen bleiben, damit das Profilformular
     * für Clients nicht zur Sackgasse wird.
     *
     * @return array<string, array{0: array<string, string>}>
     */
    public static function nonChangeProfileCases(): array
    {
        return [
            'already assigned slug' => [['name' => 'Maximilian Mustermann', 'ftp_slug' => 'max']],
            'no slug in the payload' => [['name' => 'Maximilian Mustermann', 'metadata_copyright' => 'Max Mustermann']],
        ];
    }

    /**
     * @param  array<string, string>  $payload
     */
    #[DataProvider('nonChangeProfileCases')]
    public function test_a_profile_update_without_a_slug_change_is_allowed(array $payload): void
    {
        $client = $this->account('max', [UserRole::CLIENT]);

        $this->as($client)
            ->putJson('/api/auth/profile', $payload)
            ->assertOk()
            ->assertJsonPath('success', true);

        $fresh = $client->fresh();
        $this->assertSame('max', $fresh->ftp_slug);
        $this->assertSame('Maximilian Mustermann', $fresh->name);
        Http::assertNothingSent();
    }
}
