<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\UserRole;
use App\Models\Customer;
use App\Models\McpAccessToken;
use App\Models\Role;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\ModelFileStore;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\TestCase;

/**
 * Wave 5: binary results up to the inline limit are embedded as a base64 MCP
 * resource; larger results become a short-lived, one-time signed URL. The URL
 * re-checks token, brand and live capability on every use and never contains
 * the MCP secret or the file bytes.
 */
final class McpFileTransportTest extends TestCase
{
    use RefreshDatabase;

    private const BYTES = 'MCP-FILE-TRANSPORT-TEST-BYTES';

    private const PATH = 'customers/rp/identity/mcp-file-test.pdf';

    protected function setUp(): void
    {
        parent::setUp();
        config()->set([
            'scout.driver' => 'collection',
            'mail.default' => 'array',
            'file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32)),
        ]);
        FileEncrypter::clearResolvedInstances();
        Storage::fake('local');
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        Mail::fake();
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
        return app(McpAccessTokenService::class)->issue('Dateitransport', null, $scopes, $user);
    }

    private function customer(): Customer
    {
        app(ModelFileStore::class)->putEncrypted(self::PATH, self::BYTES);

        return Customer::factory()->create([
            'brand' => 'rp',
            'is_model' => false,
            'name' => 'MCP Datei Kunde',
            'identity_document_path' => self::PATH,
        ]);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    public function test_a_small_binary_result_is_embedded_as_a_base64_resource(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.download']);
        $customer = $this->customer();

        $response = $this->rpcTool($secret, 'customer.identity_document_download', ['id' => $customer->id]);

        $response
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.filename', 'ausweis.pdf')
            ->assertJsonPath('result.structuredContent.mimeType', 'application/pdf')
            ->assertJsonPath('result.structuredContent.file_content_index', 1);

        $blob = (string) $response->json('result.content.1.resource.blob');
        $this->assertSame(self::BYTES, base64_decode($blob, true));
        $this->assertStringNotContainsString(self::BYTES, (string) $response->getContent());
        $this->assertStringNotContainsString($secret, (string) $response->getContent());

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }

    public function test_a_large_binary_result_becomes_a_one_time_signed_url(): void
    {
        config()->set('mcp.file_base64_max_bytes', 4);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.download']);
        $customer = $this->customer();

        $response = $this->rpcTool($secret, 'customer.identity_document_download', ['id' => $customer->id]);

        $response
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.transport', 'url');

        $url = (string) $response->json('result.structuredContent.file_url');
        $this->assertStringContainsString('/api/mcp/files/download', $url);
        $this->assertStringContainsString('signature=', $url);
        $this->assertStringNotContainsString($secret, $url);
        $this->assertStringNotContainsString(base64_encode(self::BYTES), $url);
        $this->assertNotNull($response->json('result.structuredContent.expires_at'));

        $download = $this->get($url);
        $download->assertOk();
        $this->assertSame(self::BYTES, $download->streamedContent());
        $this->assertSame('application/pdf', $download->headers->get('Content-Type'));

        // Exactly one use: the second fetch is rejected.
        $this->get($url)->assertStatus(410);
    }

    public function test_an_expired_signed_url_is_rejected(): void
    {
        config()->set(['mcp.file_base64_max_bytes' => 4, 'mcp.file_url_ttl_seconds' => 60]);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.download']);
        $customer = $this->customer();

        $url = (string) $this->rpcTool($secret, 'customer.identity_document_download', ['id' => $customer->id])
            ->json('result.structuredContent.file_url');
        $this->assertNotSame('', $url);

        $this->travel(2)->minutes();
        $this->get($url)->assertStatus(403);
    }

    public function test_a_revoked_token_cannot_use_a_minted_url(): void
    {
        config()->set('mcp.file_base64_max_bytes', 4);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['customer.download']);
        $customer = $this->customer();

        $url = (string) $this->rpcTool($secret, 'customer.identity_document_download', ['id' => $customer->id])
            ->json('result.structuredContent.file_url');
        $this->assertNotSame('', $url);

        $token->forceFill(['revoked_at' => now()])->save();

        $this->get($url)->assertStatus(410);
    }

    public function test_a_user_without_the_live_capability_cannot_use_a_minted_url(): void
    {
        config()->set('mcp.file_base64_max_bytes', 4);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.download']);
        $customer = $this->customer();

        $url = (string) $this->rpcTool($secret, 'customer.identity_document_download', ['id' => $customer->id])
            ->json('result.structuredContent.file_url');
        $this->assertNotSame('', $url);

        $owner->roles()->detach();

        $this->get($url)->assertStatus(410);
    }

    public function test_all_wave_five_download_tools_are_registered_and_mail_free(): void
    {
        $tools = [
            'photo.download', 'gallery.download_zip', 'contract.download',
            'order.invoice', 'order.download_zip', 'model.photo_download',
            'model.age_proof_download', 'customer.identity_document_download',
            'ea.document.download', 'ea.document.signed_download', 'ea.document.preview',
        ];

        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['photo.read', 'gallery.download', 'contract.download', 'order.download', 'model.download', 'customer.download', 'ea.document.read']);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        foreach ($tools as $tool) {
            $this->assertContains($tool, $names);
        }

        Mail::assertNothingSent();
        Mail::assertNothingQueued();
    }
}
