<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Models\User;
use App\Services\AuthorizationService;
use App\Services\Mcp\McpToolRegistry;
use Mockery;
use PHPUnit\Framework\TestCase;

/** D-139 / contract §5: one static catalogue, explicit annotations, no human tools. */
final class McpToolRegistryTest extends TestCase
{
    protected function tearDown(): void
    {
        Mockery::close();
        parent::tearDown();
    }

    private function registry(array $capabilities): McpToolRegistry
    {
        $auth = Mockery::mock(AuthorizationService::class);
        $auth->shouldReceive('isPersistedRegisteredUser')->andReturn(true);
        $auth->shouldReceive('isReservedNullBrandActor')->andReturn(false);
        foreach (['isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting'] as $method) {
            $auth->shouldReceive($method)->andReturn(in_array($method, $capabilities, true));
        }

        return new McpToolRegistry($auth);
    }

    public function test_client_catalog_intersects_the_role_ceiling(): void
    {
        $registry = $this->registry(['isClient']);
        $catalog = $registry->catalogFor(new User);

        $this->assertArrayHasKey('search.query', $catalog);
        $this->assertArrayHasKey('notification.preferences_get', $catalog);
        $this->assertArrayHasKey('photo.rate', $catalog);
        $this->assertArrayNotHasKey('contract.get', $catalog);
        $this->assertArrayNotHasKey('ea.entry.update', $catalog);
        $this->assertSame($catalog['search.query'], $registry->resolve('search.query'));
    }

    public function test_every_definition_has_explicit_annotations_and_no_forbidden_tool(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting',
        ]);
        $all = $registry->catalogFor(new User);
        $this->assertNotEmpty($all);

        $forbidden = [
            'mark_paid', 'takeover', 'close', 'open', 'sign_all', 'checkout', 'pay',
            'send', 'invite', 'delete', 'month.close', 'ftp', 'change_password',
        ];
        foreach ($all as $name => $tool) {
            foreach (['readOnlyHint', 'destructiveHint', 'openWorldHint'] as $key) {
                $this->assertArrayHasKey($key, $tool['annotations']);
                $this->assertIsBool($tool['annotations'][$key]);
                $this->assertFalse($tool['annotations']['destructiveHint']);
                $this->assertFalse($tool['annotations']['openWorldHint']);
            }
            $this->assertNotEmpty($tool['description']);
            foreach ($forbidden as $needle) {
                $this->assertStringNotContainsString($needle, $name);
            }
        }
    }
}
