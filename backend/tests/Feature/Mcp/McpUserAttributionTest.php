<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Auth;
use Illuminate\Support\Facades\Log;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\McpDenialScaffold;
use Tests\TestCase;

/** D-139: every tool call runs in the name of the issuing token owner. */
final class McpUserAttributionTest extends TestCase
{
    use McpDenialScaffold;
    use RefreshDatabase;

    private const UNKNOWN_ID = '00000000-0000-4000-8000-000000000001';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');

        foreach (['bank_holder' => 'Test Holder', 'bank_iban' => 'AT123456789', 'bank_bic' => 'TESTAT11'] as $key => $value) {
            Setting::updateOrCreate(['key' => $key, 'brand' => 'rp'], ['value' => $value]);
        }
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
        return app(McpAccessTokenService::class)->issue('Attribution', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    /** @return array<string, mixed> */
    private function invoiceArguments(string $number): array
    {
        return [
            'invoice_number' => $number,
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'customer_name' => 'Vertraulicher Mustermann',
            'customer_email' => 'geheim@example.test',
            'items' => [
                ['type' => 'item', 'description' => 'Beratung', 'price' => 5000, 'qty' => 2, 'quantity_scale' => 100],
            ],
        ];
    }

    /**
     * @return array<string, array{0: string, 1: UserRole, 2: list<string>, 3: bool}>
     */
    public static function toolCases(): array
    {
        return [
            'write with route args' => ['workflow.project.update', UserRole::ADMIN, ['workflow.project.update'], false],
            'workflow project create' => ['workflow.project.create', UserRole::ADMIN, ['workflow.project.create'], false],
            'workflow photo job create' => ['workflow.photo_job.create', UserRole::PHOTOGRAPHER, ['workflow.photo_job.create'], false],
            'manual invoice pdf' => ['manual_invoice_create', UserRole::SUPER_ADMIN, ['invoice.manual_create'], false],
            'read tool' => ['workflow.project.list', UserRole::ADMIN, ['workflow.project.read'], false],
            'denied call' => ['contract.get', UserRole::ADMIN, ['search.read'], true],
        ];
    }

    #[DataProvider('toolCases')]
    public function test_audit_row_names_the_token_owner_for_every_handler_family(
        string $tool,
        UserRole $role,
        array $scopes,
        bool $denied,
    ): void {
        $owner = $this->userWithRole($role);
        [$token, $secret] = $this->issue($owner, $scopes);

        $arguments = match ($tool) {
            'workflow.project.update' => (function () use ($owner): array {
                $item = WorkflowItem::factory()->create([
                    'brand' => $owner->brand,
                    'owner_id' => $owner->id,
                    'project_status' => 'anfrage',
                ]);

                return ['id' => $item->id, 'name' => 'Geändert'];
            })(),
            'workflow.project.create' => ['name' => 'MCP Projekt'],
            'workflow.photo_job.create' => ['name' => 'MCP Auftrag'],
            'manual_invoice_create' => $this->invoiceArguments('R-MCP-ATTR-001'),
            'contract.get' => ['id' => self::UNKNOWN_ID],
            default => [],
        };

        if ($denied) {
            $this->assertToolCallIsDenied($secret, $tool, $arguments);
        } else {
            $this->rpcTool($secret, $tool, $arguments)
                ->assertJsonMissingPath('error')
                ->assertJsonPath('result.structuredContent.status', 'ok');
        }

        $call = McpToolCall::query()->where('tool', $tool)->firstOrFail();
        $this->assertSame($owner->id, $call->user_id);
        $this->assertSame($token->id, $call->token_id);
        $this->assertSame($denied ? McpToolCall::STATUS_DENIED : McpToolCall::STATUS_OK, $call->status);
    }

    public function test_project_created_via_tool_is_owned_by_the_token_owner_not_the_outer_http_actor(): void
    {
        $owner = $this->userWithRole(UserRole::ADMIN);
        $outerActor = $this->userWithRole(UserRole::ADMIN);
        [$token, $secret] = $this->issue($owner, ['workflow.project.create']);

        Auth::guard('api')->setUser($outerActor);

        $id = $this->rpcTool($secret, 'workflow.project.create', ['name' => 'Attribution'])
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->json('result.structuredContent.result.project.id');
        $this->assertNotNull($id);

        // The only ownership column on workflow_items is owner_id.
        $item = WorkflowItem::query()->findOrFail($id);
        $this->assertSame($owner->id, $item->owner_id);
        $this->assertNotSame($outerActor->id, $item->owner_id);

        $call = McpToolCall::query()->where('tool', 'workflow.project.create')->firstOrFail();
        $this->assertSame($owner->id, $call->user_id);
        $this->assertSame($token->id, $call->token_id);
    }

    public function test_manual_invoice_audit_row_names_the_super_admin_owner_not_a_system_identity(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $otherSuperAdmin = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['invoice.manual_create']);

        $this->rpcTool($secret, 'manual_invoice_create', $this->invoiceArguments('R-MCP-ATTR-002'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        $call = McpToolCall::query()->where('tool', 'manual_invoice_create')->firstOrFail();
        $this->assertSame($owner->id, $call->user_id);
        $this->assertSame($token->id, $call->token_id);
        $this->assertNotSame($otherSuperAdmin->id, $call->user_id);
    }

    public function test_tool_call_log_entries_carry_only_the_owner_user_id(): void
    {
        $owner = $this->userWithRole(UserRole::ADMIN);
        $other = $this->userWithRole(UserRole::ADMIN);
        [, $secret] = $this->issue($owner, ['workflow.project.create', 'workflow.project.read']);

        Auth::guard('api')->setUser($other);
        Log::spy();

        $contexts = [];
        Log::shouldReceive('info')->withArgs(
            function (mixed $message, mixed $context = null) use (&$contexts): bool {
                if ($message === 'mcp.tool_call' && is_array($context)) {
                    $contexts[] = $context;
                }

                return true;
            },
        )->andReturnNull();

        $this->rpcTool($secret, 'workflow.project.create', ['name' => 'Log Attribution']);
        $this->rpcTool($secret, 'workflow.project.list', [], 2);

        $this->assertNotEmpty($contexts);
        foreach ($contexts as $context) {
            $this->assertSame($owner->id, $context['user_id'] ?? null);
            $this->assertNotSame($other->id, $context['user_id'] ?? null);
        }
    }
}
