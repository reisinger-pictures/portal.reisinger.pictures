<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Role;
use App\Models\User;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Issue #509: token-scoped signer download plus brand isolation on the
 * management archive download.
 */
class ContractDownloadTest extends TestCase
{
    use RefreshDatabase;

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::set(Brand::B2B);
    }

    private function createSuperAdmin(): User
    {
        $user = User::factory()->create();
        $role = Role::firstOrCreate(['name' => 'super_admin']);
        $user->roles()->attach($role);

        return $user;
    }

    private function authHeaders(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    public function test_a_signer_downloads_their_own_pdf_after_signing(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);
        $signer = ContractSigner::factory()->signed()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'signed-download-token',
            'email' => 'signer@example.test',
        ]);

        // The public signer download must be recipient-scoped: the flag hides
        // co-signer rows, the parties block and the identity audit.
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(static fn (Contract $model, mixed $recipient = null, mixed $recipientAlias = null, bool $scopeSigners = false): bool => $model->is($contract)
                && $recipient instanceof ContractSigner
                && $recipient->is($signer)
                && $recipientAlias === null
                && $scopeSigners)
            ->andReturn('%PDF-1.4 signer-download');

        $response = $this->get('/api/contracts/sign/signed-download-token/download');

        $response->assertOk();
        $response->assertHeader('content-type', 'application/pdf');
        $this->assertStringContainsString('no-store', (string) $response->headers->get('cache-control'));
        $this->assertSame('%PDF-1.4 signer-download', $response->streamedContent());
    }

    public function test_download_before_the_own_signature_is_forbidden(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'unsigned-download-token',
            'status' => 'joined',
        ]);

        $this->mock(ContractPdfService::class)->shouldNotReceive('generate');

        $this->getJson('/api/contracts/sign/unsigned-download-token/download')
            ->assertStatus(403)
            ->assertJsonPath('error', 'Der Vertrag kann erst nach Ihrer Unterschrift oder nach Abschluss heruntergeladen werden.');
    }

    public function test_a_party_of_a_closed_contract_downloads_even_without_own_signature(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);
        $signer = ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'personal_token' => 'closed-download-token',
            'status' => 'invited',
        ]);

        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(static fn (Contract $model, mixed $recipient = null, mixed $recipientAlias = null, bool $scopeSigners = false): bool => $model->is($contract)
                && $recipient instanceof ContractSigner
                && $recipient->is($signer)
                && $scopeSigners)
            ->andReturn('%PDF-1.4 closed-download');

        $this->get('/api/contracts/sign/closed-download-token/download')
            ->assertOk()
            ->assertHeader('content-type', 'application/pdf');
    }

    public function test_a_foreign_personal_token_is_not_found_without_generating_a_pdf(): void
    {
        ContractSigner::factory()->create(['personal_token' => 'real-download-token']);

        $this->mock(ContractPdfService::class)->shouldNotReceive('generate');

        $this->getJson('/api/contracts/sign/foreign-download-token/download')
            ->assertStatus(404)
            ->assertJsonPath('error', 'Ungültiger persönlicher Link');
    }

    public function test_content_409_and_410_responses_report_whether_the_download_is_available(): void
    {
        $response = $this->getJson('/api/contracts/sign/unknown-content-token')->assertNotFound();
        $this->assertPrivateNoStore($response);

        $signedContract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);
        ContractSigner::factory()->signed()->create([
            'contract_id' => $signedContract->id,
            'personal_token' => 'signed-content-token',
        ]);

        $response = $this->getJson('/api/contracts/sign/signed-content-token')
            ->assertStatus(409)
            ->assertJsonPath('download_available', true);
        $this->assertPrivateNoStore($response);

        $closedContract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $closedContract->id,
            'personal_token' => 'closed-content-token',
            'status' => 'invited',
        ]);

        $response = $this->getJson('/api/contracts/sign/closed-content-token')
            ->assertStatus(410)
            ->assertJsonPath('download_available', true);
        $this->assertPrivateNoStore($response);

        $expiredContract = Contract::factory()->create([
            'status' => 'active',
            'brand' => Brand::B2B,
            'expires_at' => now()->subHour(),
            'items' => [],
            'discounts' => [],
        ]);
        ContractSigner::factory()->create([
            'contract_id' => $expiredContract->id,
            'personal_token' => 'expired-content-token',
            'status' => 'joined',
        ]);

        $response = $this->getJson('/api/contracts/sign/expired-content-token')
            ->assertStatus(410)
            ->assertJsonPath('download_available', false);
        $this->assertPrivateNoStore($response);
    }

    public function test_management_download_is_brand_isolated_and_still_works_for_the_own_brand(): void
    {
        $user = $this->createSuperAdmin();
        $headers = $this->authHeaders($user);

        $foreign = Contract::factory()->create([
            'status' => 'closed',
            'brand' => 'test-brand',
            'items' => [],
            'discounts' => [],
        ]);
        $own = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);

        // Register the mock before the first management request: the router
        // keeps the controller instance of the first request for later
        // requests in the same test, so a mock bound afterwards never reaches
        // the controller.
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(static fn (Contract $model): bool => $model->is($own))
            ->andReturn('%PDF-1.4 management-download');

        $this->withHeaders($headers)
            ->getJson("/api/management/contracts/{$foreign->id}/download")
            ->assertStatus(403)
            ->assertJsonPath('error', 'Forbidden (Brand Isolation)');

        $response = $this->withHeaders($headers)
            ->get("/api/management/contracts/{$own->id}/download")
            ->assertOk()
            ->assertHeader('content-type', 'application/pdf');
        $this->assertPrivateNoStore($response);
    }

    public function test_management_download_generates_under_the_contract_brand_and_restores_it(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);

        $seenBrand = null;
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(function (Contract $model) use ($contract, &$seenBrand): bool {
                $seenBrand = BrandRegistry::currentIdOrNull();
                // Simulate a generator that leaves the global brand changed:
                // the controller must restore the previous context afterwards.
                BrandRegistry::set(null);

                return $model->is($contract);
            })
            ->andReturn('%PDF-1.4 management-download');

        $response = $this->withHeaders($this->authHeaders($user))
            ->get("/api/management/contracts/{$contract->id}/download")
            ->assertOk();
        $this->assertPrivateNoStore($response);

        $this->assertSame('rp', $seenBrand);
        $this->assertSame('rp', BrandRegistry::currentIdOrNull(), 'The request brand context must be restored after generation.');
    }

    public function test_management_download_restores_the_brand_when_generation_throws(): void
    {
        $user = $this->createSuperAdmin();
        $contract = Contract::factory()->create([
            'status' => 'closed',
            'brand' => Brand::B2B,
            'items' => [],
            'discounts' => [],
        ]);

        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(function (Contract $model) use ($contract): bool {
                // Simulate a generator that leaves the global brand changed
                // before failing; the controller's finally must restore it.
                BrandRegistry::set(null);

                return $model->is($contract);
            })
            ->andThrow(new \RuntimeException('simulated pdf failure'));

        $this->withoutExceptionHandling();
        try {
            $this->withHeaders($this->authHeaders($user))
                ->get("/api/management/contracts/{$contract->id}/download");
            $this->fail('Expected the simulated PDF failure.');
        } catch (\RuntimeException $exception) {
            $this->assertSame('simulated pdf failure', $exception->getMessage());
        } finally {
            $this->withExceptionHandling();
        }

        $this->assertSame('rp', BrandRegistry::currentIdOrNull(), 'The brand context must be restored even when generation throws.');
    }
}
