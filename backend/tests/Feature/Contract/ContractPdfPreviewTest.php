<?php

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Models\Contract;
use App\Models\ContractAuditLog;
use App\Models\ContractNumberSequence;
use App\Models\ContractSigner;
use App\Models\InvoiceSnapshot;
use App\Models\Order;
use App\Models\Role;
use App\Models\User;
use App\Services\ContractPdfService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * Side-effect-free inline PDF preview for management contracts.
 */
class ContractPdfPreviewTest extends TestCase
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
        $user->roles()->attach(Role::firstOrCreate(['name' => 'super_admin']));

        return $user;
    }

    /**
     * @return array<string, string>
     */
    private function authHeaders(User $user): array
    {
        $token = AuthTokenFactory::forUser($user);

        return ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];
    }

    private function createContract(string $status, string $termsText, string|Brand $brand = Brand::B2B): Contract
    {
        $contract = Contract::factory()->create([
            'status' => $status,
            'brand' => $brand,
            'terms_html' => '<p>'.$termsText.'</p>',
            'billing_details' => [
                'name' => 'Vorschau Kunde',
                'email' => 'vorschau@example.test',
            ],
            'items' => [],
            'discounts' => [],
            'contract_number' => null,
            'content_version' => 3,
        ]);

        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Vorschau Kunde',
            'email' => 'unterzeichner@example.test',
            'party_kind' => 'customer',
            'roles' => ['Kunde'],
            'status' => $status === 'closed' ? 'signed' : 'joined',
            'company' => 'Vorschau GmbH',
            'street' => 'Vorschau Straße 5',
            'zip' => '1010',
            'city' => 'Wien',
            'country' => 'Österreich',
            'uid' => 'ATU12345678',
        ]);

        ContractSigner::factory()->create([
            'contract_id' => $contract->id,
            'name' => 'Vorschau Fotograf',
            'email' => 'fotograf-privat@example.test',
            'party_kind' => 'photographer',
            'roles' => ['Fotograf'],
            'status' => 'joined',
        ]);

        return $contract;
    }

    /**
     * @return array<string, int|string|null>
     */
    private function stateSnapshot(Contract $contract): array
    {
        $fresh = $contract->fresh();

        return [
            'status' => $fresh->status,
            'contract_number' => $fresh->contract_number,
            'content_version' => $fresh->content_version,
            'audit_logs' => ContractAuditLog::count(),
            'contract_number_sequences' => ContractNumberSequence::count(),
            'orders' => Order::count(),
            'invoice_snapshots' => InvoiceSnapshot::count(),
            'jobs' => DB::table('jobs')->count(),
        ];
    }

    #[DataProvider('previewableStatuses')]
    public function test_preview_returns_an_inline_pdf_for_draft_active_and_closed_without_side_effects(string $status): void
    {
        $user = $this->createSuperAdmin();
        $contract = $this->createContract($status, 'Vorschau-Klausel-42');
        Mail::fake();
        $before = $this->stateSnapshot($contract);

        $response = $this->withHeaders($this->authHeaders($user))
            ->get("/api/management/contracts/{$contract->id}/preview-pdf");

        $response->assertOk()
            ->assertHeader('Content-Type', 'application/pdf');

        $disposition = (string) $response->headers->get('content-disposition');
        $this->assertStringContainsString('inline', $disposition);
        $this->assertStringContainsString('Vorschau-Vertrag_'.$contract->id.'.pdf', $disposition);
        $this->assertPrivateNoStore($response);

        $pdf = $response->streamedContent();
        $this->assertStringStartsWith('%PDF-', $pdf);
        $text = $this->pdfText($pdf);
        $this->assertStringContainsString('Vorschau-Klausel-42', $text);
        $this->assertStringContainsString('Vertragsparteien', $text);
        $this->assertStringContainsString('Fotograf', $text);
        $this->assertStringContainsString('Vorschau Fotograf', $text);
        $this->assertStringContainsString('Kunde', $text);
        $this->assertStringContainsString('Vorschau GmbH', $text);
        $this->assertStringContainsString('Vorschau Straße 5', $text);
        $this->assertSame(1, substr_count($text, 'Vorschau Straße 5'));
        $this->assertStringNotContainsString('fotograf-privat@example.test', $text);

        $this->assertSame($before, $this->stateSnapshot($contract));
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    /**
     * @return array<int, array{string}>
     */
    public static function previewableStatuses(): array
    {
        return [['draft'], ['active'], ['closed']];
    }

    public function test_zero_euro_draft_hides_compensation_and_empty_signatures(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'terms_html' => '<p>TFP-Vereinbarung</p>',
            'billing_details' => ['name' => 'Vorschau Kunde'],
            'items' => [],
            'discounts' => [],
        ]);

        $text = $this->previewPdfText($contract);

        $this->assertStringContainsString('Vertragstext', $text);
        $this->assertStringContainsString('TFP-Vereinbarung', $text);
        $this->assertStringNotContainsString('Leistungen und Vergütung', $text);
        $this->assertStringNotContainsString('Gesamtbetrag', $text);
        $this->assertStringNotContainsString('0,00', $text);
        $this->assertStringNotContainsString('Unterschriften', $text);
        $this->assertStringNotContainsString('Keine Unterschriften vorhanden.', $text);
        $this->assertStringNotContainsString('Vertragsparteien', $text);
        $this->assertStringContainsString('Vorschau Kunde', $text);
        $this->assertStringContainsString('Vertragspartner', $text);
    }

    public function test_priced_contract_renders_compensation_section_and_total(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'terms_html' => '<p>Honorarvereinbarung</p>',
            'items' => [
                ['type' => 'item', 'description' => 'Shooting-Paket', 'qty' => 1, 'price' => 1000],
            ],
            'discounts' => [],
        ]);

        $text = $this->previewPdfText($contract);

        $this->assertStringContainsString('Leistungen und Vergütung', $text);
        $this->assertStringContainsString('Shooting-Paket', $text);
        $this->assertStringContainsString('Gesamtbetrag', $text);
        $this->assertStringContainsString('10,00 €', $text);
    }

    public function test_frozen_withdrawal_instruction_renders_as_its_own_section(): void
    {
        $contract = Contract::factory()->create([
            'status' => 'draft',
            'brand' => Brand::B2B,
            'terms_html' => '<p>Vertragsinhalt</p>',
            'items' => [],
            'discounts' => [],
            'legal_classification' => 'consumer_distance',
            'withdrawal_instruction_text' => 'Widerrufsbelehrung Mustertext',
            'withdrawal_model_form_text' => 'Muster-Widerrufsformular Text',
        ]);

        $text = $this->previewPdfText($contract);

        $this->assertStringContainsString('Widerrufsbelehrung', $text);
        $this->assertStringContainsString('Widerrufsbelehrung Mustertext', $text);
        $this->assertStringContainsString('Muster-Widerrufsformular', $text);
        $this->assertStringContainsString('Muster-Widerrufsformular Text', $text);
    }

    public function test_draft_with_only_unsigned_signers_hides_signatures(): void
    {
        $text = $this->previewPdfText($this->createContract('draft', 'Entwurfs-Klausel'));

        $this->assertStringNotContainsString('Unterschriften', $text);
        $this->assertStringNotContainsString('Vorschau Unterzeichner', $text);
    }

    public function test_closed_signed_contract_shows_signatures(): void
    {
        $text = $this->previewPdfText($this->createContract('closed', 'Abschluss-Klausel'));

        $this->assertStringContainsString('Unterschriften', $text);
        $this->assertStringContainsString('Vorschau Kunde', $text);
        $this->assertStringContainsString('Vertragsparteien', $text);
        $this->assertStringContainsString('Vorschau Fotograf', $text);
    }

    public function test_preview_uses_the_legacy_billing_header_only_when_there_are_no_signer_rows(): void
    {
        $contract = Contract::factory()->draft()->create([
            'brand' => Brand::B2B,
            'billing_details' => [
                'name' => 'Historischer Kunde',
                'company' => 'Historische GmbH',
                'street' => 'Altstraße 11',
            ],
        ]);

        $text = $this->previewPdfText($contract);

        $this->assertStringContainsString('Vertragspartner', $text);
        $this->assertStringContainsString('Historischer Kunde', $text);
        $this->assertStringContainsString('Historische GmbH', $text);
        $this->assertStringNotContainsString('Vertragsparteien', $text);
    }

    public function test_preview_is_brand_isolated_for_a_brand_bound_super_admin(): void
    {
        $user = $this->createSuperAdmin();
        $foreign = $this->createContract('draft', 'Fremde Klausel', 'test-brand');
        $own = $this->createContract('draft', 'Eigene Klausel', Brand::B2B);
        Mail::fake();
        $before = $this->stateSnapshot($foreign);

        $this->withHeaders($this->authHeaders($user))
            ->getJson("/api/management/contracts/{$foreign->id}/preview-pdf")
            ->assertStatus(403)
            ->assertJsonPath('error', 'Forbidden (Brand Isolation)');

        $response = $this->withHeaders($this->authHeaders($user))
            ->get("/api/management/contracts/{$own->id}/preview-pdf");

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');
        $this->assertPrivateNoStore($response);
        $this->assertStringContainsString('Eigene Klausel', $this->pdfText($response->streamedContent()));
        $this->assertSame($before, $this->stateSnapshot($foreign));
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_cancelled_contract_preview_is_forbidden(): void
    {
        $user = $this->createSuperAdmin();
        $contract = $this->createContract('cancelled', 'Keine Vorschau');
        Mail::fake();
        $before = $this->stateSnapshot($contract);

        $this->mock(ContractPdfService::class)->shouldNotReceive('generate');

        $this->withHeaders($this->authHeaders($user))
            ->getJson("/api/management/contracts/{$contract->id}/preview-pdf")
            ->assertStatus(403)
            ->assertJsonPath('message', 'Vorschau für diesen Vertragsstatus nicht verfügbar.');

        $this->assertSame($before, $this->stateSnapshot($contract));
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_unknown_contract_id_returns_404(): void
    {
        $user = $this->createSuperAdmin();

        $this->mock(ContractPdfService::class)->shouldNotReceive('generate');

        $this->withHeaders($this->authHeaders($user))
            ->getJson('/api/management/contracts/00000000-0000-0000-0000-000000000000/preview-pdf')
            ->assertStatus(404);
    }

    public function test_preview_pins_the_contract_brand_and_restores_the_previous_context(): void
    {
        $user = $this->createSuperAdmin();
        $contract = $this->createContract('draft', 'Marken-Klausel');

        $seenBrand = null;
        $this->mock(ContractPdfService::class)
            ->shouldReceive('generate')
            ->once()
            ->withArgs(function (Contract $model) use ($contract, &$seenBrand): bool {
                $seenBrand = BrandRegistry::currentIdOrNull();
                BrandRegistry::set(null);

                return $model->is($contract);
            })
            ->andReturn('%PDF-1.4 preview');

        $response = $this->withHeaders($this->authHeaders($user))
            ->get("/api/management/contracts/{$contract->id}/preview-pdf");

        $response->assertOk();
        $this->assertSame('%PDF-1.4 preview', $response->streamedContent());
        $this->assertSame('rp', $seenBrand);
        $this->assertSame('rp', BrandRegistry::currentIdOrNull());
    }

    private function previewPdfText(Contract $contract): string
    {
        $response = $this->withHeaders($this->authHeaders($this->createSuperAdmin()))
            ->get("/api/management/contracts/{$contract->id}/preview-pdf");

        $response->assertOk()->assertHeader('Content-Type', 'application/pdf');

        return $this->pdfText($response->streamedContent());
    }

    /**
     * Visible text of the DomPDF content stream: FlateDecode streams are
     * inflated using their declared `/Length` (a regex up to `\r\nendstream`
     * can truncate compressed binary data and trigger an intermittent
     * `gzuncompress(): data error`), Core fonts use CP1252 and text is emitted
     * as `[(...)] TJ`.
     */
    private function pdfText(string $pdf): string
    {
        $inflated = '';
        $offset = 0;
        $pattern = '/\/Filter\s*\/FlateDecode\b[^>]*\/Length\s+(\d+)\s*>>\s*stream\r?\n/s';

        while (preg_match($pattern, $pdf, $match, PREG_OFFSET_CAPTURE, $offset) === 1) {
            $length = (int) $match[1][0];
            $bodyStart = $match[0][1] + strlen($match[0][0]);
            $body = substr($pdf, $bodyStart, $length);
            $decompressed = @gzuncompress($body);

            $inflated .= substr($pdf, $offset, $match[0][1] - $offset)
                .$match[0][0]
                .($decompressed === false ? $body : $decompressed);
            $offset = $bodyStart + $length;
        }

        $decoded = (string) iconv('CP1252', 'UTF-8//IGNORE', $inflated.substr($pdf, $offset));

        $parts = [];
        if (preg_match_all('/\[([^\]]*)\]\s*TJ/', $decoded, $arrays) === 0) {
            return $decoded;
        }

        foreach ($arrays[1] as $array) {
            if (preg_match_all('/\(((?:\\\\.|[^\\\\()])*)\)/', $array, $strings) === 0) {
                continue;
            }

            foreach ($strings[1] as $string) {
                $parts[] = $this->unescapePdfString($string);
            }
        }

        return implode(' ', $parts);
    }

    private function unescapePdfString(string $value): string
    {
        return preg_replace_callback(
            '/\\\\([nrtbf()\\\\]|[0-7]{1,3})/',
            static function (array $match): string {
                $escape = $match[1];

                if (ctype_digit($escape)) {
                    return chr((int) octdec($escape));
                }

                return match ($escape) {
                    'n' => "\n",
                    'r' => "\r",
                    't' => "\t",
                    'b' => "\x08",
                    'f' => "\x0C",
                    '(' => '(',
                    ')' => ')',
                    '\\' => '\\',
                    default => $escape,
                };
            },
            $value
        ) ?? $value;
    }
}
