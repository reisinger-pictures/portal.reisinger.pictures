<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\McpAccessToken;
use App\Models\Photo;
use App\Models\PhotoMetadataVersion;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionClass;
use RuntimeException;
use Tests\TestCase;

/**
 * Every tool in the registry is exercised through the JSON-RPC surface: an
 * entitled owner sees it in `tools/list`, a direct call reaches the handler,
 * a user without the capability is denied at `tools/call`, and a missing
 * required argument is rejected as invalid params.
 *
 * The data provider reads the registry's own TOOLS constant, so a newly added
 * tool automatically gets all four checks. Only the *fixture arguments* are
 * special-cased below; unknown tools fall back to schema-derived values.
 */
final class McpEveryToolCoverageTest extends TestCase
{
    use RefreshDatabase;

    /** @var array<string, mixed> */
    private array $fixtures = [];

    protected function setUp(): void
    {
        parent::setUp();
        // Focused MCP tests must not need Meilisearch or Mailpit.
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');

        foreach (['bank_holder' => 'Test Holder', 'bank_iban' => 'AT123456789', 'bank_bic' => 'TESTAT11'] as $key => $value) {
            Setting::updateOrCreate(['key' => $key, 'brand' => 'rp'], ['value' => $value]);
        }
    }

    /** @return array<string, array{0: string, 1: string, 2: string}> */
    public static function toolCases(): array
    {
        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        if (! is_array($tools)) {
            throw new RuntimeException('McpToolRegistry::TOOLS is not an array.');
        }

        $cases = [];
        foreach ($tools as $permission => $definitions) {
            foreach ($definitions as $definition) {
                $cases[$definition['name']] = [
                    (string) $definition['name'], (string) $permission, (string) $definition['capability'],
                ];
            }
        }

        return $cases;
    }

    private function userWithRole(UserRole $role): User
    {
        $user = User::factory()->create(['brand' => 'rp']);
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

    private function fixture(string $key, callable $factory): mixed
    {
        return $this->fixtures[$key] ??= $factory();
    }

    /** @return array<string, mixed> */
    private function arguments(string $tool, User $owner): array
    {
        $definition = app(McpToolRegistry::class)->resolve($tool);
        if ($definition === null) {
            throw new RuntimeException('Unknown MCP tool: '.$tool);
        }

        // Schema-derived defaults: a future tool is covered without editing this file.
        $arguments = [];
        foreach ($definition['required'] as $key) {
            $arguments[$key] = match ($definition['schema'][$key]) {
                'int' => 1,
                'bool' => true,
                'json' => '[]',
                default => 'test',
            };
        }

        $gallery = fn (): Gallery => $this->fixture(
            'gallery',
            fn (): Gallery => Gallery::factory()->create(['brand' => 'rp']),
        );
        $item = fn (string $track): WorkflowItem => $this->fixture(
            $track,
            fn (): WorkflowItem => WorkflowItem::factory()->create([
                'brand' => 'rp',
                'owner_id' => $owner->id,
                'project_status' => $track === 'project' ? ProjectStatus::ANFRAGE->value : null,
                'photo_status' => $track === 'photo' ? PhotoJobStatus::IMPORTIERT->value : null,
            ]),
        );

        switch ($tool) {
            case 'search.query':
                return ['q' => 'MCP'];
            case 'gallery.get':
                return ['slug' => $gallery()->slug];
            case 'gallery.rating_status':
            case 'gallery.export_ratings':
            case 'gallery.update':
                return ['id' => $gallery()->id];
            case 'notification.opt_in_set':
                return ['id' => $gallery()->id, 'wants_notifications' => true];
            case 'gallery.sync_access':
                return ['id' => $gallery()->id, 'user_id' => (string) $owner->id, 'action' => 'attach'];
            case 'gallery.create':
                return ['name' => 'MCP Galerie', 'type' => 'delivery'];
            case 'gallery_group.create':
                return ['name' => 'MCP Gruppe'];
            case 'gallery_group.update':
                return [
                    'id' => $this->fixture('group', fn (): GalleryGroup => GalleryGroup::factory()->create(['brand' => 'rp']))->id,
                    'name' => 'MCP Gruppe',
                ];
            case 'photo.metadata_get':
            case 'photo.metadata_update':
                $photo = $this->fixture('photo', fn (): Photo => Photo::factory()->create([
                    'gallery_id' => $gallery()->id, 'user_id' => $owner->id,
                ]));

                return ['id' => $photo->id];
            case 'photo.metadata_revert':
                $photo = $this->fixture('photo', fn (): Photo => Photo::factory()->create([
                    'gallery_id' => $gallery()->id, 'user_id' => $owner->id,
                ]));
                $version = $this->fixture('version', fn (): PhotoMetadataVersion => PhotoMetadataVersion::create([
                    'photo_id' => $photo->id, 'user_id' => $owner->id, 'title' => 'Alte Version',
                ]));

                return ['id' => $photo->id, 'version_id' => $version->id];
            case 'photo.rate':
                $selection = $this->fixture('selection', fn (): Gallery => Gallery::factory()->create([
                    'brand' => 'rp', 'type' => 'selection', 'is_public' => false,
                ]));
                $owner->galleries()->attach($selection);
                $photo = $this->fixture('rate_photo', fn (): Photo => Photo::factory()->create(['gallery_id' => $selection->id]));

                return ['photoId' => $photo->id, 'rating' => 5];
            case 'contract.get':
            case 'contract.update_draft':
                return ['id' => $this->fixture(
                    'contract',
                    fn (): Contract => Contract::factory()->draft()->create(['brand' => 'rp']),
                )->id];
            case 'contract.create_draft':
                return ['available_roles' => ['Kunde']];
            case 'ea.invoice_preparation.next_number':
                return ['year' => 2026];
            case 'ea.invoice_preparation.create':
                return ['year' => 2026, 'month' => 5, 'day' => 5, 'amount_cents' => 1000];
            case 'ea.month.get':
                return ['year' => 2026, 'month' => 5];
            case 'ea.export.month':
                return ['year' => 2026, 'month' => 5, 'scope' => 'all'];
            case 'workflow.project.update':
            case 'workflow.project.move':
            case 'workflow.project.handoff':
                return $arguments + ['id' => $item('project')->id];
            case 'workflow.project.create':
                return ['client_name' => 'MCP Projekt'];
            case 'workflow.photo_job.update':
            case 'workflow.photo_job.move':
            case 'workflow.photo_job.handoff':
                return $arguments + ['id' => $item('photo')->id];
            case 'workflow.photo_job.create':
                return ['title' => 'MCP Auftrag'];
            case 'manual_invoice_create':
            case 'manual_offer_create':
                return [
                    'invoice_number' => 'R-MCP-EVERY-2026', 'date' => '2026-04-14', 'due_date' => 'Zahlbar sofort.',
                    'customer_name' => 'MCP Kunde', 'customer_email' => 'mcp@example.test',
                    'items' => [['type' => 'item', 'description' => 'Beratung', 'price' => 5000, 'qty' => 2, 'quantity_scale' => 100]],
                ];
        }

        return $arguments;
    }

    #[DataProvider('toolCases')]
    public function test_tools_list_advertises_the_tool_for_an_entitled_owner(string $tool, string $permission, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->assertTrue(app(McpToolRegistry::class)->capabilityAllows($capability, $owner));
        [, $secret] = $this->issue($owner, [$permission]);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        $this->assertContains($tool, $names);
    }

    #[DataProvider('toolCases')]
    public function test_entitled_owner_reaches_the_handler_for_every_tool(string $tool, string $permission, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [$permission]);
        $response = $this->rpcTool($secret, $tool, $this->arguments($tool, $owner));

        $response->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.tool', $tool);
        $this->assertTrue(
            $response->json('result.structuredContent.status') === 'ok'
                || $response->json('result.isError') === true,
            $tool.' did not reach its handler: '.json_encode($response->json()),
        );
    }

