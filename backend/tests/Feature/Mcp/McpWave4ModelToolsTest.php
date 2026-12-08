<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Customer;
use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\ModelAccessToken;
use App\Models\ModelPhoto;
use App\Models\ModelProfile;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionClass;
use Tests\TestCase;

/**
 * Wave 4b: model profiles. All tools go through the real JSON-RPC surface with
 * the token owner pinned on `auth:api`, so the portal's own AdminOnly gate,
 * brand scopes and controllers decide the outcome. Photo and age-proof binary
 * transport, uploads and the DSGVO hard delete stay excluded; no tool mails.
 */
final class McpWave4ModelToolsTest extends TestCase
{
    use RefreshDatabase;

    /** Clearly fake records — no real names, addresses or email addresses. */
    private const MODEL_NAME = 'MCP W4b_test_modell';

    private const MODEL_EMAIL = 'mcp-w4b@example.invalid';

    private const FOREIGN_MODEL_NAME = 'MCP W4b_fremdes_modell';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set([
            'scout.driver' => 'collection',
            'mail.default' => 'array',
            'queue.connections.database.connection' => config('database.default'),
        ]);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        Storage::fake('local');
        Mail::fake();
    }

    private function userWithRole(UserRole $role, string $brand = 'rp'): User
    {
        $user = User::factory()->create(['brand' => $brand]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    private function assertOkResult(TestResponse $response, string $tool): void
    {
        $response->assertJsonMissingPath('error')
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.tool', $tool)
            ->assertJsonPath('result.structuredContent.status', 'ok');
    }

    private function modelProfile(string $brand = 'rp', string $name = self::MODEL_NAME): ModelProfile
    {
        $customer = Customer::factory()->create([
            'brand' => $brand,
            'is_model' => true,
            'name' => $name,
            'email' => self::MODEL_EMAIL,
        ]);

        return ModelProfile::factory()->create([
            'customer_id' => $customer->id,
            'answers' => [],
        ]);
    }

    private function publicPhoto(ModelProfile $profile): ModelPhoto
    {
        $path = 'model-photos/'.$profile->id.'/mcp-w4b.png';
        Storage::disk('local')->put($path, 'encrypted-test-bytes');

        return ModelPhoto::create([
            'customer_id' => $profile->customer_id,
            'model_profile_id' => $profile->id,
            'path' => $path,
            'original_name' => 'mcp-w4b.png',
            'mime_type' => 'image/png',
            'size_bytes' => 21,
            'visibility' => ModelPhoto::VISIBILITY_PUBLIC,
            'is_primary' => false,
            'position' => 1,
        ]);
    }

    public function test_model_tools_reach_their_handlers_and_persist_the_changes(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, [
            'model.read', 'model.primary_photo', 'model.access_link', 'model.contact_sheet_share',
        ]);

        $profile = $this->modelProfile();

        $logLines = [];
        Log::spy();
        Log::shouldReceive('info')->withArgs(
            function (mixed $message, mixed $context = null) use (&$logLines): bool {
                if (is_string($message) && is_array($context)) {
                    $logLines[] = $message.' '.json_encode($context, JSON_THROW_ON_ERROR);
                }

                return true;
            },
        )->andReturnNull();

        $list = $this->rpcTool($secret, 'model.list', ['q' => 'MCP W4b'], 1);
        $this->assertOkResult($list, 'model.list');
        $this->assertContains($profile->id, array_column((array) $list->json('result.structuredContent.result'), 'id'));

        $photo = $this->publicPhoto($profile);
        $primary = $this->rpcTool($secret, 'model.set_primary_photo', [
            'id' => $profile->id,
            'photo_id' => $photo->id,
        ], 2);
        $this->assertOkResult($primary, 'model.set_primary_photo');
        $primary->assertJsonPath('result.structuredContent.result.primary_photo_id', $photo->id);
        $this->assertTrue($photo->fresh()->is_primary);

        $create = $this->rpcTool($secret, 'model.access_link_create', [
            'customer_id' => $profile->customer_id,
        ], 3);
        $this->assertOkResult($create, 'model.access_link_create');
        $create->assertJsonPath('result.structuredContent.result.success', true);
        $linkUrl = (string) $create->json('result.structuredContent.result.link');
        $linkToken = basename((string) parse_url($linkUrl, PHP_URL_PATH));
        $this->assertStringContainsString('/model-profil/', $linkUrl);
        $this->assertNotSame('', $linkToken);
        $this->assertSame(1, ModelAccessToken::query()
            ->where('customer_id', $profile->customer_id)
            ->whereNull('revoked_at')
            ->count());

        // The list response deliberately serves the active link to the admin;
        // the credential must still stay out of the audit row and the log.
        $withLink = $this->rpcTool($secret, 'model.list', ['q' => 'MCP W4b'], 4);
        $this->assertOkResult($withLink, 'model.list');
        $this->assertStringContainsString($linkToken, (string) $withLink->getContent());

        $revoke = $this->rpcTool($secret, 'model.access_link_revoke', [
            'customer_id' => $profile->customer_id,
        ], 5);
        $this->assertOkResult($revoke, 'model.access_link_revoke');
        $this->assertSame(0, ModelAccessToken::query()
            ->where('customer_id', $profile->customer_id)
            ->whereNull('revoked_at')
            ->count());
        // Revoking a link has no file side effect: the public photo survives.
        $this->assertTrue(Storage::disk('local')->exists($photo->path));

        $share = $this->rpcTool($secret, 'model.contact_sheet_share', [
            'ids' => json_encode([$profile->id], JSON_THROW_ON_ERROR),
        ], 6);
        $this->assertOkResult($share, 'model.contact_sheet_share');
        $share->assertJsonPath('result.structuredContent.result.variant', 'external');
        $share->assertJsonPath('result.structuredContent.result.count', 1);
        $shareUrl = (string) $share->json('result.structuredContent.result.url');
        $shareToken = basename((string) parse_url($shareUrl, PHP_URL_PATH));
        $this->assertStringContainsString('/kontaktbogen/', $shareUrl);
        $this->assertNotSame('', $shareToken);

        $credentials = [$linkUrl, $shareUrl, $linkToken, $shareToken];
        $audit = json_encode(McpToolCall::query()->get()->toArray(), JSON_THROW_ON_ERROR);
        foreach ($credentials as $needle) {
            $this->assertStringNotContainsString($needle, $audit);
        }
        foreach ($logLines as $line) {
            foreach ($credentials as $needle) {
                $this->assertStringNotContainsString($needle, $line);
            }
        }
        $this->assertNotEmpty($logLines);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_models_of_a_foreign_brand_are_neither_listable_nor_writable(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, [
            'model.read', 'model.primary_photo', 'model.access_link', 'model.contact_sheet_share',
        ]);

        $own = $this->modelProfile();
        $foreign = $this->modelProfile('fremd', self::FOREIGN_MODEL_NAME);
        $foreignPhoto = $this->publicPhoto($foreign);

        $list = $this->rpcTool($secret, 'model.list', [], 1);
        $this->assertOkResult($list, 'model.list');
        $ids = array_column((array) $list->json('result.structuredContent.result'), 'id');
        $this->assertContains($own->id, $ids);
        $this->assertNotContains($foreign->id, $ids);
        $this->assertStringNotContainsString(self::FOREIGN_MODEL_NAME, (string) $list->getContent());

        $this->rpcTool($secret, 'model.set_primary_photo', [
            'id' => $foreign->id, 'photo_id' => $foreignPhoto->id,
        ], 2)->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'model.access_link_create', [
            'customer_id' => $foreign->customer_id,
        ], 3)->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'model.access_link_revoke', [
            'customer_id' => $foreign->customer_id,
        ], 4)->assertJsonPath('result.isError', true);
        $this->rpcTool($secret, 'model.contact_sheet_share', [
            'ids' => json_encode([$foreign->id], JSON_THROW_ON_ERROR),
        ], 5)->assertJsonPath('result.isError', true);

        $this->assertFalse($foreignPhoto->fresh()->is_primary);
        $this->assertSame(0, ModelAccessToken::query()->where('customer_id', $foreign->customer_id)->count());
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{0: string, 1: array<string, mixed>}> */
    public static function newTools(): array
    {
        return [
            'model.list' => ['model.list', []],
            'model.set_primary_photo' => ['model.set_primary_photo', ['id' => 'test', 'photo_id' => 'test']],
            'model.access_link_create' => ['model.access_link_create', ['customer_id' => 'test']],
            'model.access_link_revoke' => ['model.access_link_revoke', ['customer_id' => 'test']],
            'model.contact_sheet_share' => ['model.contact_sheet_share', ['ids' => '[]']],
        ];
    }

    #[DataProvider('newTools')]
    public function test_token_without_the_permission_is_denied(string $tool, array $arguments): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{0: string, 1: string, 2: UserRole}> */
    public static function capabilityDenials(): array
    {
        $cases = [];
        foreach (['client' => UserRole::CLIENT, 'photographer' => UserRole::PHOTOGRAPHER] as $label => $role) {
            foreach (self::newTools() as $tool => [$name, $arguments]) {
                $cases[$name.' '.$label] = [self::permissionFor($name), $name, $role, $arguments];
            }
        }

        return $cases;
    }

    private static function permissionFor(string $tool): string
    {
        return match ($tool) {
            'model.list' => 'model.read',
            'model.set_primary_photo' => 'model.primary_photo',
            'model.access_link_create', 'model.access_link_revoke' => 'model.access_link',
            'model.contact_sheet_share' => 'model.contact_sheet_share',
            default => throw new \LogicException('Unknown tool '.$tool),
        };
    }

    #[DataProvider('capabilityDenials')]
    public function test_user_without_the_live_capability_is_denied(
        string $permission,
        string $tool,
        UserRole $role,
        array $arguments,
    ): void {
        $user = $this->userWithRole($role);
        [$token, $secret] = $this->issue($user, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_excluded_upload_and_hard_delete_tools_do_not_exist(): void
    {
        $registry = app(McpToolRegistry::class);
        $excluded = [
            'model.photo_upload', 'model.photo_delete',
            'model.delete', 'model.destroy',
        ];

        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['search.read']);
        $token->forceFill(['scopes' => $excluded])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        foreach ($excluded as $tool) {
            $this->assertNotContains($tool, $names);
            $this->assertNull($registry->resolve($tool));
            $this->rpcTool($secret, $tool, [], 2)
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }

        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        $this->assertIsArray($tools);
        foreach ($tools as $definitions) {
            foreach ($definitions as $definition) {
                $uri = (string) $definition['handler']['uri'];
                if (! str_starts_with($uri, '/api/management/models')) {
                    continue;
                }
                $verb = (string) $definition['handler']['verb'];

                $this->assertStringNotContainsString('/identity-document', $uri, $definition['name'].' reaches an identity document');
                // Wave 5: the two downloads are GET-only file transport; an
                // upload or a binary mutation must never appear.
                if (str_contains($uri, '/age-proof')) {
                    $this->assertSame('GET', $verb, $definition['name'].' must read the age proof');
                }
                if (str_contains($uri, '/contact-sheet')) {
                    // Wave 6 adds the two read-only contact-sheet PDFs; the
                    // share link stays a POST and nothing uploads identity data.
                    $this->assertContains($definition['name'], [
                        'model.contact_sheet', 'model.contact_sheet_bulk', 'model.contact_sheet_share',
                    ], $definition['name'].' reaches a binary contact sheet');
                    if ($definition['name'] === 'model.contact_sheet_share') {
                        $this->assertSame('POST', $verb, $definition['name'].' must be a POST');
                        $this->assertStringEndsWith('/contact-sheet/share', $uri, $definition['name'].' reaches a binary contact sheet');
                    }
                }
                if (str_contains($uri, '/photos/')) {
                    if ($verb === 'GET') {
                        $this->assertSame('model.photo_download', $definition['name'], 'only the photo download may read a photo');
                    } else {
                        $this->assertStringEndsWith('/primary', $uri, $definition['name'].' reaches binary photo transport');
                    }
                }
                if (! str_contains($uri, '/access-link')) {
                    $this->assertNotSame('DELETE', $verb, $definition['name'].' reaches a hard delete');
                }
            }
        }

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }
}
