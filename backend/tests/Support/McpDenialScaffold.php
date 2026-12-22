<?php

namespace Tests\Support;

use App\Enums\UserRole;

/**
 * Shared scaffold for the MCP denial cases used across the wave test classes.
 *
 * The per-tool lists stay as data providers in the wave tests; only the token
 * setup and the "method not found" assertion live here. A token that lacks the
 * permission and a user whose live role ceiling does not include it must both
 * be denied identically.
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

    private function assertToolCallIsDenied(string $secret, string $tool, array $arguments): void
    {
        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32601)
            ->assertJsonPath('error.message', 'Method not found');
    }
}
