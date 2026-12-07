<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/** Contract §5/D-140: project-management tools, direct enforcement and soft delete. */
final class McpWorkflowBoardToolsTest extends TestCase
{
    use RefreshDatabase;

    private const UNKNOWN_ID = '00000000-0000-4000-8000-000000000001';

    /** @var list<string> */
    private const PROJECT_TOOLS = [
        'workflow.project.list', 'workflow.project.create', 'workflow.project.update',
        'workflow.project.move', 'workflow.project.handoff',
    ];

    /** @var list<string> */
    private const PHOTO_JOB_TOOLS = [
        'workflow.photo_job.list', 'workflow.photo_job.create', 'workflow.photo_job.update',
        'workflow.photo_job.move', 'workflow.photo_job.handoff',
    ];

    /** @var array<string, string> */
    private const PERMISSIONS = [
        'workflow.project.list' => 'workflow.project.read',
        'workflow.photo_job.list' => 'workflow.photo_job.read',
        'workflow.project.create' => 'workflow.project.create',
        'workflow.project.update' => 'workflow.project.update',
        'workflow.project.move' => 'workflow.project.move',
        'workflow.project.handoff' => 'workflow.project.handoff',
        'workflow.photo_job.create' => 'workflow.photo_job.create',
        'workflow.photo_job.update' => 'workflow.photo_job.update',
        'workflow.photo_job.move' => 'workflow.photo_job.move',
        'workflow.photo_job.handoff' => 'workflow.photo_job.handoff',
        'workflow.project.delete' => 'workflow.project.delete',
        'workflow.photo_job.delete' => 'workflow.photo_job.delete',
    ];

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
    }

    private function userWithRole(UserRole $role): User
    {
        $user = User::factory()->create();
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param list<string> $scopes @return array{0: McpAccessToken, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    /**
     * @return array<string, array{0: string, 1: string, 2: string, 3: array<string, mixed>, 4: string}>
     */
    public static function toolCases(): array
    {
        return [
            'project list' => ['workflow.project.list', UserRole::ADMIN->value, UserRole::PHOTOGRAPHER->value, [], 'project'],
            'project create' => ['workflow.project.create', UserRole::ADMIN->value, UserRole::PHOTOGRAPHER->value, ['name' => 'MCP Projekt'], 'project'],
            'project update' => ['workflow.project.update', UserRole::ADMIN->value, UserRole::PHOTOGRAPHER->value, ['id' => self::UNKNOWN_ID, 'name' => 'Geändert'], 'project'],
            'project move' => ['workflow.project.move', UserRole::ADMIN->value, UserRole::PHOTOGRAPHER->value, ['id' => self::UNKNOWN_ID, 'status' => 'angebot', 'position' => 0], 'project'],
            'project handoff' => ['workflow.project.handoff', UserRole::SUPER_ADMIN->value, UserRole::ADMIN->value, ['id' => self::UNKNOWN_ID], 'project'],
            'photo job list' => ['workflow.photo_job.list', UserRole::PHOTOGRAPHER->value, UserRole::ACCOUNTING->value, [], 'photo'],
            'photo job create' => ['workflow.photo_job.create', UserRole::PHOTOGRAPHER->value, UserRole::ACCOUNTING->value, ['name' => 'MCP Auftrag'], 'photo'],
            'photo job update' => ['workflow.photo_job.update', UserRole::PHOTOGRAPHER->value, UserRole::ACCOUNTING->value, ['id' => self::UNKNOWN_ID, 'name' => 'Geändert'], 'photo'],
            'photo job move' => ['workflow.photo_job.move', UserRole::PHOTOGRAPHER->value, UserRole::ACCOUNTING->value, ['id' => self::UNKNOWN_ID, 'status' => 'culling', 'position' => 0], 'photo'],
            'photo job handoff' => ['workflow.photo_job.handoff', UserRole::SUPER_ADMIN->value, UserRole::ADMIN->value, ['id' => self::UNKNOWN_ID], 'photo'],
        ];
    }

    #[DataProvider('toolCases')]
    public function test_authorized_owner_can_call_each_workflow_tool_directly(
        string $tool,
        string $role,
        string $unauthorizedRole,
        array $arguments,
        string $track,
    ): void {
        $user = $this->userWithRole(UserRole::from($role));
        if (array_key_exists('id', $arguments)) {
            $item = WorkflowItem::factory()->create([
                'brand' => $user->brand,
                'owner_id' => $user->id,
                'project_status' => $track === 'project' ? ProjectStatus::ANFRAGE->value : null,
                'photo_status' => $track === 'photo' ? PhotoJobStatus::IMPORTIERT->value : null,
            ]);
            $arguments['id'] = $item->id;
        }

        [, $secret] = $this->issue($user, [self::PERMISSIONS[$tool]]);
        $response = $this->rpcTool($secret, $tool, $arguments);

        $response->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.tool', $tool)
            ->assertJsonPath('result.structuredContent.status', 'ok');

        $deniedUser = $this->userWithRole(UserRole::from($unauthorizedRole));
        $this->assertArrayNotHasKey($tool, app(McpToolRegistry::class)->catalogFor($deniedUser));
    }

    #[DataProvider('toolCases')]
    public function test_unauthorized_role_is_denied_on_a_direct_tools_call(
        string $tool,
        string $role,
        string $unauthorizedRole,
        array $arguments,
        string $track,
    ): void {
        $user = $this->userWithRole(UserRole::from($unauthorizedRole));
        // An allowed scope is needed so the denial proves the role ceiling,
        // not merely the token opt-in.
        [, $secret] = $this->issue($user, ['search.read']);

        $this->rpcTool($secret, $tool, $arguments)->assertJsonPath('error.code', -32601);
    }

    public function test_plain_admin_is_denied_handoff_and_photo_job_tools(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, [
            'workflow.project.read', 'workflow.project.create', 'workflow.project.update', 'workflow.project.move',
        ]);

        foreach ([...self::PHOTO_JOB_TOOLS, 'workflow.project.handoff'] as $tool) {
            $arguments = str_ends_with($tool, '.list') ? [] : ['id' => self::UNKNOWN_ID];
            $this->rpcTool($secret, $tool, $arguments)->assertJsonPath('error.code', -32601);
        }
    }

    public function test_project_create_and_move_succeed_with_minimal_valid_payloads(): void
    {
        $admin = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($admin, ['workflow.project.create', 'workflow.project.move']);

        $created = $this->rpcTool($secret, 'workflow.project.create', ['name' => 'MCP Projekt'])
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');
        $id = $created->json('result.structuredContent.result.project.id');
        $this->assertNotNull($id);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $id, 'name' => 'MCP Projekt', 'brand' => 'rp', 'owner_id' => $admin->id,
        ]);

        $this->rpcTool($secret, 'workflow.project.move', [
            'id' => $id, 'status' => ProjectStatus::ANGEBOT->value, 'position' => 0,
        ], 2)->assertJsonMissingPath('error')->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertDatabaseHas('workflow_items', ['id' => $id, 'project_status' => ProjectStatus::ANGEBOT->value]);
    }

    public function test_photo_job_create_and_move_succeed_with_minimal_valid_payloads(): void
    {
        $photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [, $secret] = $this->issue($photographer, ['workflow.photo_job.create', 'workflow.photo_job.move']);

        $created = $this->rpcTool($secret, 'workflow.photo_job.create', ['name' => 'MCP Auftrag'])
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');
        $id = $created->json('result.structuredContent.result.photo_job.id');
        $this->assertNotNull($id);
        $this->assertDatabaseHas('workflow_items', [
            'id' => $id, 'name' => 'MCP Auftrag', 'brand' => 'rp', 'owner_id' => $photographer->id,
        ]);

        $this->rpcTool($secret, 'workflow.photo_job.move', [
            'id' => $id, 'status' => PhotoJobStatus::CULLING->value, 'position' => 0,
        ], 2)->assertJsonMissingPath('error')->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertDatabaseHas('workflow_items', ['id' => $id, 'photo_status' => PhotoJobStatus::CULLING->value]);
    }

    public function test_workflow_create_tools_accept_legacy_name_aliases_and_require_one_of_them(): void
    {
        // `workflow.photo_job.*` is photographer/super-admin only; a plain
        // admin cannot hold that scope. A super admin covers both capabilities.
        $superAdmin = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($superAdmin, ['workflow.project.create', 'workflow.photo_job.create']);

        $project = $this->rpcTool($secret, 'workflow.project.create', ['client_name' => 'Alias Projekt'])
            ->assertJsonMissingPath('error');
        $this->assertDatabaseHas('workflow_items', [
            'id' => $project->json('result.structuredContent.result.project.id'),
            'name' => 'Alias Projekt', 'client_name' => null,
        ]);

        $photo = $this->rpcTool($secret, 'workflow.photo_job.create', ['title' => 'Alias Auftrag'], 2)
            ->assertJsonMissingPath('error');
        $this->assertDatabaseHas('workflow_items', [
            'id' => $photo->json('result.structuredContent.result.photo_job.id'),
            'name' => 'Alias Auftrag', 'title' => null,
        ]);

        $this->rpcTool($secret, 'workflow.project.create', [], 3)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: name oder client_name');
        $this->rpcTool($secret, 'workflow.photo_job.create', [], 4)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: name oder title');
    }

    public function test_tools_list_exposes_workflow_tools_and_soft_deletes_but_no_settings_tool(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($admin, array_values(self::PERMISSIONS));

        $tools = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools');
        $names = array_column($tools, 'name');

        foreach ([...self::PROJECT_TOOLS, ...self::PHOTO_JOB_TOOLS, 'workflow.project.delete', 'workflow.photo_job.delete'] as $tool) {
            $this->assertContains($tool, $names);
        }
        foreach ($names as $name) {
            $this->assertStringNotContainsString('destroy', $name);
            $this->assertStringNotContainsString('settings', $name);
        }
        foreach (array_filter($tools, fn (array $tool): bool => str_ends_with((string) $tool['name'], '.delete')) as $tool) {
            $this->assertTrue($tool['annotations']['destructiveHint']);
            $this->assertFalse($tool['annotations']['readOnlyHint']);
        }

        // The renamed name field is an alternative requirement; the published
        // schema must say so instead of advertising no required argument.
        $byName = array_column($tools, null, 'name');
        $this->assertSame([], $byName['workflow.project.create']['inputSchema']['required']);
        $this->assertSame(
            [['required' => ['name']], ['required' => ['client_name']]],
            $byName['workflow.project.create']['inputSchema']['anyOf'],
        );
        $this->assertSame(
            [['required' => ['name']], ['required' => ['title']]],
            $byName['workflow.photo_job.create']['inputSchema']['anyOf'],
        );
        $this->assertArrayNotHasKey('anyOf', $byName['workflow.project.delete']['inputSchema']);
    }

    /** @return array<string, array{0: string, 1: string, 2: string}> */
    public static function deleteCases(): array
    {
        return [
            'project' => ['workflow.project.delete', UserRole::ADMIN->value, 'project'],
            'photo job' => ['workflow.photo_job.delete', UserRole::PHOTOGRAPHER->value, 'photo'],
        ];
    }

    #[DataProvider('deleteCases')]
    public function test_authorized_delete_soft_deletes_and_unauthorized_role_is_denied(
        string $tool,
        string $role,
        string $track,
    ): void {
        $user = $this->userWithRole(UserRole::from($role));
        $item = WorkflowItem::factory()->create([
            'brand' => $user->brand,
            'owner_id' => $user->id,
            'project_status' => $track === 'project' ? ProjectStatus::ANFRAGE->value : null,
            'photo_status' => $track === 'photo' ? PhotoJobStatus::IMPORTIERT->value : null,
        ]);

        [, $secret] = $this->issue($user, [self::PERMISSIONS[$tool]]);
        $this->rpcTool($secret, $tool, ['id' => $item->id])
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        $this->assertNull(WorkflowItem::find($item->id));
        $trashed = WorkflowItem::withTrashed()->findOrFail($item->id);
        $this->assertNotNull($trashed->deleted_at);
        $this->assertSame($user->id, $trashed->deleted_by);

        $denied = $this->userWithRole(UserRole::CLIENT);
        [, $deniedSecret] = $this->issue($denied, ['search.read']);
        $this->rpcTool($deniedSecret, $tool, ['id' => self::UNKNOWN_ID], 2)
            ->assertJsonPath('error.code', -32601);
    }
}
