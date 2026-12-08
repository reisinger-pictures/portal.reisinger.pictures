<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\DownloadLog;
use App\Models\Gallery;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Models\VolumePreset;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Wave 2a: read-only settings and stats. Every tool goes through the real
 * JSON-RPC surface with the token owner pinned on `auth:api`; `status: ok`
 * proves the dispatcher reached the portal's own route with its role gates,
 * FormRequests and brand scoping still in force. No tool writes or notifies.
 */
final class McpWave2SettingsReadTest extends TestCase
{
    use RefreshDatabase;

    /** Clearly fake sentinels — never real credentials. */
    private const SECRET_VALUES = [
        'MCP-W2A-GEHEIM-IBAN', 'MCP-W2A-GEHEIM-BIC', 'MCP-W2A-GEHEIM-HALTER',
        'MCP-W2A-GEHEIM-STRASSE', 'MCP-W2A-GEHEIM-SMTP', 'MCP-W2A-GEHEIM-ZERTIFIKAT',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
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

    /** Sensitive keys deliberately seeded so a leak would be visible. */
    private function seedSecrets(): void
    {
        foreach ([
            'bank_iban' => self::SECRET_VALUES[0],
            'bank_bic' => self::SECRET_VALUES[1],
            'bank_holder' => self::SECRET_VALUES[2],
            'company_street' => self::SECRET_VALUES[3],
            'company_zip' => 'MCP-W2A-PLZ',
            'company_city' => 'MCP-W2A-ORT',
            'company_email' => 'mcp-w2a-geheim@example.test',
            'steuernummer' => 'MCP-W2A-STEUERNUMMER',
            'finanzamt' => 'MCP-W2A-FINANZAMT',
            'uid' => 'MCP-W2A-UID',
            'smtp_password' => self::SECRET_VALUES[4],
            'ftps_certificate' => self::SECRET_VALUES[5],
        ] as $key => $value) {
            Setting::updateOrCreate(['key' => $key, 'brand' => 'rp'], ['value' => $value]);
        }
    }

    /** @param list<TestResponse> $responses */
    private function assertNoSecrets(array $responses): void
    {
        $values = [
            ...self::SECRET_VALUES,
            'MCP-W2A-PLZ',
            'MCP-W2A-ORT',
            'mcp-w2a-geheim@example.test',
            'MCP-W2A-STEUERNUMMER',
            'MCP-W2A-FINANZAMT',
            'MCP-W2A-UID',
        ];
        $keys = [
            'bank_iban', 'bank_bic', 'bank_holder', 'company_street', 'company_zip',
            'company_city', 'company_email', 'steuernummer', 'finanzamt', 'uid',
            'smtp_password', 'ftps_certificate',
        ];
        foreach ($responses as $response) {
            $content = (string) $response->getContent();
            foreach ($values as $secret) {
                $this->assertStringNotContainsString($secret, $content);
            }
            foreach ($keys as $key) {
                $this->assertStringNotContainsString($key, $content);
            }
        }
    }

    /** @return array<string, array{0: string, 1: string, 2: string}> */
    public static function newPermissions(): array
    {
        return [
            'brand_config' => ['settings.read', 'settings.brand_config', 'all'],
            'license_pricing' => ['settings.read', 'settings.license_pricing', 'all'],
            'calculator_terms' => ['settings.read', 'settings.calculator_terms', 'all'],
            'license_terms' => ['settings.license_terms.read', 'settings.license_terms', 'super_admin'],
            'watermark_get' => ['settings.management.read', 'settings.watermark_get', 'admin'],
            'watermark_svg' => ['settings.management.read', 'settings.watermark_svg', 'admin'],
            'brand_settings' => ['settings.management.read', 'settings.brand_settings', 'admin'],
            'system_info' => ['settings.management.read', 'settings.system_info', 'admin'],
            'volume_presets' => ['settings.volume_presets.read', 'settings.volume_presets', 'photographer'],
            'stats_summary' => ['stats.read', 'stats.summary', 'photographer'],
        ];
    }

    public function test_public_settings_tools_expose_only_public_keys_and_whole_cents(): void
    {
        $this->seedSecrets();
        Setting::updateOrCreate(['key' => 'base_price', 'brand' => 'rp'], ['value' => '14900']);
        Setting::updateOrCreate(['key' => 'calc_base_price', 'brand' => 'rp'], ['value' => '14900']);

        $client = $this->userWithRole(UserRole::CLIENT);
        [, $secret] = $this->issue($client, ['settings.read']);

        $brand = $this->rpcTool($secret, 'settings.brand_config', []);
        $this->assertOkResult($brand, 'settings.brand_config');
        $brand->assertJsonPath('result.structuredContent.result.id', 'rp');
        $brand->assertJsonMissingPath('result.structuredContent.result.bank_iban');
        $brand->assertJsonMissingPath('result.structuredContent.result.company_street');

        $pricing = $this->rpcTool($secret, 'settings.license_pricing', [], 2);
        $this->assertOkResult($pricing, 'settings.license_pricing');
        $public = (array) $pricing->json('result.structuredContent.result');
        $this->assertArrayHasKey('pricing_strategy', $public);
        $this->assertArrayHasKey('volume_pricing', $public);
        foreach (['base_price', 'price_web', 'calc_base_price', 'mult_commercial'] as $internal) {
            $this->assertArrayNotHasKey($internal, $public);
        }

        $calculator = $this->rpcTool($secret, 'settings.calculator_terms', [], 3);
        $this->assertOkResult($calculator, 'settings.calculator_terms');
        $calculator->assertJsonPath('result.structuredContent.result.calc_base_price', 14900)
            ->assertJsonPath('result.structuredContent.result.srp_base_price', 14900);
        $this->assertIsInt($calculator->json('result.structuredContent.result.calc_base_price'));
        $this->assertIsInt($calculator->json('result.structuredContent.result.srp_base_price'));

        $this->assertNoSecrets([$brand, $pricing, $calculator]);
    }

    public function test_license_terms_requires_super_admin_and_serves_integer_cents(): void
    {
        $this->seedSecrets();
        Setting::updateOrCreate(['key' => 'base_price', 'brand' => 'rp'], ['value' => '14900']);
        Setting::updateOrCreate(['key' => 'price_web', 'brand' => 'rp'], ['value' => '12345']);
        // The legacy `srp_*` wire name reads the unprefixed settings row.
        Setting::updateOrCreate(['key' => 'setup_fee', 'brand' => 'rp'], ['value' => '9900']);

        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($admin, ['settings.license_terms.read']);

        $terms = $this->rpcTool($secret, 'settings.license_terms', []);
        $this->assertOkResult($terms, 'settings.license_terms');
        $terms->assertJsonPath('result.structuredContent.result.base_price', 14900)
            ->assertJsonPath('result.structuredContent.result.price_web', 12345)
            ->assertJsonPath('result.structuredContent.result.srp_setup_fee', 9900);
        foreach (['base_price', 'price_web', 'srp_setup_fee'] as $moneyKey) {
            $this->assertIsInt($terms->json('result.structuredContent.result.'.$moneyKey));
        }
        $this->assertNoSecrets([$terms]);

        // The opt-in alone is not enough: the live role ceiling denies the
        // super-admin route to a plain client before any handler runs.
        $client = $this->userWithRole(UserRole::CLIENT);
        [$token, $clientSecret] = $this->issue($client, ['search.read']);
        $token->forceFill(['scopes' => ['settings.license_terms.read']])->save();
        $this->rpcTool($clientSecret, 'settings.license_terms', [], 2)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    public function test_management_settings_tools_reach_their_handlers_without_secrets(): void
    {
        $this->seedSecrets();
        Setting::updateOrCreate(['key' => 'watermark_opacity', 'brand' => 'rp'], ['value' => '0.42']);
        Storage::fake('photos');
        Storage::disk('photos')->put(
            '_watermarks/watermark.svg',
            '<svg xmlns="http://www.w3.org/2000/svg"><title>MCP Wasserzeichen</title></svg>',
        );

        $owner = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($owner, ['settings.management.read']);

        $watermark = $this->rpcTool($secret, 'settings.watermark_get', []);
        $this->assertOkResult($watermark, 'settings.watermark_get');
        $watermark->assertJsonPath('result.structuredContent.result.has_svg', true)
            ->assertJsonPath('result.structuredContent.result.opacity', 0.42);

        // The handler serves a file response; the dispatcher reports its status
        // instead of decoding SVG bytes into the structured result.
        $svg = $this->rpcTool($secret, 'settings.watermark_svg', [], 2);
        $this->assertOkResult($svg, 'settings.watermark_svg');
        $svg->assertJsonPath('result.structuredContent.result.status', 200);

        $brandSettings = $this->rpcTool($secret, 'settings.brand_settings', [], 3);
        $this->assertOkResult($brandSettings, 'settings.brand_settings');
        $brands = array_values(array_filter(
            (array) $brandSettings->json('result.structuredContent.result.brands'),
            static fn (array $brand): bool => ($brand['id'] ?? null) === 'rp',
        ));
        $this->assertCount(1, $brands);
        foreach (['editable_fields', 'defaults', 'overrides', 'effective', 'pricing_strategy_source'] as $key) {
            $this->assertArrayHasKey($key, $brands[0]);
        }

        $system = $this->rpcTool($secret, 'settings.system_info', [], 4);
        $this->assertOkResult($system, 'settings.system_info');
        $systemResult = (array) $system->json('result.structuredContent.result');
        foreach (['laravel_build_time', 'php_version', 'laravel_version', 'db_version'] as $key) {
            $this->assertArrayHasKey($key, $systemResult);
        }

        $this->assertNoSecrets([$watermark, $svg, $brandSettings, $system]);
    }

    public function test_volume_presets_and_stats_stay_in_the_own_brand_scope(): void
    {
        $this->seedSecrets();
        $owner = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $secret] = $this->issue($owner, ['settings.volume_presets.read', 'stats.read']);

        $ownPreset = VolumePreset::create(['brand' => 'rp', 'name' => 'MCP W2a Vorlage', 'is_default' => true]);
        $ownPreset->tiers()->create(['position' => 1, 'min_quantity' => 1, 'price_cents' => 14900]);
        $foreignPreset = VolumePreset::create(['brand' => 'fremd', 'name' => 'MCP W2a Fremdvorlage']);
        $foreignPreset->tiers()->create(['position' => 1, 'min_quantity' => 1, 'price_cents' => 9900]);

        $presets = $this->rpcTool($secret, 'settings.volume_presets', []);
        $this->assertOkResult($presets, 'settings.volume_presets');
        $ids = array_column((array) $presets->json('result.structuredContent.result.presets'), 'id');
        $this->assertContains($ownPreset->id, $ids);
        $this->assertNotContains($foreignPreset->id, $ids);
        $ownRows = array_values(array_filter(
            (array) $presets->json('result.structuredContent.result.presets'),
            static fn (array $preset): bool => $preset['id'] === $ownPreset->id,
        ));
        $this->assertCount(1, $ownRows);
        $this->assertSame(14900, $ownRows[0]['tiers'][0]['price_cents']);
        $this->assertIsInt($ownRows[0]['tiers'][0]['price_cents']);

        $ownGallery = Gallery::factory()->create(['brand' => 'rp', 'name' => 'MCP W2a Galerie']);
        $foreignGallery = Gallery::factory()->create(['brand' => 'fremd', 'name' => 'MCP W2a Fremdgalerie']);
        // Both galleries are assigned to the same user; only the brand scope
        // may decide which one appears in the stats.
        $owner->galleries()->attach([$ownGallery->id, $foreignGallery->id]);
        $client = User::factory()->create(['brand' => 'rp', 'email' => 'mcp-w2a@example.test']);
        DownloadLog::factory()->singleImage()->create([
            'user_id' => $client->id, 'gallery_id' => $ownGallery->id,
            'resolution_tier' => 'web', 'gallery_name_snapshot' => 'MCP W2a Galerie',
        ]);
        $foreignUser = User::factory()->create(['brand' => 'fremd', 'email' => 'mcp-w2a-foreign@outside.test']);
        DownloadLog::factory()->singleImage()->create([
            'user_id' => $foreignUser->id, 'gallery_id' => $foreignGallery->id,
            'resolution_tier' => 'web', 'gallery_name_snapshot' => 'MCP W2a Fremdgalerie',
        ]);

        $stats = $this->rpcTool($secret, 'stats.summary', ['tier' => 'web'], 2);
        $this->assertOkResult($stats, 'stats.summary');
        $stats->assertJsonPath('result.structuredContent.result.galleries_count', 1)
            ->assertJsonPath('result.structuredContent.result.total_downloads', 1);
        $names = array_column((array) $stats->json('result.structuredContent.result.top_galleries'), 'name');
        $this->assertContains('MCP W2a Galerie', $names);
        $this->assertNotContains('MCP W2a Fremdgalerie', $names);
        $this->assertStringNotContainsString('Fremdgalerie', (string) $stats->getContent());
        $this->assertStringNotContainsString('outside.test', (string) $stats->getContent());
        $this->assertNoSecrets([$presets, $stats]);
    }

    #[DataProvider('newPermissions')]
    public function test_token_without_the_permission_is_denied(string $permission, string $tool, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    #[DataProvider('newPermissions')]
    public function test_user_without_the_live_capability_is_denied(string $permission, string $tool, string $capability): void
    {
        if ($capability === 'all') {
            // The three public settings handlers sit outside auth:api; `all`
            // is the registry's lowest capability and every eligible MCP token
            // owner satisfies it. A capability-denial case is not representable
            // without an unauthenticated token, which cannot call MCP at all.
            $this->markTestSkipped('Capability all is granted to every eligible token owner.');
        }

        $client = $this->userWithRole(UserRole::CLIENT);
        [$token, $secret] = $this->issue($client, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->rpcTool($secret, $tool, [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    /** #366: the list must not advertise an admin tool to a photographer. */
    public function test_photographer_does_not_see_the_admin_download_logs(): void
    {
        $photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $secret] = $this->issue($photographer, ['stats.read']);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        $this->assertContains('stats.summary', $names);
        $this->assertNotContains('stats.logs', $names);
        $this->assertNotContains('stats.admin.read', app(McpToolRegistry::class)->permissionsFor($photographer));
        $this->assertArrayNotHasKey('stats.logs', app(McpToolRegistry::class)->catalogFor($photographer));

        $this->rpcTool($secret, 'stats.logs', [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');

        // Default deny also holds for a forced scope: the live role ceiling
        // never includes `stats.admin.read` for a photographer.
        [$forcedToken, $forcedSecret] = $this->issue($photographer, ['stats.read']);
        $forcedToken->forceFill(['scopes' => ['stats.admin.read']])->save();
        $forcedNames = array_column($this->postJson('/api/mcp/'.$forcedSecret, [
            'jsonrpc' => '2.0', 'id' => 5, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        $this->assertNotContains('stats.logs', $forcedNames);
        $this->rpcTool($forcedSecret, 'stats.logs', [], 6)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    /** #366: the admin keeps the tool and the split id; the old scope alone is not enough. */
    public function test_admin_lists_and_calls_the_download_logs_with_the_split_permission(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, ['stats.admin.read']);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        $this->assertContains('stats.logs', $names);

        $this->assertOkResult($this->rpcTool($secret, 'stats.logs', [], 2), 'stats.logs');

        // A token that only opted into `stats.read` loses the admin tool
        // (deliberate narrowing, no escalation).
        $oldToken = $this->issue($admin, ['stats.read'])[1];
        $oldNames = array_column($this->postJson('/api/mcp/'.$oldToken, [
            'jsonrpc' => '2.0', 'id' => 3, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');
        $this->assertNotContains('stats.logs', $oldNames);
        $this->rpcTool($oldToken, 'stats.logs', [], 4)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }
}
