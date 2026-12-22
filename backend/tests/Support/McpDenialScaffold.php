<?php

namespace Tests\Support;

use App\Enums\UserRole;
use Illuminate\Testing\TestResponse;

/**
 * Shared scaffold for the MCP denial cases used across the feature tests
 * (#500, Welle 2).
 *
 * The named cases stay in their test classes: the test name or the data-set
 * name carries the denial reason. This trait only holds the repeated setup and
 * the exact oracle of a denial, so the reasons stay distinguishable:
 * missing permission/scope, missing live capability, revoked or expired
 * token, foreign brand, foreign IP, unknown secret and a browser session that
 * is not an MCP credential.
 */
trait McpDenialScaffold
{
    protected function assertPermissionlessTokenIsDenied(string $tool, array $arguments = []): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['search.read']);

        $this->assertToolCallIsDenied($secret, $tool, $arguments);
    }

    protected function assertLiveCapabilityIsDenied(string $permission, string $tool, UserRole $role, array $arguments = []): void
    {
        $user = $this->userWithRole($role);
        [$token, $secret] = $this->issue($user, ['search.read']);
        // Keep the opt-in in place so the denial proves the live role ceiling.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->assertToolCallIsDenied($secret, $tool, $arguments);
    }

    /**
     * The dispatcher answers an unknown, unpermitted or live-filtered tool with
     * the same JSON-RPC error, so a denial must not be distinguishable from a
     * tool that does not exist.
     *
     * @param  array<string, mixed>  $arguments
     */
    protected function assertToolCallIsDenied(string $secret, string $tool, array $arguments = [], int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk()
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }

    /**
     * A token that is unknown, revoked, expired, bound to another brand or sent
     * from a foreign IP is rejected as unauthenticated before any tool is
     * resolved. The caller keeps the state that causes the rejection (and with
     * it the named reason) in its own test.
     */
    protected function assertRpcIsUnauthenticated(string $secret, int $id = 1): void
    {
        $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'initialize',
        ])->assertUnauthorized();
    }
}
