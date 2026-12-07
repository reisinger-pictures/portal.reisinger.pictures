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
        foreach (['isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin'] as $method) {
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
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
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

    public function test_workflow_permissions_have_stable_ids_and_exactly_ten_tools(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
        ]);
        $order = $registry->permissionOrder();
        $expected = [
            'workflow.project.read' => 'workflow.project.list',
            'workflow.photo_job.read' => 'workflow.photo_job.list',
            'workflow.project.create' => 'workflow.project.create',
            'workflow.project.update' => 'workflow.project.update',
            'workflow.project.move' => 'workflow.project.move',
            'workflow.project.handoff' => 'workflow.project.handoff',
            'workflow.photo_job.create' => 'workflow.photo_job.create',
            'workflow.photo_job.update' => 'workflow.photo_job.update',
            'workflow.photo_job.move' => 'workflow.photo_job.move',
            'workflow.photo_job.handoff' => 'workflow.photo_job.handoff',
        ];

        foreach ($expected as $permission => $tool) {
            $this->assertArrayHasKey($permission, $order);
            $this->assertSame([$tool], $order[$permission]);
            $resolved = $registry->resolve($tool);
            $this->assertNotNull($resolved);
            $this->assertSame($permission, $resolved['permission']);
        }
        $this->assertCount(10, array_intersect_key($order, $expected));

        $catalog = $registry->catalogFor(new User);
        foreach (array_keys($expected) as $permission) {
            $this->assertContains($permission, $registry->permissionsFor(new User));
        }
        foreach (array_keys($catalog) as $name) {
            $this->assertStringNotContainsString('destroy', $name);
            $this->assertStringNotContainsString('delete', $name);
        }
    }

    public function test_workflow_tools_are_gated_by_the_right_capability(): void
    {
        $project = [
            'workflow.project.list', 'workflow.project.create', 'workflow.project.update',
            'workflow.project.move', 'workflow.project.handoff',
        ];
        $photoJobs = [
            'workflow.photo_job.list', 'workflow.photo_job.create', 'workflow.photo_job.update',
            'workflow.photo_job.move', 'workflow.photo_job.handoff',
        ];

        $admin = $this->registry(['isAdmin'])->catalogFor(new User);
        foreach (array_slice($project, 0, 4) as $tool) {
            $this->assertArrayHasKey($tool, $admin);
        }
        $this->assertArrayNotHasKey('workflow.project.handoff', $admin);
        foreach ($photoJobs as $tool) {
            $this->assertArrayNotHasKey($tool, $admin);
        }

        $photographer = $this->registry(['isPhotographer'])->catalogFor(new User);
        foreach ($project as $tool) {
            $this->assertArrayNotHasKey($tool, $photographer);
        }
        foreach (array_slice($photoJobs, 0, 4) as $tool) {
            $this->assertArrayHasKey($tool, $photographer);
        }
        $this->assertArrayNotHasKey('workflow.photo_job.handoff', $photographer);

        $accountingRegistry = $this->registry(['isAccounting']);
        $accounting = $accountingRegistry->catalogFor(new User);
        foreach (array_merge($project, $photoJobs) as $tool) {
            $this->assertArrayNotHasKey($tool, $accounting);
        }
        $this->assertFalse($accountingRegistry->capabilityAllows('workflow_photo_job', new User));

        // A real super admin carries admin, photographer and super-admin.
        $superAdmin = $this->registry(['isAdmin', 'isPhotographer', 'isSuperAdmin']);
        foreach (array_merge($project, $photoJobs) as $tool) {
            $this->assertArrayHasKey($tool, $superAdmin->catalogFor(new User));
        }
        $this->assertTrue($superAdmin->capabilityAllows('super_admin', new User));
        foreach ($superAdmin->catalogFor(new User) as $tool) {
            $this->assertFalse($tool['annotations']['destructiveHint']);
            $this->assertFalse($tool['annotations']['openWorldHint']);
        }
    }
}
