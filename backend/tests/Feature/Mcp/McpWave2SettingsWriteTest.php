<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\LicenseModifier;
use App\Models\LicenseUseCase;
use App\Models\McpToolCall;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Models\VolumePreset;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * Wave 2b: settings writes and bank data. Every tool goes through the real
 * JSON-RPC surface with the token owner pinned on `auth:api`; `status: ok`
 * proves the dispatcher reached the portal's own route with its role gates,
 * FormRequests and brand scoping still in force. All eleven tools are
 * super-admin-only at the MCP layer, no tool sends mail, and bank values are
 * never persisted in `mcp_tool_calls` or written to the log.
 */
final class McpWave2SettingsWriteTest extends TestCase
{
    use RefreshDatabase;

    /** Clearly fake sentinels — never real bank data. */
    private const BANK_VALUES = [
        'bank_holder' => 'MCP-W2B-FAKE-HALTER',
        'bank_iban' => 'MCP-W2B-FAKE-IBAN',
        'bank_bic' => 'MCP-W2B-FAKE-BIC',
        'company_street' => 'MCP-W2B-FAKE-STRASSE',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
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

    /** @return array<string, array{0: string}> */
    public static function writeTools(): array
    {
        $tools = [
            'settings.billing_details_get', 'settings.billing_details_update',
            'settings.license_terms_update', 'settings.brand_settings_update',
            'settings.license_use_case_create', 'settings.license_use_case_update',
            'settings.license_modifier_create', 'settings.license_modifier_update',
            'settings.volume_preset_create', 'settings.volume_preset_update',
            'settings.volume_preset_set_default',
        ];

        return array_combine($tools, array_map(static fn (string $tool): array => [$tool], $tools));
    }

    /** @param array<string, string> $values */
    private function assertNoLeak(array $values, TestResponse ...$responses): void
    {
        $needles = [...array_keys($values), ...array_values($values)];
        foreach ($responses as $response) {
            foreach ($needles as $needle) {
                $this->assertStringNotContainsString($needle, (string) $response->getContent());
            }
        }
    }

    public function test_billing_details_round_trip_keeps_values_out_of_audit_and_log(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['settings.write']);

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

        $write = $this->rpcTool($secret, 'settings.billing_details_update', self::BANK_VALUES);
        $this->assertOkResult($write, 'settings.billing_details_update');
        $write->assertJsonPath('result.structuredContent.result.success', true);

        $read = $this->rpcTool($secret, 'settings.billing_details_get', [], 2);
        $this->assertOkResult($read, 'settings.billing_details_get');
        foreach (self::BANK_VALUES as $key => $value) {
            $read->assertJsonPath('result.structuredContent.result.'.$key, $value);
            $this->assertSame($value, Setting::query()->where('key', $key)->where('brand', 'rp')->value('value'));
        }

        $audit = json_encode(McpToolCall::query()->get()->toArray(), JSON_THROW_ON_ERROR);
        foreach ([...array_keys(self::BANK_VALUES), ...array_values(self::BANK_VALUES)] as $needle) {
            $this->assertStringNotContainsString($needle, $audit);
        }
        foreach ($logLines as $line) {
            foreach ([...array_keys(self::BANK_VALUES), ...array_values(self::BANK_VALUES)] as $needle) {
                $this->assertStringNotContainsString($needle, $line);
            }
        }
        $this->assertNotEmpty($logLines);
        // The read tool deliberately serves the values to the super admin; the
        // write response and every side channel must stay free of them.
        $this->assertNoLeak(self::BANK_VALUES, $write);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_failed_billing_write_does_not_echo_bank_values(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['settings.write']);

        $values = self::BANK_VALUES + ['branchenkennzahl' => 'MCP-W2B-KEINE-ZAHL'];
        $response = $this->rpcTool($secret, 'settings.billing_details_update', $values);

        $response->assertJsonPath('result.isError', true)
            ->assertJsonPath('result.structuredContent.status', 'error');
        $this->assertNoLeak($values, $response);
        $this->assertStringNotContainsString('MCP-W2B-KEINE-ZAHL', (string) $response->getContent());

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_license_terms_write_persists_money_as_whole_cents(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['settings.write']);

        $response = $this->rpcTool($secret, 'settings.license_terms_update', [
            'base_price' => 14900,
            'calc_base_price' => 8888,
            'price_web' => 12345,
            'srp_setup_fee' => 9900,
            'mult_commercial' => '1',
            'mult_unlimited' => '1.5',
            'mult_international' => '2',
        ]);
        $this->assertOkResult($response, 'settings.license_terms_update');
        $response->assertJsonPath('result.structuredContent.result.success', true);

        foreach ([
            'base_price' => 14900, 'calc_base_price' => 8888,
            'price_web' => 12345, 'setup_fee' => 9900,
        ] as $key => $cents) {
            $this->assertSame((string) $cents, Setting::query()->where('key', $key)->where('brand', 'rp')->value('value'));
        }
        $this->assertSame('1.5', Setting::query()->where('key', 'mult_unlimited')->where('brand', 'rp')->value('value'));

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_brand_settings_write_targets_the_named_brand(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['settings.write']);

        Setting::updateOrCreate(['key' => 'brand_config.portal_name', 'brand' => 'fremd'], ['value' => 'Fremd']);

        $response = $this->rpcTool($secret, 'settings.brand_settings_update', [
            'brand' => 'rp',
            'portal_name' => 'MCP W2b Portal',
            'primary_color' => '#ABCDEF',
            'features.orgs' => false,
        ]);
        $this->assertOkResult($response, 'settings.brand_settings_update');
        $response->assertJsonPath('result.structuredContent.result.success', true)
            ->assertJsonPath('result.structuredContent.result.effective.portal_name', 'MCP W2b Portal');

        $this->assertDatabaseHas('settings', [
            'key' => 'brand_config.portal_name', 'brand' => 'rp', 'value' => 'MCP W2b Portal',
        ]);
        $this->assertDatabaseHas('settings', [
            'key' => 'brand_config.primary_color', 'brand' => 'rp', 'value' => '#ABCDEF',
        ]);
        $this->assertDatabaseHas('settings', [
            'key' => 'brand_config.features.orgs', 'brand' => 'rp', 'value' => '0',
        ]);
        $this->assertDatabaseMissing('settings', [
            'key' => 'brand_config.portal_name', 'brand' => 'fremd', 'value' => 'MCP W2b Portal',
        ]);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_catalog_writes_persist_rows_and_cent_amounts(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['settings.write']);

        $created = $this->rpcTool($secret, 'settings.license_use_case_create', [
            'name' => 'MCP W2b Nutzung', 'base_price' => 14900,
            'sort_order' => 1, 'is_commercial' => true,
        ]);
        $this->assertOkResult($created, 'settings.license_use_case_create');
        $useCaseId = (string) $created->json('result.structuredContent.result.id');
        $useCase = LicenseUseCase::findOrFail($useCaseId);
        $this->assertSame('rp', $useCase->brand->value);
        $this->assertSame(14900, $useCase->base_price);

        $updated = $this->rpcTool($secret, 'settings.license_use_case_update', [
            'id' => $useCaseId, 'name' => 'MCP W2b Nutzung neu', 'base_price' => 12345,
        ], 2);
        $this->assertOkResult($updated, 'settings.license_use_case_update');
        $useCase->refresh();
        $this->assertSame('MCP W2b Nutzung neu', $useCase->name);
        $this->assertSame(12345, $useCase->base_price);

        $modifier = $this->rpcTool($secret, 'settings.license_modifier_create', [
            'name' => 'MCP W2b Zuschlag', 'percent_surcharge' => '12.5', 'sort_order' => 2,
        ], 3);
        $this->assertOkResult($modifier, 'settings.license_modifier_create');
        $modifierId = (string) $modifier->json('result.structuredContent.result.id');
        $row = LicenseModifier::findOrFail($modifierId);
        $this->assertSame('rp', $row->brand->value);
        $this->assertSame(12.5, $row->percent_surcharge);

        $modifierUpdate = $this->rpcTool($secret, 'settings.license_modifier_update', [
            'id' => $modifierId, 'name' => 'MCP W2b Zuschlag neu', 'percent_surcharge' => '15',
        ], 4);
        $this->assertOkResult($modifierUpdate, 'settings.license_modifier_update');
        $row->refresh();
        $this->assertSame('MCP W2b Zuschlag neu', $row->name);
        $this->assertSame(15.0, $row->percent_surcharge);

        $tiers = [
            ['min_quantity' => 1, 'price_cents' => 14900],
            ['min_quantity' => 5, 'price_cents' => 12345],
        ];
        $preset = $this->rpcTool($secret, 'settings.volume_preset_create', [
            'name' => 'MCP W2b Vorlage', 'tiers' => $tiers,
        ], 5);
        $this->assertOkResult($preset, 'settings.volume_preset_create');
        $presetId = (int) $preset->json('result.structuredContent.result.id');
        $this->assertSame([14900, 12345], VolumePreset::findOrFail($presetId)->tiers()
            ->orderBy('position')->get()->map(static fn ($tier): int => (int) $tier->price_cents)->all());

        $replacement = [
            ['min_quantity' => 1, 'price_cents' => 9900],
            ['min_quantity' => 10, 'price_cents' => 5000],
        ];
        $presetUpdate = $this->rpcTool($secret, 'settings.volume_preset_update', [
            'id' => (string) $presetId, 'name' => 'MCP W2b Vorlage neu', 'tiers' => $replacement,
        ], 6);
        $this->assertOkResult($presetUpdate, 'settings.volume_preset_update');
        $this->assertSame('MCP W2b Vorlage neu', VolumePreset::findOrFail($presetId)->name);
        $this->assertSame([9900, 5000], VolumePreset::findOrFail($presetId)->tiers()
            ->orderBy('position')->get()->map(static fn ($tier): int => (int) $tier->price_cents)->all());

        // A second preset is not the default; setting it as default must clear
        // the first one's flag without sending anything.
        $other = $this->rpcTool($secret, 'settings.volume_preset_create', [
            'name' => 'MCP W2b Andere Vorlage', 'tiers' => $replacement,
        ], 7);
        $this->assertOkResult($other, 'settings.volume_preset_create');
        $otherId = (int) $other->json('result.structuredContent.result.id');
        $default = $this->rpcTool($secret, 'settings.volume_preset_set_default', ['id' => (string) $otherId], 8);
        $this->assertOkResult($default, 'settings.volume_preset_set_default');
        $default->assertJsonPath('result.structuredContent.result.is_default', true);
        $this->assertFalse((bool) VolumePreset::findOrFail($presetId)->is_default);
        $this->assertTrue((bool) VolumePreset::findOrFail($otherId)->is_default);

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    #[DataProvider('writeTools')]
    public function test_token_without_the_permission_is_denied(string $tool): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->rpcTool($secret, $tool, [])
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    #[DataProvider('writeTools')]
    public function test_user_without_the_live_super_admin_capability_is_denied(string $tool): void
    {
        foreach ([UserRole::ADMIN, UserRole::CLIENT] as $role) {
            $user = $this->userWithRole($role, 'rp');
            [$token, $secret] = $this->issue($user, ['search.read']);
            // Keep the opt-in in place so the denial proves the live role ceiling.
            $token->forceFill(['scopes' => ['settings.write']])->save();

            $this->rpcTool($secret, $tool, [])
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }
    }
}
