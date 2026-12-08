<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Gallery;
use App\Models\Role;
use App\Models\User;
use App\Services\ManualInvoiceService;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Testing\TestResponse;
use Symfony\Component\HtmlSanitizer\HtmlSanitizer;
use Tests\TestCase;

/**
 * Regression coverage for catalog/handler coherence: a tool advertised in
 * `tools/list` must be callable with the arguments its request validate()s.
 */
final class McpToolCatalogCoherenceTest extends TestCase
{
    use RefreshDatabase;

    private const BRAND = 'rp';

    private const BLOCKED_IP = '192.0.2.10';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        app(McpBruteForceGuard::class)->clear(self::BLOCKED_IP);
    }

    private function userWithRole(UserRole $role): User
    {
        $user = User::factory()->create(['brand' => self::BRAND]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param list<string> $scopes */
    private function secretFor(UserRole $role, array $scopes): string
    {
        [, $secret] = app(McpAccessTokenService::class)->issue(
            'Testzugang', null, $scopes, $this->userWithRole($role),
        );

        return $secret;
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    private function assertSuccess(TestResponse $response): void
    {
        $response->assertJsonMissingPath('error')
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.status', 'ok');
    }

    /**
     * @return array<string, array{0: string, 1: array<string, mixed>, 2: list<string>}>
     */
    private function coherentTools(): array
    {
        $gallery = Gallery::factory()->create(['brand' => self::BRAND, 'type' => 'delivery']);
        $client = User::factory()->create(['brand' => self::BRAND]);

        return [
            'gallery.sync_access' => [
                'gallery.update',
                ['id' => (string) $gallery->id, 'user_id' => (string) $client->id, 'action' => 'attach'],
                ['id', 'user_id', 'action'],
            ],
            'ea.invoice_preparation.next_number' => [
                'ea.invoice_preparation.read',
                ['year' => 2026],
                ['year'],
            ],
            'ea.month.get' => [
                'ea.entry.read',
                ['month' => 1],
                ['month'],
            ],
            'ea.export.month' => [
                'ea.export.read',
                ['year' => 2026, 'month' => 1, 'scope' => 'all'],
                ['year', 'month', 'scope'],
            ],
        ];
    }

    public function test_gallery_and_read_repaired_tools_are_callable_with_their_minimal_arguments(): void
    {
        $id = 0;
        foreach ($this->coherentTools() as $tool => [$scope, $arguments]) {
            $role = str_starts_with($tool, 'gallery.') ? UserRole::ADMIN : UserRole::ACCOUNTING;
            $this->assertSuccess($this->rpcTool($this->secretFor($role, [$scope]), $tool, $arguments, ++$id));
        }
    }

    /**
     * The export handler returns a streamed ZIP with no retrievable body;
     * the dispatcher must not turn that into a tool error.
     */
    public function test_export_month_is_callable_with_its_minimal_arguments(): void
    {
        [$scope, $arguments] = $this->coherentTools()['ea.export.month'];
        $response = $this->rpcTool(
            $this->secretFor(UserRole::ACCOUNTING, [$scope]), 'ea.export.month', $arguments,
        );
        $this->assertNotSame(true, $response->json('result.isError'));
        $this->assertSuccess($response);
    }

    public function test_omitting_a_required_argument_is_invalid_params_not_an_unknown_tool(): void
    {
        $id = 0;
        foreach ($this->coherentTools() as $tool => [$scope, $arguments, $required]) {
            $secret = $this->secretFor(
                str_starts_with($tool, 'gallery.') ? UserRole::ADMIN : UserRole::ACCOUNTING,
                [$scope],
            );
            foreach ($required as $key) {
                $partial = $arguments;
                unset($partial[$key]);
                $this->rpcTool($secret, $tool, $partial, ++$id)
                    ->assertJsonPath('error.code', -32602);
            }
        }
    }

    public function test_tools_list_advertises_exactly_the_accepted_argument_names(): void
    {
        $scopes = ['gallery.update', 'ea.invoice_preparation.read', 'ea.entry.read', 'ea.export.read'];
        $secret = $this->secretFor(UserRole::SUPER_ADMIN, $scopes);

        $response = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk();
        $tools = $response->json('result.tools');
        $this->assertIsArray($tools);
        $byName = array_column($tools, null, 'name');

        $expected = [
            'gallery.sync_access' => ['action', 'id', 'user_id'],
            'ea.invoice_preparation.next_number' => ['year'],
            'ea.month.get' => ['month', 'year'],
            'ea.export.month' => ['month', 'scope', 'year'],
        ];
        foreach ($expected as $tool => $names) {
            $this->assertArrayHasKey($tool, $byName);
            $properties = $byName[$tool]['inputSchema']['properties'];
            $this->assertIsArray($properties);
            $actual = array_keys($properties);
            sort($actual);
            $this->assertSame($names, $actual, $tool.' must not drift from its handler mapping.');
        }
        // JSON Schema requires an object; the decoded array alone cannot prove
        // that the wire form is not a list.
        $this->assertStringContainsString('"properties":{', $response->getContent());
    }

    public function test_malicious_terms_html_is_sanitized_before_it_reaches_the_pdf(): void
    {
        $secret = $this->secretFor(UserRole::SUPER_ADMIN, ['invoice.manual_create']);
        $payload = '<script>alert(1)</script><img src="file:///etc/passwd" onerror="alert(1)">'
            .'<p>Erlaubter Absatz</p>';

        $arguments = [
            'invoice_number' => 'R-MCP-SANITIZER-001',
            'date' => '2026-04-14',
            'due_date' => 'Zahlbar sofort.',
            'terms_html' => $payload,
            'items' => [
                ['type' => 'item', 'description' => 'Beratung', 'price' => 5000, 'qty' => 1],
            ],
        ];

        $response = $this->rpcTool($secret, 'manual_invoice_create', $arguments);
        $this->assertSuccess($response);

        // PDF streams are compressed, so raw-byte absence alone would be weak
        // evidence. Assert the service output that feeds the PDF is sanitized:
        // only the whitelisted <p> survives, both dangerous elements and the
        // file:// URL are removed.
        $pdf = base64_decode((string) $response->json('result.content.1.resource.blob'), true);
        $this->assertIsString($pdf);
        $this->assertStringStartsWith('%PDF-', $pdf);
        $this->assertStringNotContainsString($payload, $pdf);

        $details = app(ManualInvoiceService::class)->prepareCustomerDetails(
            $arguments, app(HtmlSanitizer::class),
        );
        $clean = (string) $details['custom_html_terms'];
        $this->assertStringContainsString('<p>Erlaubter Absatz</p>', $clean);
        $this->assertStringNotContainsString('<script', $clean);
        $this->assertStringNotContainsString('<img', $clean);
        $this->assertStringNotContainsString('file://', $clean);
        $this->assertStringNotContainsString('alert(1)', $clean);
    }

    public function test_an_ip_already_blocked_by_fail2ban_denies_a_valid_secret_uniformly(): void
    {
        $user = $this->userWithRole(UserRole::CLIENT);
        [, $valid] = app(McpAccessTokenService::class)->issue('Testzugang', null, ['search.read'], $user);
        $request = static fn (int $id): array => [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'initialize',
        ];

        // The tenth counted failure is the one that blocks (maxretry=10), so
        // the first nine guesses answer 401 and the tenth already answers 429.
        $this->withServerVariables(['REMOTE_ADDR' => self::BLOCKED_IP]);
        for ($i = 0; $i < 11; $i++) {
            $this->postJson('/api/mcp/'.$valid.str_repeat('x', $i + 1), $request($i))
                ->assertStatus($i >= 9 ? 429 : 401);
        }

        $expectedRetryAfter = (string) max(1, (int) config('mcp.brute_force_block_seconds', 900));
        $invalid = $this->postJson('/api/mcp/'.$valid.'x', $request(11))
            ->assertStatus(429)
            ->assertHeader('Retry-After', $expectedRetryAfter);
        $blocked = $this->postJson('/api/mcp/'.$valid, $request(12))
            ->assertStatus(429)
            ->assertHeader('Retry-After', $expectedRetryAfter);

        $this->assertSame($invalid->getContent(), $blocked->getContent());
    }
}
