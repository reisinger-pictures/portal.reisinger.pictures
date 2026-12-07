<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\McpAccessToken;
use App\Models\McpToolCall;
use App\Models\Role;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/** The inner HTTP request of a tool call must inherit the outer client's attribution. */
final class McpInnerRequestAttributionTest extends TestCase
{
    use RefreshDatabase;

    private const PROXY_IP = '172.18.0.3';

    private const CLIENT_IP = '203.0.113.29';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        foreach (['127.0.0.1', self::PROXY_IP, self::CLIENT_IP] as $ip) {
            app(McpBruteForceGuard::class)->clear($ip);
        }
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
    private function rpcTool(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    public function test_a_controller_audit_row_records_the_trusted_outer_client_ip(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['contract.update']);
        $contract = Contract::factory()->active()->create([
            'brand' => 'rp',
            'terms_html' => '<p>Vorher</p>',
        ]);

        // Caddy is the direct peer and writes the real client into the forwarded
        // chain (D-50). Both the controller audit and the MCP audit must name
        // the resolved client, not the proxy or loopback.
        $this->withServerVariables([
            'REMOTE_ADDR' => self::PROXY_IP,
            'HTTP_X_FORWARDED_FOR' => self::CLIENT_IP,
        ])->rpcTool($secret, 'contract.update_draft', [
            'id' => $contract->id,
            'terms_html' => '<p>Nachher</p>',
        ])->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        $this->assertSame('<p>Nachher</p>', $contract->fresh()->terms_html);
        $audit = ContractAuditLog::query()->where('contract_id', $contract->id)->firstOrFail();
        $this->assertSame('modified', $audit->action);
        $this->assertSame(self::CLIENT_IP, $audit->ip_address);
        $this->assertNotSame('127.0.0.1', $audit->ip_address);

        $call = McpToolCall::query()->where('tool', 'contract.update_draft')->firstOrFail();
        $this->assertSame(self::CLIENT_IP, $call->ip_address);
    }

    public function test_sequential_calls_with_two_tokens_do_not_leak_the_previous_user(): void
    {
        $admin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
        [$adminToken, $adminSecret] = $this->issue($admin, ['workflow.project.create']);
        [$photoToken, $photoSecret] = $this->issue($photographer, ['workflow.photo_job.create']);

        $projectId = $this->rpcTool($adminSecret, 'workflow.project.create', ['client_name' => 'Erster'], 1)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->json('result.structuredContent.result.project.id');
        $jobId = $this->rpcTool($photoSecret, 'workflow.photo_job.create', ['title' => 'Zweiter'], 2)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->json('result.structuredContent.result.photo_job.id');
        $this->assertNotNull($projectId);
        $this->assertNotNull($jobId);

        $project = WorkflowItem::query()->findOrFail($projectId);
        $job = WorkflowItem::query()->findOrFail($jobId);
        $this->assertSame($admin->id, $project->owner_id);
        $this->assertSame($photographer->id, $job->owner_id);
        $this->assertNotSame($admin->id, $job->owner_id);

        $this->assertSame(2, McpToolCall::query()->count());
        $adminCall = McpToolCall::query()->where('tool', 'workflow.project.create')->firstOrFail();
        $photoCall = McpToolCall::query()->where('tool', 'workflow.photo_job.create')->firstOrFail();
        $this->assertSame($admin->id, $adminCall->user_id);
        $this->assertSame($adminToken->id, $adminCall->token_id);
        $this->assertSame($photographer->id, $photoCall->user_id);
        $this->assertSame($photoToken->id, $photoCall->token_id);
        $this->assertNotSame($admin->id, $photoCall->user_id);
    }
}
