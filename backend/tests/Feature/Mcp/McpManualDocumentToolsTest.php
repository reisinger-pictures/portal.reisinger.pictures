<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\InvoiceSnapshot;
use App\Models\ManualInvoiceNumberReservation;
use App\Models\McpToolCall;
use App\Models\Order;
use App\Models\Role;
use App\Models\Setting;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Log;
use Illuminate\Testing\TestResponse;
use Monolog\Handler\TestHandler;
use Tests\Support\McpDenialScaffold;
use Tests\TestCase;

/** D-139: manual PDF tools return an embedded resource and persist nothing. */
final class McpManualDocumentToolsTest extends TestCase
{
    use McpDenialScaffold;
    use RefreshDatabase;

    private const PERMISSION = 'invoice.manual_create';

    private const CUSTOMER = 'Vertraulicher Mustermann';

    private const EMAIL = 'geheim@example.test';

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

    /** @param list<string> $scopes @return array{0: User, 1: string} */
    private function issue(User $user, array $scopes): array
    {
        [, $secret] = app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);

        return [$user, $secret];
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
    private function arguments(string $number): array
    {
        return [
            'invoice_number' => $number,
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'customer_name' => self::CUSTOMER,
            'customer_email' => self::EMAIL,
            'items' => [
                ['type' => 'item', 'description' => 'Beratung', 'price' => 5000, 'qty' => 2, 'quantity_scale' => 100],
            ],
        ];
    }

    public function test_super_admin_receives_an_invoice_pdf_resource_and_nothing_is_persisted(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);

        $response = $this->rpcTool($secret, 'manual_invoice_create', $this->arguments('R-MCP-2026-001'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.document_type', 'invoice')
            ->assertJsonPath('result.structuredContent.invoice_number', 'R-MCP-2026-001')
            ->assertJsonPath('result.structuredContent.filename', 'R-MCP-2026-001.pdf')
            ->assertJsonPath('result.structuredContent.mimeType', 'application/pdf')
            ->assertJsonPath('result.structuredContent.pdf_content_index', 1)
            ->assertJsonPath('result.content.0.type', 'text')
            ->assertJsonPath('result.content.1.type', 'resource')
            ->assertJsonPath('result.content.1.resource.mimeType', 'application/pdf');

        $pdf = base64_decode((string) $response->json('result.content.1.resource.blob'), true);
        $this->assertIsString($pdf);
        $this->assertStringStartsWith('%PDF-', $pdf);
        $this->assertStringContainsString('%EAINVOICE:', $pdf);
        $this->assertStringNotContainsString('%OFFER_JWT:', $pdf);
        $this->assertSame(strlen($pdf), $response->json('result.structuredContent.size_bytes'));
        $this->assertGreaterThan(1024, strlen($pdf));
        $this->assertStringNotContainsString(self::CUSTOMER, (string) $response->json('result.content.0.text'));

        $this->assertSame(0, InvoiceSnapshot::query()->count());
        $this->assertSame(0, Order::query()->count());
    }

    public function test_super_admin_receives_an_offer_pdf_with_the_offer_filename(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);

        $response = $this->rpcTool($secret, 'manual_offer_create', $this->arguments('A-MCP-2026-001'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.document_type', 'offer')
            ->assertJsonPath('result.structuredContent.filename', 'Angebot-'.date('Y-m-d').'.pdf')
            ->assertJsonPath('result.content.1.type', 'resource');

        $pdf = base64_decode((string) $response->json('result.content.1.resource.blob'), true);
        $this->assertIsString($pdf);
        $this->assertStringContainsString('%OFFER_JWT:', $pdf);
        $this->assertStringNotContainsString('%EAINVOICE:', $pdf);
        $this->assertSame(0, InvoiceSnapshot::query()->count());
    }

    public function test_preview_tools_render_the_pdf_without_reserving_a_number(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), ['invoice.manual_preview']);

        $response = $this->rpcTool($secret, 'manual_invoice_preview', $this->arguments('R-MCP-2026-010'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.document_type', 'invoice')
            ->assertJsonPath('result.structuredContent.filename', 'Vorschau-R-MCP-2026-010.pdf')
            ->assertJsonPath('result.content.1.type', 'resource');

        $pdf = base64_decode((string) $response->json('result.content.1.resource.blob'), true);
        $this->assertIsString($pdf);
        $this->assertStringStartsWith('%PDF-', $pdf);
        // Eine Vorschau trägt nie den fiskalischen Marker.
        $this->assertStringNotContainsString('%EAINVOICE:', $pdf);
        $this->assertSame(0, ManualInvoiceNumberReservation::query()->count());
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => 'rp', 'circle' => 'r', 'year' => 2026,
        ]);
        $this->assertSame(0, InvoiceSnapshot::query()->count());
    }

