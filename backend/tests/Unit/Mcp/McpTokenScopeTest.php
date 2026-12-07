<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Models\McpAccessToken;
use App\Models\User;
use App\Services\AuthorizationService;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpToolRegistry;
use InvalidArgumentException;
use Mockery;
use PHPUnit\Framework\TestCase;

/** D-139 / contract §4: scope validation reduces, never widens, and hashes the secret. */
final class McpTokenScopeTest extends TestCase
{
    protected function tearDown(): void
    {
        Mockery::close();
        parent::tearDown();
    }

    private function service(): McpAccessTokenService
    {
        $auth = Mockery::mock(AuthorizationService::class);
        $auth->shouldReceive('isPersistedRegisteredUser')->andReturn(true);
        $auth->shouldReceive('isReservedNullBrandActor')->andReturn(false);
        $auth->shouldReceive('isClient')->andReturn(true);
        foreach (['isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin'] as $method) {
            $auth->shouldReceive($method)->andReturn(false);
        }

        return new McpAccessTokenService(new McpToolRegistry($auth), $auth);
    }

    public function test_only_role_allowed_and_known_scope_ids_are_accepted(): void
    {
        $service = $this->service();
        $user = new User;

        $service->assertScopesAllowed(['search.read', 'notification.read'], $user);

        foreach ([['contract.read'], ['unknown.scope'], [123], ['search.read', 'contract.read']] as $scopes) {
            try {
                $service->assertScopesAllowed($scopes, $user);
                $this->fail('Invalid scopes must be rejected.');
            } catch (InvalidArgumentException) {
                $this->addToAssertionCount(1);
            }
        }
    }

    public function test_the_stored_fingerprint_is_a_sha256_of_the_secret(): void
    {
        $secret = str_repeat('a', 64);
        $this->assertSame(hash('sha256', $secret), McpAccessToken::hashSecret($secret));
        $this->assertNotSame($secret, McpAccessToken::hashSecret($secret));
    }
}