    #[DataProvider('toolCases')]
    public function test_user_without_the_capability_is_denied_at_tools_call(string $tool, string $permission, string $capability): void
    {
        if (in_array($capability, ['all', 'client'], true)) {
            // Every persisted registered user satisfies both capabilities; the
            // only accounts that lack them are reserved null-brand identities,
            // which cannot authenticate an MCP token at all (401, not -32601).
            $this->markTestSkipped('Capability '.$capability.' is granted to every eligible token owner.');
        }

        $client = $this->userWithRole(UserRole::CLIENT);
        $this->assertFalse(app(McpToolRegistry::class)->capabilityAllows($capability, $client));
        [$token, $secret] = $this->issue($client, ['search.read']);
        // Keep the token opt-in in place so the denial proves the live role.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->rpcTool($secret, $tool, $this->arguments($tool, $client))
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
        $this->assertArrayNotHasKey($tool, app(McpToolRegistry::class)->catalogFor($client));
    }

    #[DataProvider('toolCases')]
    public function test_missing_required_argument_is_invalid_params(string $tool, string $permission, string $capability): void
    {
        $definition = app(McpToolRegistry::class)->resolve($tool);
        if ($definition === null || $definition['required'] === []) {
            $this->markTestSkipped($tool.' has no required arguments to omit.');
        }

        $missing = (string) $definition['required'][0];
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [$permission]);
        $arguments = $this->arguments($tool, $owner);
        unset($arguments[$missing]);

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.message', 'Invalid params')
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: '.$missing);
    }

    public function test_photo_metadata_revert_rejects_a_missing_version_id(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['photo.metadata.revert']);
        $arguments = $this->arguments('photo.metadata_revert', $owner);
        unset($arguments['version_id']);

        $this->rpcTool($secret, 'photo.metadata_revert', $arguments)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.message', 'Invalid params')
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: version_id');
    }

    public function test_booking_tools_are_permanently_excluded_from_mcp(): void
    {
        // Booking, sending and releasing stay human actions (D-139). Both IDs
        // are permanently excluded and must never be reused for another tool:
        // even a stale SUPER-ADMIN token that still lists them gets -32601 and
        // sees no such tool in `tools/list`. The service rejects unknown scopes
        // at issue time, so force them onto a validly issued token.
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['ea.entry.read']);
        $token->forceFill(['scopes' => ['ea.entry.create', 'ea.entry.update']])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        foreach (['ea.entry.create', 'ea.entry.update'] as $tool) {
            $this->assertNotContains($tool, $names);
            $this->rpcTool($secret, $tool, [], 2)
                ->assertJsonPath('error.code', -32601)
                ->assertJsonPath('error.message', 'Method not found');
        }
    }
}