    public function test_offer_preview_keeps_the_offer_payload(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), ['invoice.manual_preview']);

        $response = $this->rpcTool($secret, 'manual_offer_preview', $this->arguments('A-MCP-2026-010'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.document_type', 'offer');

        $pdf = base64_decode((string) $response->json('result.content.1.resource.blob'), true);
        $this->assertIsString($pdf);
        $this->assertStringContainsString('%OFFER_JWT:', $pdf);
        $this->assertSame(0, ManualInvoiceNumberReservation::query()->count());
    }

    public function test_both_tools_force_the_document_type_server_side(): void
    {
        $registry = app(McpToolRegistry::class);
        foreach (['manual_invoice_create' => 'invoice', 'manual_offer_create' => 'offer'] as $tool => $type) {
            $definition = $registry->resolve($tool);
            $this->assertNotNull($definition);
            $this->assertSame(self::PERMISSION, $definition['permission']);
            $this->assertSame('super_admin', $definition['capability']);
            $this->assertSame('binary', $definition['handler']['mode']);
            $this->assertSame(['type' => $type], $definition['handler']['fixed']);
            $this->assertArrayNotHasKey('type', $definition['schema']);
        }
    }

    public function test_plain_admin_is_denied_on_a_direct_tools_call(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::ADMIN), ['search.read']);
        $arguments = $this->arguments('R-MCP-2026-002');

        foreach (['manual_invoice_create', 'manual_offer_create'] as $tool) {
            $this->assertToolCallIsDenied($secret, $tool, $arguments);
        }
    }

    public function test_invalid_items_and_malformed_item_json_are_invalid_params(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);

        $badQty = $this->arguments('R-MCP-2026-003');
        $badQty['items'][0]['qty'] = 0;
        $this->rpcTool($secret, 'manual_invoice_create', $badQty)
            ->assertJsonPath('error.code', -32602);

        $badPrice = $this->arguments('R-MCP-2026-004');
        $badPrice['items'][0]['price'] = 50.5;
        $this->rpcTool($secret, 'manual_invoice_create', $badPrice, 2)
            ->assertJsonPath('error.code', -32602);

        $badJson = $this->arguments('R-MCP-2026-005');
        $badJson['items'] = '{not json';
        $this->rpcTool($secret, 'manual_invoice_create', $badJson, 3)
            ->assertJsonPath('error.code', -32602);
    }

    public function test_oversized_document_is_a_tool_error_without_any_blob(): void
    {
        config()->set('mcp.document_max_bytes', 64);
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);

        $response = $this->rpcTool($secret, 'manual_invoice_create', $this->arguments('R-MCP-2026-006'))
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.isError', true)
            ->assertJsonPath('result.structuredContent.status', 'error');

        $this->assertStringContainsString('maximale Größe', (string) $response->json('result.structuredContent.error'));
        $this->assertNull($response->json('result.content.1'));
        $this->assertSame(0, InvoiceSnapshot::query()->count());
        $this->assertDatabaseHas('mcp_tool_calls', ['tool' => 'manual_invoice_create', 'status' => McpToolCall::STATUS_ERROR]);
    }

    public function test_audit_and_logs_contain_no_pdf_bytes_or_customer_data(): void
    {
        $records = new TestHandler;
        Log::getLogger()->pushHandler($records);

        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);
        $response = $this->rpcTool($secret, 'manual_invoice_create', $this->arguments('R-MCP-2026-007'));
        $blob = (string) $response->json('result.content.1.resource.blob');

        $audit = array_values(array_filter(
            $records->getRecords(),
            static fn ($record): bool => $record->message === 'mcp.tool_call',
        ));
        $this->assertNotEmpty($audit);
        $this->assertSame([], $audit[0]->context['argument_keys']);
        $dump = json_encode($audit, JSON_UNESCAPED_UNICODE);
        $this->assertIsString($dump);
        $this->assertStringNotContainsString(self::CUSTOMER, $dump);
        $this->assertStringNotContainsString(self::EMAIL, $dump);
        $this->assertStringNotContainsString(substr($blob, 0, 64), $dump);

        $this->assertDatabaseHas('mcp_tool_calls', [
            'tool' => 'manual_invoice_create',
            'permission' => self::PERMISSION,
            'status' => McpToolCall::STATUS_OK,
        ]);
    }

    public function test_tools_list_advertises_both_tools_with_explicit_annotations(): void
    {
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [self::PERMISSION]);

        $tools = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools');
        $this->assertIsArray($tools);

        $byName = array_column($tools, null, 'name');
        foreach (['manual_invoice_create', 'manual_offer_create'] as $tool) {
            $this->assertArrayHasKey($tool, $byName);
            $this->assertSame([
                'readOnlyHint' => false, 'destructiveHint' => false, 'openWorldHint' => false,
            ], $byName[$tool]['annotations']);
            foreach (['invoice_number', 'date', 'due_date', 'items'] as $required) {
                $this->assertContains($required, $byName[$tool]['inputSchema']['required']);
            }
            $this->assertArrayNotHasKey('type', $byName[$tool]['inputSchema']['properties']);
        }
    }
}
