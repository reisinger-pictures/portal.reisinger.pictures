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
use App\Services\Mcp\McpFileTransferService;
use App\Services\Mcp\McpToolRegistry;
use App\Services\ModelFileStore;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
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

    private const PDF_BYTES = "%PDF-1.4\nMCP\n%%EOF";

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

    /** Fresh super-admin secret carrying exactly the tool's registry permission (#399/R12). */
    private function secretForTool(string $tool): string
    {
        $definition = app(McpToolRegistry::class)->resolve($tool);
        $this->assertNotNull($definition, $tool.' is not registered.');
        [, $secret] = $this->issue($this->userWithRole(UserRole::SUPER_ADMIN), [(string) $definition['permission']]);

        return $secret;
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
        $this->assertPrivateNoStore($download);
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

    /** @param array<string, UploadedFile> $files */
    private function uploadFile(string $url, array $files): TestResponse
    {
        // Laravel's test client defaults a POST body to form-urlencoded even
        // when it extracts files; a real client sends multipart.
        return $this->withHeaders(['Content-Type' => 'multipart/form-data'])->post($url, $files);
    }

    public function test_an_inline_base64_upload_reaches_the_portal_route(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);

        $response = $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'content_base64' => base64_encode(self::PDF_BYTES),
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
        ]);

        $response
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.status', 'ok');

        $path = (string) $customer->fresh()->identity_document_path;
        $this->assertNotSame('', $path);
        $this->assertSame(self::PDF_BYTES, app(ModelFileStore::class)->getDecrypted($path));
    }

    public function test_a_large_upload_uses_a_one_time_signed_url(): void
    {
        config()->set('mcp.file_base64_max_bytes', 4);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);

        $response = $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::PDF_BYTES),
        ]);

        $response
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.transport', 'upload_url')
            ->assertJsonPath('result.structuredContent.field', 'document');

        $url = (string) $response->json('result.structuredContent.upload_url');
        $this->assertStringContainsString('/api/mcp/files/upload', $url);
        $this->assertStringNotContainsString($secret, $url);
        $this->assertStringNotContainsString(base64_encode(self::PDF_BYTES), $url);
        $this->assertStringNotContainsString(self::PDF_BYTES, $url);

        $upload = $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', self::PDF_BYTES),
        ]);
        $upload->assertOk();
        $this->assertPrivateNoStore($upload);

        $path = (string) $customer->fresh()->identity_document_path;
        $this->assertNotSame('', $path);
        $this->assertTrue(Storage::disk('local')->exists($path));

        // Exactly one use: the second POST is rejected.
        $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', self::PDF_BYTES),
        ])->assertStatus(410);
    }

    public function test_a_small_upload_without_content_is_invalid_params(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);

        $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
        ])->assertJsonPath('error.code', -32602);
    }

    /** #399/R12: size messages name the actual size and the effective limit. */
    public function test_the_upload_limit_message_names_the_effective_limit_in_german(): void
    {
        $this->assertSame('50,00 MiB', McpFileTransferService::formatBytes(50 * 1024 * 1024));
        $this->assertSame('10,0 KiB', McpFileTransferService::formatBytes(10 * 1024));
        $this->assertSame('8 Byte', McpFileTransferService::formatBytes(8));

        config()->set('mcp.file_upload_max_bytes', 10 * 1024);
        $this->assertStringContainsString(
            'größer als das Limit von 10,0 KiB pro Upload',
            app(McpFileTransferService::class)->uploadTooLargeMessage(20 * 1024),
        );

        // #399/R12: the central endpoint map mirrors the portal validations;
        // tools without a clear portal limit stay transport-only (null).
        $transfers = app(McpFileTransferService::class);
        $this->assertSame(2 * 1024 * 1024, $transfers->endpointMaxBytes('ea.entry.import'));
        $this->assertSame(20 * 1024 * 1024, $transfers->endpointMaxBytes('photo.upload'));
        $this->assertSame(10 * 1024 * 1024, $transfers->endpointMaxBytes('ea.document.create'));
        $this->assertNull($transfers->endpointMaxBytes('ea.document.ocr'));
    }

    /** #399/R12: a declared size above the transport limit never mints a URL. */
    public function test_a_declared_size_above_the_upload_limit_is_invalid_params_with_the_limit_named(): void
    {
        config()->set(['mcp.file_base64_max_bytes' => 4, 'mcp.file_upload_max_bytes' => 100]);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);
        $originalPath = $customer->identity_document_path;

        $response = $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 101,
        ]);

        $response->assertJsonPath('error.code', -32602);
        $this->assertStringContainsString(
            'größer als das Limit von 100 Byte pro Upload',
            (string) $response->json('error.data.message'),
        );
        $this->assertSame($originalPath, $customer->fresh()->identity_document_path);
    }

    /** #399/R12: an oversized actual upload names the limit and does not burn the one-time link. */
    public function test_an_actual_upload_above_the_limit_names_it_and_keeps_the_link_usable(): void
    {
        $limit = strlen(self::PDF_BYTES);
        config()->set(['mcp.file_base64_max_bytes' => 4, 'mcp.file_upload_max_bytes' => $limit]);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);
        $originalPath = $customer->identity_document_path;

        $url = (string) $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => $limit,
        ])->json('result.structuredContent.upload_url');
        $this->assertNotSame('', $url);

        $tooLarge = $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', self::PDF_BYTES.'x'),
        ]);
        $tooLarge->assertStatus(422);
        $this->assertStringContainsString(
            'größer als das Limit von '.$limit.' Byte pro Upload',
            (string) $tooLarge->json('error'),
        );
        $this->assertSame($originalPath, $customer->fresh()->identity_document_path);

        // The link was checked before consumption, so the retry still works.
        $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', self::PDF_BYTES),
        ])->assertOk();

        $path = (string) $customer->fresh()->identity_document_path;
        $this->assertNotSame('', $path);
        $this->assertSame(self::PDF_BYTES, app(ModelFileStore::class)->getDecrypted($path));
    }

    /** #399/R12 fail-fast: declared sizes above the central endpoint limits never mint a URL. */
    public function test_declared_sizes_above_the_central_endpoint_limits_are_rejected_before_minting(): void
    {
        $cases = [
            'ea.entry.import' => [
                ['filename' => 'import.csv', 'mime_type' => 'text/csv', 'size_bytes' => 3 * 1024 * 1024],
                'größer als das Limit von 2,00 MiB pro Upload',
            ],
            'ea.document.create' => [
                ['month' => 5, 'receipt_no' => 'R-ENDER-1', 'filename' => 'beleg.pdf', 'mime_type' => 'application/pdf', 'size_bytes' => 11 * 1024 * 1024],
                'größer als das Limit von 10,00 MiB pro Upload',
            ],
            'photo.upload' => [
                ['gallery_id' => '1', 'lr_uuid' => '00000000-0000-4000-8000-000000000001', 'filename' => 'foto.jpg', 'mime_type' => 'image/jpeg', 'size_bytes' => 21 * 1024 * 1024],
                'größer als das Limit von 20,00 MiB pro Upload',
            ],
        ];

        foreach ($cases as $tool => [$arguments, $messagePart]) {
            $response = $this->rpcTool($this->secretForTool($tool), $tool, $arguments);

            $response->assertJsonPath('error.code', -32602)
                ->assertJsonMissingPath('result.structuredContent.upload_url');
            $this->assertStringContainsString(
                $messagePart,
                (string) $response->json('error.data.message'),
                $tool.' did not name its endpoint limit.',
            );
        }

        // Nothing reached a handler, so nothing was persisted or imported.
        $this->assertDatabaseCount('ea_entries', 0);
        $this->assertDatabaseCount('ea_documents', 0);
        $this->assertDatabaseCount('photos', 0);
    }

    /** #399/R12: a declared size within the 20 MiB photo endpoint (above the 10 MiB inline transport) still mints. */
    public function test_a_declared_size_within_the_photo_endpoint_limit_still_mints_an_upload_url(): void
    {
        $response = $this->rpcTool($this->secretForTool('photo.upload'), 'photo.upload', [
            'gallery_id' => '1',
            'lr_uuid' => '00000000-0000-4000-8000-000000000001',
            'filename' => 'foto.jpg',
            'mime_type' => 'image/jpeg',
            'size_bytes' => 11 * 1024 * 1024,
        ]);

        $response
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonPath('result.structuredContent.transport', 'upload_url')
            ->assertJsonPath('result.structuredContent.field', 'file');
        $this->assertStringContainsString('/api/mcp/files/upload', (string) $response->json('result.structuredContent.upload_url'));
        $this->assertDatabaseCount('photos', 0);
    }

    /** #399/R12: inline oversize against an endpoint below the inline transport names that endpoint, not a generic error. */
    public function test_an_inline_csv_above_the_endpoint_limit_names_it_instead_of_a_generic_error(): void
    {
        $response = $this->rpcTool($this->secretForTool('ea.entry.import'), 'ea.entry.import', [
            'content_base64' => base64_encode(str_repeat('x', 3 * 1024 * 1024)),
            'filename' => 'import.csv',
            'mime_type' => 'text/csv',
        ]);

        $response->assertJsonPath('error.code', -32602);
        $message = (string) $response->json('error.data.message');
        $this->assertStringContainsString('größer als das Limit von 2,00 MiB pro Upload', $message);
        $this->assertStringNotContainsString('Die Operation konnte nicht ausgeführt werden', $message);
        $this->assertDatabaseCount('ea_entries', 0);
    }

    /** #399/R12: an actual upload above the endpoint ceiling names it and does not burn the one-time link. */
    public function test_an_actual_upload_above_the_endpoint_limit_names_it_and_keeps_the_link_usable(): void
    {
        config()->set('mcp.file_base64_max_bytes', 4);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['customer.upload']);
        $customer = Customer::factory()->create(['brand' => 'rp', 'is_model' => false]);
        $originalPath = $customer->identity_document_path;

        $url = (string) $this->rpcTool($secret, 'customer.identity_document_upload', [
            'id' => $customer->id,
            'filename' => 'ausweis.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => strlen(self::PDF_BYTES),
        ])->json('result.structuredContent.upload_url');
        $this->assertNotSame('', $url);

        // 11 MiB passes the 50 MiB transport but not the 10 MiB identity endpoint.
        $tooLarge = $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', str_repeat('x', 11 * 1024 * 1024)),
        ]);
        $tooLarge->assertStatus(422);
        $this->assertStringContainsString(
            'größer als das Limit von 10,00 MiB pro Upload',
            (string) $tooLarge->json('error'),
        );
        $this->assertSame($originalPath, $customer->fresh()->identity_document_path);

        $this->uploadFile($url, [
            'document' => UploadedFile::fake()->createWithContent('ausweis.pdf', self::PDF_BYTES),
        ])->assertOk();

        $path = (string) $customer->fresh()->identity_document_path;
        $this->assertNotSame('', $path);
        $this->assertSame(self::PDF_BYTES, app(ModelFileStore::class)->getDecrypted($path));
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
