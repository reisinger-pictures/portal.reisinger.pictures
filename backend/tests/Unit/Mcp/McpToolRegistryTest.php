<?php

declare(strict_types=1);

namespace Tests\Unit\Mcp;

use App\Models\User;
use App\Services\AuthorizationService;
use App\Services\Mcp\McpToolRegistry;
use Mockery;
use PHPUnit\Framework\TestCase;
use ReflectionClass;

/** D-139/D-140 / contract §5: one static catalogue, explicit annotations, no notification tools. */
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
        foreach (['ea.entry.read', 'ea.entry.create', 'ea.entry.update', 'ea.invoice_preparation.mark_paid'] as $id) {
            $this->assertArrayNotHasKey($id, $catalog);
        }
        $this->assertSame($catalog['search.query'], $registry->resolve('search.query'));
    }

    public function test_contract_tools_require_the_super_admin_capability(): void
    {
        $tools = [
            'contract.get', 'contract.create_draft', 'contract.update_draft',
            'contract.draft.append', 'contract.draft.patch',
            'contract.templates.list', 'contract.open',
        ];

        // A plain admin still passes the management-role gate, but every
        // contract MCP tool maps to a handler in the super_admin route block.
        $admin = $this->registry(['isAdmin'])->catalogFor(new User);
        foreach ($tools as $tool) {
            $this->assertArrayNotHasKey($tool, $admin, $tool.' leaked to admin');
        }

        $superAdmin = $this->registry(['isAdmin', 'isSuperAdmin'])->catalogFor(new User);
        foreach ($tools as $tool) {
            $this->assertArrayHasKey($tool, $superAdmin, $tool.' missing for super admin');
        }
    }

    public function test_every_definition_has_explicit_annotations_and_no_forbidden_tool(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
        ]);
        $all = $registry->catalogFor(new User);
        $this->assertNotEmpty($all);

        // Notification and lifecycle tools are human-only (D-140). Artifacts
        // (invite link, quote link, contract join link, PDF) are allowed as
        // long as they do not notify; an invite *draft* is allowed too.
        $forbidden = [
            'takeover', 'close', 'sign_all', 'checkout', 'pay',
            'send', 'month.close', 'ftp', 'change_password', 'destroy',
        ];
        foreach ($all as $name => $tool) {
            foreach (['readOnlyHint', 'destructiveHint', 'openWorldHint'] as $key) {
                $this->assertArrayHasKey($key, $tool['annotations']);
                $this->assertIsBool($tool['annotations'][$key]);
                $this->assertFalse($tool['annotations']['openWorldHint']);
            }
            $this->assertSame(
                str_ends_with($name, '.delete'),
                $tool['annotations']['destructiveHint'],
                $name.' carries the wrong destructiveHint',
            );
            $this->assertNotEmpty($tool['description']);
            foreach ($forbidden as $needle) {
                $this->assertStringNotContainsString($needle, $name);
            }
        }
    }

    public function test_order_status_is_write_annotated_for_payment_reconciliation(): void
    {
        $registry = $this->registry(['isClient']);
        $tool = $registry->resolve('order.status');

        $this->assertNotNull($tool);
        $this->assertSame('order.read', $tool['permission']);
        $this->assertSame([
            'readOnlyHint' => false,
            'destructiveHint' => false,
            'openWorldHint' => false,
        ], $tool['annotations']);
        $this->assertStringContainsString('gespeicherte Zahlungs- und Bestelldaten aktualisieren', $tool['description']);
        $this->assertSame($tool['annotations'], $registry->catalogFor(new User)['order.status']['annotations']);
    }

    public function test_no_handler_reaches_a_notification_or_invite_delivery_route(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
        ]);
        $all = $registry->catalogFor(new User);
        $this->assertNotEmpty($all);

        foreach ($all as $name => $tool) {
            $uri = (string) $tool['handler']['uri'];
            $verb = (string) $tool['handler']['verb'];
            foreach (['/send', '/invites/send', '/org-invites', '/month/close', '/send-quote'] as $needle) {
                $this->assertStringNotContainsString($needle, $uri, $name.' reaches '.$needle);
            }
            // The registration-invite list is a read that exposes bearer
            // links, the same trade-off as the gallery invite list; sending
            // and revocation stay human.
            if ($verb === 'POST' || $verb === 'DELETE') {
                $this->assertStringNotContainsString('/model-invites', $uri, $name.' writes model invites');
            }
            $this->assertFalse(
                $verb === 'DELETE' && str_contains($uri, '/invites'),
                $name.' deletes an invite',
            );
        }
    }

    public function test_artifact_and_draft_tools_are_catalogued(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
        ]);
        $order = $registry->permissionOrder();
        $expected = [
            'invite.link.create' => '/api/management/galleries/{id}/invites',
            'quote.link.create' => '/api/management/orders/quote-link',
            'contract.open' => '/api/management/contracts/{id}/open',
            'action.draft.create' => '/api/management/action-drafts',
            'action.draft.get' => '/api/management/action-drafts/{id}',
            'action.draft.update' => '/api/management/action-drafts/{id}',
            'action.draft.preview' => '/api/management/action-drafts/{id}/preview',
            'action.draft.delete' => '/api/management/action-drafts/{id}',
        ];
        foreach ($expected as $tool => $uri) {
            $resolved = $registry->resolve($tool);
            $this->assertNotNull($resolved);
            $this->assertSame($uri, $resolved['handler']['uri']);
        }
        $create = $registry->resolve('action.draft.create');
        $this->assertNotNull($create);
        $this->assertSame(['action', 'payload'], $create['required']);
        $this->assertSame([
            'quote', 'invite', 'gallery_mail', 'collective_invoice', 'contract_close',
        ], $create['handler']['allowed']['action']);
        $this->assertNull($registry->resolve('mail.draft.create'));
        $this->assertNull($registry->resolve('mail.invite_draft.create'));
        $this->assertNull($registry->resolve('action.draft.send'));

        $trash = $registry->resolve('trash.restore');
        $this->assertNotNull($trash);
        $this->assertCount(10, $trash['handler']['allowed']['domain']);
        $this->assertContains('gallery_group', $trash['handler']['allowed']['domain']);
        $this->assertContains('action_draft', $trash['handler']['allowed']['domain']);
        $this->assertNotContains('mail_draft', $trash['handler']['allowed']['domain']);
        $this->assertArrayHasKey('ea.entry.create', $order);
        $this->assertArrayHasKey('ea.invoice_preparation.mark_paid', $order);
    }

    /**
     * #366 / #357: the catalogue contract is one capability per permission id.
     * A mixed group makes `tools/list` wider than the call-time check.
     */
    public function test_every_permission_group_has_exactly_one_capability(): void
    {
        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        $this->assertIsArray($tools);

        foreach ($tools as $permission => $definitions) {
            $capabilities = array_values(array_unique(array_column($definitions, 'capability')));
            $this->assertCount(1, $capabilities, (string) $permission.' mixes capabilities: '.implode(', ', $capabilities));
        }
    }

    public function test_stats_permissions_split_summary_from_admin_download_logs(): void
    {
        $registry = $this->registry([
            'isClient', 'isPowerUser', 'isOrgAdmin', 'isPhotographer', 'isAdmin', 'isAccounting', 'isSuperAdmin',
        ]);
        $order = $registry->permissionOrder();

        $this->assertSame(['stats.summary'], $order['stats.read']);
        $this->assertSame(['stats.logs'], $order['stats.admin.read']);
        $this->assertSame('photographer', $registry->resolve('stats.summary')['capability']);
        $this->assertSame('admin', $registry->resolve('stats.logs')['capability']);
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
        foreach (['workflow.project.delete', 'workflow.photo_job.delete'] as $name) {
            $this->assertArrayHasKey($name, $catalog);
            $this->assertTrue($catalog[$name]['annotations']['destructiveHint']);
            $this->assertSame('DELETE', $catalog[$name]['handler']['verb']);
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
        foreach ($superAdmin->catalogFor(new User) as $name => $tool) {
            $this->assertFalse($tool['annotations']['openWorldHint']);
            $this->assertSame(
                str_ends_with($name, '.delete'),
                $tool['annotations']['destructiveHint'],
                $name.' carries the wrong destructiveHint',
            );
        }
    }

    /**
     * The dispatcher requires one member of **every** `required_any` group.
     * The published schema has to express exactly that, not less.
     */
    public function test_alternative_requirements_are_published_as_disjunctions_of_conjunctions(): void
    {
        $this->assertSame([], McpToolRegistry::alternativeRequirementsSchema([]));

        $this->assertSame(
            ['anyOf' => [['required' => ['name']], ['required' => ['client_name']]]],
            McpToolRegistry::alternativeRequirementsSchema([['name', 'client_name']]),
        );

        // Two groups mean "one of each", so the groups themselves are a
        // conjunction. A flat anyOf would accept one field and drop the other
        // group, which the dispatcher rejects.
        $this->assertSame(
            ['allOf' => [
                ['anyOf' => [['required' => ['gallery_slug']], ['required' => ['org_id']]]],
                ['anyOf' => [['required' => ['delivery']], ['required' => ['email']]]],
            ]],
            McpToolRegistry::alternativeRequirementsSchema([
                ['gallery_slug', 'org_id'],
                ['delivery', 'email'],
            ]),
        );
    }

    /**
     * `ea.document.group_batch` accepts an existing group (`group_id`) or a
     * complete new-group spec (`group_name` + `group_business_share`). Two
     * `required_any` groups express exactly that; one flat group would also
     * permit name-only or share-only calls the controller rejects.
     */
    public function test_group_batch_requires_existing_group_or_complete_new_group_spec(): void
    {
        $tool = $this->registry(['isAccounting'])->resolve('ea.document.group_batch');

        $this->assertNotNull($tool);
        $this->assertSame(
            [['group_id', 'group_name'], ['group_id', 'group_business_share']],
            $tool['required_any'],
        );
        $this->assertSame(
            ['allOf' => [
                ['anyOf' => [['required' => ['group_id']], ['required' => ['group_name']]]],
                ['anyOf' => [['required' => ['group_id']], ['required' => ['group_business_share']]]],
            ]],
            McpToolRegistry::alternativeRequirementsSchema($tool['required_any']),
        );
    }

    /** #531: the optional contract title must be accepted and forwarded by both draft tools. */
    public function test_contract_draft_tools_accept_and_forward_the_optional_title(): void
    {
        $registry = $this->registry(['isAdmin', 'isSuperAdmin']);

        foreach (['contract.create_draft', 'contract.update_draft'] as $name) {
            $tool = $registry->resolve($name);
            $this->assertNotNull($tool, $name);
            $this->assertSame('string', $tool['schema']['title']);
            $this->assertNotContains('title', $tool['required']);
            $this->assertContains('title', $tool['handler']['body']);
        }
    }

    public function test_contract_draft_descriptions_explain_server_generated_parties(): void
    {
        $registry = $this->registry(['isAdmin', 'isSuperAdmin']);

        foreach (['contract.create_draft', 'contract.update_draft'] as $name) {
            $tool = $registry->resolve($name);
            $this->assertNotNull($tool, $name);
            $this->assertStringContainsString('serverseitig aus den Signern generiert', $tool['description']);
            $this->assertStringContainsString('terms_html', $tool['description']);
            $this->assertStringContainsString('keine manuelle Parteienliste', $tool['description']);
        }
    }
}
