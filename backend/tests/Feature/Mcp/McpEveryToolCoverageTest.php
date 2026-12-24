<?php

declare(strict_types=1);

namespace Tests\Feature\Mcp;

use App\Enums\PhotoJobStatus;
use App\Enums\ProjectStatus;
use App\Enums\UserRole;
use App\Models\ActionDraft;
use App\Models\Contract;
use App\Models\ContractSigner;
use App\Models\Coupon;
use App\Models\Customer;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\Gallery;
use App\Models\GalleryGroup;
use App\Models\InvoiceSnapshot;
use App\Models\LightroomCatalog;
use App\Models\McpAccessToken;
use App\Models\Order;
use App\Models\Photo;
use App\Models\PhotoMetadataVersion;
use App\Models\Product;
use App\Models\Role;
use App\Models\Setting;
use App\Models\TextSnippet;
use App\Models\User;
use App\Models\WorkflowItem;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Services\Mcp\McpToolRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use Illuminate\Testing\TestResponse;
use PHPUnit\Framework\Attributes\DataProvider;
use ReflectionClass;
use RuntimeException;
use Tests\Support\McpDenialScaffold;
use Tests\TestCase;

/**
 * Every tool in the registry is exercised through the JSON-RPC surface: an
 * entitled owner sees it in `tools/list`, a direct call reaches the handler,
 * a user without the capability is denied at `tools/call`, and a missing
 * required argument is rejected as invalid params.
 *
 * The data provider reads the registry's own TOOLS constant, so a newly added
 * tool automatically gets all four checks. Only the *fixture arguments* are
 * special-cased below; unknown tools fall back to schema-derived values.
 */
final class McpEveryToolCoverageTest extends TestCase
{
    use McpDenialScaffold;
    use RefreshDatabase;

    /** @var array<string, mixed> */
    private array $fixtures = [];

    protected function setUp(): void
    {
        parent::setUp();
        // Focused MCP tests must not need Meilisearch or Mailpit.
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        app(McpBruteForceGuard::class)->clear('127.0.0.1');

        foreach (['bank_holder' => 'Test Holder', 'bank_iban' => 'AT123456789', 'bank_bic' => 'TESTAT11'] as $key => $value) {
            Setting::updateOrCreate(['key' => $key, 'brand' => 'rp'], ['value' => $value]);
        }
    }

    /** @return array<string, array{0: string, 1: string, 2: string}> */
    public static function toolCases(): array
    {
        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        if (! is_array($tools)) {
            throw new RuntimeException('McpToolRegistry::TOOLS is not an array.');
        }

        $cases = [];
        foreach ($tools as $permission => $definitions) {
            foreach ($definitions as $definition) {
                $cases[$definition['name']] = [
                    (string) $definition['name'], (string) $permission, (string) $definition['capability'],
                ];
            }
        }

        return $cases;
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
        return app(McpAccessTokenService::class)->issue('Testzugang', null, $scopes, $user);
    }

    /** @param array<string, mixed> $arguments */
    private function rpcTool(string $secret, string $tool, array $arguments, int $id = 1): TestResponse
    {
        return $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
            'params' => ['name' => $tool, 'arguments' => $arguments],
        ])->assertOk();
    }

    private function fixture(string $key, callable $factory): mixed
    {
        return $this->fixtures[$key] ??= $factory();
    }

    /** @return array<string, mixed> */
    private function entryPayload(): array
    {
        return [
            'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Software', 'category' => 'Software',
            'description' => 'MCP Buchung', 'business_share' => 100,
            'amount_cents' => 1000, 'receipt_no' => 'MCP-EVERY-1',
        ];
    }

    /** @return array<string, mixed> */
    private function actionDraftPayload(): array
    {
        return [
            'action' => 'quote', 'payload' => ['order_id' => 1], 'summary' => 'MCP Entwurf',
        ];
    }

    /** A real persisted draft so get/update/preview/delete use a valid UUID. */
    private function actionDraftFixture(User $owner): ActionDraft
    {
        return $this->fixture('action_draft', fn (): ActionDraft => ActionDraft::create([
            'brand' => 'rp',
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'mcp-order-1'],
            'status' => ActionDraft::STATUS_DRAFT,
            'summary' => 'MCP Entwurf',
            'created_by' => (string) $owner->getKey(),
        ]));
    }

    /** @return array<string, mixed> */
    private function arguments(string $tool, User $owner): array
    {
        $definition = app(McpToolRegistry::class)->resolve($tool);
        if ($definition === null) {
            throw new RuntimeException('Unknown MCP tool: '.$tool);
        }

        // Schema-derived defaults: a future tool is covered without editing this file.
        $arguments = [];
        foreach ($definition['required'] as $key) {
            $arguments[$key] = match ($definition['schema'][$key]) {
                'int' => 1,
                'bool' => true,
                'json' => '[]',
                default => 'test',
            };
        }
        foreach ($definition['required_any'] ?? [] as $group) {
            $key = (string) $group[0];
            $arguments[$key] ??= match ($definition['schema'][$key]) {
                'int' => 1,
                'bool' => true,
                'json' => '[]',
                default => 'test',
            };
        }

        $gallery = fn (): Gallery => $this->fixture(
            'gallery',
            fn (): Gallery => Gallery::factory()->create(['brand' => 'rp']),
        );
        $item = fn (string $track): WorkflowItem => $this->fixture(
            $track,
            fn (): WorkflowItem => WorkflowItem::factory()->create([
                'brand' => 'rp',
                'owner_id' => $owner->id,
                'project_status' => $track === 'project' ? ProjectStatus::ANFRAGE->value : null,
                'photo_status' => $track === 'photo' ? PhotoJobStatus::IMPORTIERT->value : null,
            ]),
        );

        switch ($tool) {
            case 'search.query':
                return ['q' => 'MCP'];
            case 'gallery.get':
                return ['slug' => $gallery()->slug];
            case 'gallery.rating_status':
            case 'gallery.export_ratings':
            case 'gallery.update':
                return ['id' => $gallery()->id];
            case 'notification.opt_in_set':
                return ['id' => $gallery()->id, 'wants_notifications' => true];
            case 'gallery.sync_access':
                return ['id' => $gallery()->id, 'user_id' => (string) $owner->id, 'action' => 'attach'];
            case 'gallery.sync_photographers':
                return ['id' => $gallery()->id, 'user_id' => (string) $owner->id, 'action' => 'attach'];
            case 'gallery_group.sync_photographers':
                return [
                    'id' => $this->fixture('group', fn (): GalleryGroup => GalleryGroup::factory()->create(['brand' => 'rp']))->id,
                    'user_id' => (string) $owner->id,
                    'action' => 'attach',
                ];
            case 'gallery.create':
                return ['name' => 'MCP Galerie', 'type' => 'delivery'];
            case 'gallery_group.create':
                return ['name' => 'MCP Gruppe'];
            case 'gallery_group.update':
                return [
                    'id' => $this->fixture('group', fn (): GalleryGroup => GalleryGroup::factory()->create(['brand' => 'rp']))->id,
                    'name' => 'MCP Gruppe',
                ];
            case 'photo.metadata_get':
            case 'photo.metadata_update':
                $photo = $this->fixture('photo', fn (): Photo => Photo::factory()->create([
                    'gallery_id' => $gallery()->id, 'user_id' => $owner->id,
                ]));

                return ['id' => $photo->id];
            case 'photo.metadata_revert':
                $photo = $this->fixture('photo', fn (): Photo => Photo::factory()->create([
                    'gallery_id' => $gallery()->id, 'user_id' => $owner->id,
                ]));
                $version = $this->fixture('version', fn (): PhotoMetadataVersion => PhotoMetadataVersion::create([
                    'photo_id' => $photo->id, 'user_id' => $owner->id, 'title' => 'Alte Version',
                ]));

                return ['id' => $photo->id, 'version_id' => $version->id];
            case 'photo.rate':
                $selection = $this->fixture('selection', fn (): Gallery => Gallery::factory()->create([
                    'brand' => 'rp', 'type' => 'selection', 'is_public' => false,
                ]));
                $owner->galleries()->attach($selection);
                $photo = $this->fixture('rate_photo', fn (): Photo => Photo::factory()->create(['gallery_id' => $selection->id]));

                return ['photoId' => $photo->id, 'rating' => 5];
            case 'contract.get':
            case 'contract.update_draft':
            case 'contract.draft.append':
            case 'contract.draft.patch':
                $contract = $this->fixture(
                    'contract',
                    fn (): Contract => Contract::factory()->draft()->create(['brand' => 'rp']),
                );
                if ($tool === 'contract.update_draft') {
                    return ['id' => $contract->id, 'title' => 'MCP Titel'];
                }
                if ($tool === 'contract.draft.append') {
                    return ['id' => $contract->id, 'blocks' => [['kind' => 'html', 'html' => '<p>MCP Anhang</p>']]];
                }
                if ($tool === 'contract.draft.patch') {
                    return ['id' => $contract->id, 'operations' => [['op' => 'append_html', 'html' => '<p>MCP Patch</p>']]];
                }

                return ['id' => $contract->id];
            case 'contract.create_draft':
                return ['available_roles' => ['Kunde'], 'title' => 'MCP Neuer Titel'];
            case 'contract.templates.list':
            case 'text_snippet.list':
                return [];
            case 'text_snippet.get':
                return ['id' => $this->fixture(
                    'snippet',
                    fn (): TextSnippet => TextSnippet::factory()->create(['brand' => 'rp']),
                )->id];
            case 'ea.invoice_preparation.next_number':
                return ['year' => 2026];
            case 'ea.invoice_preparation.create':
                return ['year' => 2026, 'month' => 5, 'day' => 5, 'amount_cents' => 1000];
            case 'ea.invoice_preparation.mark_paid':
                return [
                    'id' => $this->fixture('preparation', fn (): EaInvoicePreparation => EaInvoicePreparation::create([
                        'brand' => 'rp', 'invoice_number' => 'MCP-EVERY-1', 'year' => 2026,
                        'month' => 5, 'day' => 5, 'amount_cents' => 1000,
                    ]))->id,
                    'paid_date' => '2026-05-05',
                ];
            case 'ea.invoice_preparation.delete':
                return ['id' => $this->fixture('preparation', fn (): EaInvoicePreparation => EaInvoicePreparation::create([
                    'brand' => 'rp', 'invoice_number' => 'MCP-EVERY-1', 'year' => 2026,
                    'month' => 5, 'day' => 5, 'amount_cents' => 1000,
                ]))->id];
            case 'ea.entry.create':
                return $this->entryPayload();
            case 'ea.entry.update':
                return ['id' => $this->fixture('entry', fn (): EaEntry => EaEntry::create(
                    ['brand' => 'rp', 'business_amount_cents' => 1000] + $this->entryPayload(),
                ))->id] + $this->entryPayload();
            case 'ea.entry.delete':
                return ['id' => $this->fixture('entry', fn (): EaEntry => EaEntry::create(
                    ['brand' => 'rp', 'business_amount_cents' => 1000] + $this->entryPayload(),
                ))->id];
            case 'ea.entry.invoice_correction':
                // Booked invoice the correction service can find by external_id.
                $this->fixture('corr_invoice', fn (): EaEntry => EaEntry::create([
                    'brand' => 'rp', 'year' => 2026, 'month' => 5, 'day' => 4,
                    'direction' => 'income', 'kind_type' => 'Dienstleistung', 'category' => 'Dienstleistung',
                    'description' => 'MCP Rechnung', 'e1a_code' => '9040',
                    'business_share' => 100, 'amount_cents' => 10000, 'business_amount_cents' => 10000,
                    'receipt_no' => 'MCP-CORR-1', 'external_id' => 'invoice:MCP-CORR-1',
                ]));

                return [
                    'invoice_number' => 'MCP-CORR-1', 'refund_cents' => 1000,
                    'reason' => 'MCP Teilrückzahlung', 'year' => 2026, 'month' => 5, 'day' => 6,
                ];
            case 'ea.entry.barter':
                return [
                    'year' => 2026, 'month' => 5, 'day' => 5,
                    'description' => 'MCP Leistungstausch', 'receipt_no' => 'MCP-LT-1',
                    'income' => ['type' => 'Leistungstausch', 'amount_cents' => 10000, 'business_share' => 100],
                    'expense' => ['type' => 'Leistungstausch', 'amount_cents' => 7000, 'business_share' => 60],
                ];
            case 'ea.entry.internal_expense':
                return [
                    'year' => 2026, 'month' => 5, 'day' => 5,
                    'description' => 'MCP interne Ausgabe', 'amount_cents' => 1000, 'business_share' => 100,
                ];
            case 'ea.asset.book_depreciation':
                // NE asset only: the manual endpoint books Nutzungseinlagen;
                // a business asset is rejected (#396) and would never be ok.
                $neAsset = $this->fixture('ne_asset', function (): EaAsset {
                    $asset = EaAsset::create([
                        'brand' => 'rp', 'name' => 'MCP Nutzungseinlage', 'invoice_no' => 'MCP-NE-1',
                        'supplier' => 'Lieferant', 'purchase_date' => '2026-01-01',
                        'cost_cents' => 100000, 'useful_life_years' => 5,
                        'business_share' => 10, 'scope' => 'nutzungseinlage', 'method' => 'linear',
                    ]);
                    EaAssetYear::create([
                        'brand' => 'rp', 'ea_asset_id' => $asset->id, 'year' => 2026,
                        'scope' => 'nutzungseinlage', 'method' => 'linear',
                        'depreciation_cents' => 20000, 'book_value_cents' => 80000,
                        'private_use_percent' => 90, 'private_use_cents' => 18000,
                        'business_use_cents' => 2000, 'status' => 'planned',
                    ]);

                    return $asset;
                });

                return ['id' => $neAsset->id, 'year' => 2026];
            case 'ea.month.get':
                return ['year' => 2026, 'month' => 5];
            case 'ea.export.month':
                return ['year' => 2026, 'month' => 5, 'scope' => 'all'];
            case 'workflow.project.update':
            case 'workflow.project.move':
            case 'workflow.project.handoff':
                // The schema-derived `id` is the literal 'test'; it must not win.
                return ['id' => $item('project')->id] + $arguments;
            case 'workflow.project.create':
                return ['name' => 'MCP Projekt'];
            case 'workflow.photo_job.update':
            case 'workflow.photo_job.move':
            case 'workflow.photo_job.handoff':
                return ['id' => $item('photo')->id] + $arguments;
            case 'workflow.photo_job.create':
                return ['name' => 'MCP Auftrag'];
            case 'workflow.project.delete':
                return ['id' => $item('project')->id];
            case 'workflow.photo_job.delete':
                return ['id' => $item('photo')->id];
            case 'action.draft.create':
                return $this->actionDraftPayload();
            case 'action.draft.update':
                return ['id' => $this->actionDraftFixture($owner)->id, 'payload' => ['order_id' => 1], 'summary' => 'MCP Entwurf'];
            case 'action.draft.get':
            case 'action.draft.preview':
            case 'action.draft.delete':
                return ['id' => $this->actionDraftFixture($owner)->id];
            case 'invite.link.create':
                return ['id' => $gallery()->id, 'name' => 'MCP Einladung', 'can_edit_metadata' => false];
            case 'quote.link.create':
                $quotePhoto = $this->fixture('quote_photo', fn (): Photo => Photo::factory()->create([
                    'gallery_id' => $gallery()->id, 'user_id' => $owner->id,
                ]));

                return ['photo_ids' => [(string) $quotePhoto->id], 'custom_price' => 1000];
            case 'contract.open':
                return ['id' => $this->fixture(
                    'open_contract',
                    fn (): Contract => Contract::factory()->draft()->create(['brand' => 'rp']),
                )->id];
            case 'contract.signer.add':
                return [
                    'id' => $this->fixture(
                        'signer_contract',
                        fn (): Contract => Contract::factory()->draft()->create([
                            'brand' => 'rp',
                            'available_roles' => ['Kunde'],
                        ]),
                    )->id,
                    'customer_id' => $this->fixture(
                        'signer_customer',
                        fn (): Customer => Customer::factory()->create([
                            'brand' => 'rp',
                            'name' => 'MCP Unterzeichner',
                            'email' => 'mcp-signer@example.test',
                        ]),
                    )->id,
                    'roles' => ['Kunde'],
                ];
            case 'contract.signer.add_self':
                return ['id' => $this->fixture(
                    'self_signer_contract',
                    fn (): Contract => Contract::factory()->draft()->create([
                        'brand' => 'rp',
                        'available_roles' => ['Model'],
                    ]),
                )->id];
            case 'contract.signer.link':
                $linkContract = $this->fixture(
                    'link_contract',
                    fn (): Contract => Contract::factory()->draft()->create([
                        'brand' => 'rp',
                        'available_roles' => ['Model'],
                    ]),
                );

                return [
                    'id' => $linkContract->id,
                    'signer_id' => $this->fixture(
                        'link_signer',
                        fn (): ContractSigner => ContractSigner::factory()->create([
                            'contract_id' => $linkContract->id,
                            'email' => 'mcp-link@example.test',
                        ]),
                    )->id,
                ];
            case 'gallery.group.delete':
                return ['id' => $this->fixture('group', fn (): GalleryGroup => GalleryGroup::factory()->create(['brand' => 'rp']))->id];
            case 'product.delete':
                return ['id' => $this->fixture('product', fn (): Product => Product::factory()->create(['brand' => 'rp']))->id];
            case 'text_snippet.delete':
                return ['id' => $this->fixture('snippet', fn (): TextSnippet => TextSnippet::factory()->create(['brand' => 'rp']))->id];
            case 'coupon.delete':
                return ['id' => $this->fixture('coupon', fn (): Coupon => Coupon::factory()->create([
                    'brand' => 'rp', 'code' => 'MCP-EVERY', 'type' => 'percentage', 'value' => 10,
                ]))->id];
            case 'lightroom_catalog.delete':
                return ['id' => $this->fixture('catalog', fn (): LightroomCatalog => LightroomCatalog::factory()->create([
                    'user_id' => $owner->id,
                ]))->id];
            case 'trash.restore':
                $trashedGroup = $this->fixture('trash_group', fn (): GalleryGroup => GalleryGroup::factory()->create(['brand' => 'rp']));
                $trashedGroup->deleteBy($owner);

                return ['domain' => 'gallery_group', 'id' => (string) $trashedGroup->id];
            case 'manual_invoice_create':
            case 'manual_offer_create':
            case 'manual_invoice_preview':
            case 'manual_offer_preview':
                return [
                    'invoice_number' => 'R-MCP-EVERY-2026', 'date' => '2026-04-14', 'due_date' => 'Zahlbar sofort.',
                    'customer_name' => 'MCP Kunde', 'customer_email' => 'mcp@example.test',
                    'items' => [['type' => 'item', 'description' => 'Beratung', 'price' => 5000, 'qty' => 2, 'quantity_scale' => 100]],
                ];
            case 'customer.identity_document_upload':
                return [
                    'id' => Customer::factory()->create(['brand' => 'rp'])->id,
                    'content_base64' => base64_encode('MCP-DATEI'), 'filename' => 'mcp.pdf', 'mime_type' => 'application/pdf',
                ];
            case 'ea.document.create':
            case 'ea.document.create_with_ocr':
                return [
                    'year' => 2026, 'month' => 5, 'receipt_no' => 'MCP-EVERY-1',
                    'content_base64' => base64_encode('MCP-BELEG'), 'filename' => 'mcp.pdf', 'mime_type' => 'application/pdf',
                ];
            case 'ea.document.ocr':
                return ['id' => '1'];
            case 'ea.document.signed_upload':
                return [
                    'id' => '1',
                    'content_base64' => base64_encode('MCP-BELEG'), 'filename' => 'mcp.pdf', 'mime_type' => 'application/pdf',
                ];
            case 'ea.document.monthly_signed_upload':
                return [
                    'year' => 2026, 'month' => 5,
                    'content_base64' => base64_encode('MCP-BELEG'), 'filename' => 'mcp.pdf', 'mime_type' => 'application/pdf',
                ];
            case 'ea.document.intake_classify':
            case 'invoice.extract_offer':
                return [
                    'content_base64' => base64_encode('MCP-BELEG'), 'filename' => 'mcp.pdf', 'mime_type' => 'application/pdf',
                ];
        }

        // Every upload tool needs inline content or a deferred size; a tiny
        // payload is enough to reach the handler. Portal validation of the
        // actual bytes stays authoritative and may reject them as a tool error.
        if (($definition['handler']['transport'] ?? '') === 'upload'
            && ! array_key_exists('content_base64', $arguments)
            && ! array_key_exists('size_bytes', $arguments)) {
            $arguments['content_base64'] = base64_encode('MCP-DATEI');
            $arguments['filename'] ??= 'mcp-datei';
        }

        return $arguments;
    }

    #[DataProvider('toolCases')]
    public function test_tools_list_advertises_the_tool_for_an_entitled_owner(string $tool, string $permission, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->assertTrue(app(McpToolRegistry::class)->capabilityAllows($capability, $owner));
        [, $secret] = $this->issue($owner, [$permission]);

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        $this->assertContains($tool, $names);
    }

    /**
     * The four action-draft tools beyond `create` used to be covered only by an
     * error path (`id: draft-1`), so a broken handler would still count as
     * "reached". This drives them with the real id and asserts success.
     */
    public function test_action_draft_tools_succeed_end_to_end(): void
    {
        Mail::fake();
        Bus::fake();
        Notification::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [
            'action.draft.create', 'action.draft.get', 'action.draft.update',
            'action.draft.preview', 'action.draft.delete',
        ]);

        $created = $this->rpcTool($secret, 'action.draft.create', $this->actionDraftPayload());
        $created->assertJsonMissingPath('result.isError');
        $id = (string) $created->json('result.structuredContent.result.draft.id');
        $this->assertNotSame('', $id);
        $this->assertStringContainsString(
            '/admin-orders?draft='.$id,
            (string) $created->json('result.structuredContent.result.confirmation_url'),
        );

        $this->rpcTool($secret, 'action.draft.get', ['id' => $id])
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.result.draft.id', $id);

        $this->rpcTool($secret, 'action.draft.update', [
            'id' => $id, 'payload' => ['order_id' => 'mcp-order-2'],
        ])
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.result.draft.payload.order_id', 'mcp-order-2');

        $this->rpcTool($secret, 'action.draft.preview', ['id' => $id])
            ->assertJsonMissingPath('result.isError')
            ->assertJsonPath('result.structuredContent.result.action', ActionDraft::ACTION_QUOTE);

        $this->rpcTool($secret, 'action.draft.delete', ['id' => $id])
            ->assertJsonMissingPath('result.isError');

        $this->assertSoftDeleted('action_drafts', ['id' => $id]);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
        Bus::assertNothingDispatched();
        Notification::assertNothingSent();
    }

    #[DataProvider('toolCases')]
    public function test_entitled_owner_reaches_the_handler_for_every_tool(string $tool, string $permission, string $capability): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [$permission]);
        $response = $this->rpcTool($secret, $tool, $this->arguments($tool, $owner));

        $body = $response->json();
        $this->assertArrayNotHasKey('error', $body, $tool.' returned a JSON-RPC error: '.json_encode($body));
        $response->assertJsonPath('result.structuredContent.tool', $tool);

        // G14: the generic assertion below cannot require `ok` for every
        // tool — many tools legitimately return a tool error with the
        // schema-derived fixtures above (e.g. upload tools whose tiny
        // payload is rejected by portal validation), so `ok` there would
        // conflate handler reach with fixture validity. The tools listed
        // here have real fixtures in arguments() (each mirrored from a
        // dedicated wave test with the same payload), so they must succeed
        // end-to-end and leave their persisted DB effect behind (#401).
        $strictPersistedTools = [
            'ea.entry.invoice_correction', 'ea.entry.barter',
            'ea.entry.internal_expense', 'ea.asset.book_depreciation',
            'ea.invoice_preparation.create', 'ea.invoice_preparation.mark_paid',
            'ea.invoice_preparation.delete',
            'gallery.create', 'workflow.project.create', 'workflow.photo_job.create',
            'manual_invoice_create', 'manual_offer_create',
        ];
        if (in_array($tool, $strictPersistedTools, true)) {
            $this->assertSame('ok', $response->json('result.structuredContent.status'),
                $tool.' did not succeed: '.json_encode($response->json()));
            $this->assertNotTrue($response->json('result.isError'), $tool.' returned isError despite status ok.');

            if ($tool === 'ea.entry.invoice_correction') {
                $this->assertDatabaseHas('ea_entries', [
                    'brand' => 'rp', 'category' => 'Rechnungskorrektur',
                    'receipt_no' => 'MCP-CORR-1', 'amount_cents' => -1000,
                ]);
            } elseif ($tool === 'ea.entry.barter') {
                $this->assertSame(2, EaEntry::query()->where('receipt_no', 'MCP-LT-1')->count());
            } elseif ($tool === 'ea.entry.internal_expense') {
                $this->assertDatabaseHas('ea_entries', [
                    'brand' => 'rp', 'category' => 'Interne Ausgabe',
                    'description' => 'MCP interne Ausgabe', 'amount_cents' => 1000,
                ]);
            } elseif ($tool === 'ea.asset.book_depreciation') {
                $neAsset = $this->fixtures['ne_asset'] ?? null;
                $this->assertInstanceOf(EaAsset::class, $neAsset);
                $plan = EaAssetYear::query()
                    ->where('ea_asset_id', $neAsset->id)->where('year', 2026)->firstOrFail();
                $this->assertNotNull($plan->ea_entry_id);
                $this->assertDatabaseHas('ea_entries', [
                    'id' => $plan->ea_entry_id, 'kind_type' => 'AfA', 'amount_cents' => 2000,
                ]);
            } elseif ($tool === 'ea.invoice_preparation.create') {
                // #384: the preparation persists numberless and unbooked.
                $this->assertDatabaseHas('ea_invoice_preparations', [
                    'brand' => 'rp', 'year' => 2026, 'month' => 5, 'day' => 5,
                    'amount_cents' => 1000, 'invoice_number' => null, 'paid_at' => null,
                ]);
                $this->assertSame(0, EaEntry::query()->count());
            } elseif ($tool === 'ea.invoice_preparation.mark_paid') {
                $preparation = $this->fixtures['preparation'] ?? null;
                $this->assertInstanceOf(EaInvoicePreparation::class, $preparation);
                $this->assertDatabaseHas('ea_entries', [
                    'brand' => 'rp', 'direction' => 'income', 'amount_cents' => 1000,
                    'external_id' => 'invoice-preparation:'.$preparation->id,
                ]);
                $this->assertSame(1, EaEntry::query()
                    ->where('external_id', 'invoice-preparation:'.$preparation->id)->count());
                $this->assertNotNull($preparation->fresh()->paid_at);
            } elseif ($tool === 'ea.invoice_preparation.delete') {
                $preparation = $this->fixtures['preparation'] ?? null;
                $this->assertInstanceOf(EaInvoicePreparation::class, $preparation);
                $this->assertSoftDeleted('ea_invoice_preparations', ['id' => $preparation->id]);
                $this->assertSame(0, EaEntry::query()->count());
            } elseif ($tool === 'gallery.create') {
                $this->assertDatabaseHas('galleries', ['name' => 'MCP Galerie', 'brand' => 'rp']);
            } elseif ($tool === 'workflow.project.create') {
                $this->assertDatabaseHas('workflow_items', [
                    'name' => 'MCP Projekt', 'brand' => 'rp', 'owner_id' => $owner->id,
                ]);
            } elseif ($tool === 'workflow.photo_job.create') {
                $this->assertDatabaseHas('workflow_items', [
                    'name' => 'MCP Auftrag', 'brand' => 'rp', 'owner_id' => $owner->id,
                ]);
            } elseif ($tool === 'manual_invoice_create' || $tool === 'manual_offer_create') {
                // Binary document tools render a PDF and persist nothing
                // (McpManualDocumentToolsTest): no snapshot, and for the
                // invoice variant no order either.
                $response->assertJsonPath(
                    'result.structuredContent.document_type',
                    $tool === 'manual_invoice_create' ? 'invoice' : 'offer',
                );
                $this->assertSame(0, InvoiceSnapshot::query()->count());
                if ($tool === 'manual_invoice_create') {
                    $this->assertSame(0, Order::query()->count());
                }
            }

            return;
        }

        $this->assertTrue(
            $response->json('result.structuredContent.status') === 'ok'
                || $response->json('result.isError') === true,
            $tool.' did not reach its handler: '.json_encode($response->json()),
        );
    }

    public function test_ea_entry_mcp_write_lifecycle_persists_cents_and_soft_deletes_the_entry(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [
            'ea.entry.create',
            'ea.entry.update',
            'ea.entry.delete',
        ]);

        $this->rpcTool($secret, 'ea.entry.create', $this->entryPayload())
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');
        $entry = EaEntry::forCurrentBrand()->where('receipt_no', 'MCP-EVERY-1')->firstOrFail();
        $this->assertDatabaseHas('ea_entries', [
            'id' => $entry->id,
            'brand' => 'rp',
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => 'MCP-EVERY-1',
        ]);

        $updatedPayload = $this->entryPayload();
        $updatedPayload['amount_cents'] = 2500;
        $updatedPayload['business_share'] = 80;
        $updatedPayload['description'] = 'MCP Buchung geändert';
        $this->rpcTool($secret, 'ea.entry.update', ['id' => $entry->id] + $updatedPayload)
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');

        $this->assertDatabaseHas('ea_entries', [
            'id' => $entry->id,
            'brand' => 'rp',
            'amount_cents' => 2500,
            'business_share' => 80,
            'business_amount_cents' => 2000,
            'description' => 'MCP Buchung geändert',
        ]);

        $this->rpcTool($secret, 'ea.entry.delete', ['id' => $entry->id])
            ->assertJsonPath('result.structuredContent.status', 'ok')
            ->assertJsonMissingPath('result.isError');

        $this->assertSoftDeleted('ea_entries', ['id' => $entry->id]);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    #[DataProvider('toolCases')]
    public function test_user_without_the_capability_is_denied_at_tools_call(string $tool, string $permission, string $capability): void
    {
        if (in_array($capability, ['all', 'client'], true)) {
            // Every persisted registered user satisfies both capabilities; the
            // only accounts that lack them are reserved null-brand identities,
            // which cannot authenticate an MCP token at all (401, not -32601).
            $this->markTestSkipped('Capability '.$capability.' is granted to every eligible token owner.');
        }

        $client = $this->userWithRole(UserRole::CLIENT);
        $this->assertFalse(app(McpToolRegistry::class)->capabilityAllows($capability, $client));
        [$token, $secret] = $this->issue($client, ['search.read']);
        // Keep the token opt-in in place so the denial proves the live role.
        $token->forceFill(['scopes' => [$permission]])->save();

        $this->assertToolCallIsDenied($secret, $tool, $this->arguments($tool, $client));
        $this->assertArrayNotHasKey($tool, app(McpToolRegistry::class)->catalogFor($client));
    }

    #[DataProvider('toolCases')]
    public function test_missing_required_argument_is_invalid_params(string $tool, string $permission, string $capability): void
    {
        $definition = app(McpToolRegistry::class)->resolve($tool);
        if ($definition === null || $definition['required'] === []) {
            $this->markTestSkipped($tool.' has no required arguments to omit.');
        }

        $missing = (string) $definition['required'][0];
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [$permission]);
        $arguments = $this->arguments($tool, $owner);
        unset($arguments[$missing]);

        $this->rpcTool($secret, $tool, $arguments)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.message', 'Invalid params')
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: '.$missing);
    }

    public function test_photo_metadata_revert_rejects_a_missing_version_id(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['photo.metadata.revert']);
        $arguments = $this->arguments('photo.metadata_revert', $owner);
        unset($arguments['version_id']);

        $this->rpcTool($secret, 'photo.metadata_revert', $arguments)
            ->assertJsonPath('error.code', -32602)
            ->assertJsonPath('error.message', 'Invalid params')
            ->assertJsonPath('error.data.message', 'Fehlendes Argument: version_id');
    }

    public function test_notification_routes_have_no_tool_even_with_forced_scopes(): void
    {
        // No token, not even a stale super-admin one, may send a notification
        // or delete an invite. Unknown scopes cannot be issued, so force them.
        $forbidden = [
            'invite.create', 'invite.delete', 'invite.send', 'invite.send_email',
            'mail.draft.send', 'action.draft.send', 'action.draft.complete', 'action.draft.cancel',
            'org.invite.create', 'model.invite.create',
            'contract.close', 'ea.month.close', 'orders.send_quote',
            'gallery.send_custom_email', 'activation.mail',
        ];
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [$token, $secret] = $this->issue($owner, ['ea.entry.read']);
        $token->forceFill(['scopes' => $forbidden])->save();

        $names = array_column($this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 1, 'method' => 'tools/list',
        ])->assertOk()->json('result.tools'), 'name');

        foreach ($forbidden as $tool) {
            $this->assertNotContains($tool, $names);
            $this->assertNull(app(McpToolRegistry::class)->resolve($tool));
            $this->assertToolCallIsDenied($secret, $tool, [], 2);
        }

        $tools = (new ReflectionClass(McpToolRegistry::class))->getConstant('TOOLS');
        $this->assertIsArray($tools);
        foreach ($tools as $definitions) {
            foreach ($definitions as $definition) {
                $uri = (string) $definition['handler']['uri'];
                $verb = (string) $definition['handler']['verb'];
                $forbiddenUris = [
                    '/send', '/invites/send', '/send-quote', '/org-invites',
                    '/month/close', '/action-drafts/{id}/complete', '/action-drafts/{id}/cancel',
                ];
                if ($verb === 'POST' || $verb === 'DELETE') {
                    $forbiddenUris[] = '/model-invites';
                }
                foreach ($forbiddenUris as $needle) {
                    $this->assertStringNotContainsString($needle, $uri, $definition['name'].' reaches '.$needle);
                }
            }
        }
    }

    public function test_artifact_and_photo_tools_remain_allowed(): void
    {
        $registry = app(McpToolRegistry::class);
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        $catalog = $registry->catalogFor($owner);
        foreach ([
            'manual_invoice_create', 'manual_offer_create', 'photo.metadata_get',
            'photo.metadata_update', 'photo.rate', 'invite.link.create',
            'quote.link.create', 'contract.open',
        ] as $tool) {
            $this->assertNotNull($registry->resolve($tool));
            $this->assertArrayHasKey($tool, $catalog);
            $this->assertFalse($catalog[$tool]['annotations']['destructiveHint']);
            $this->assertStringNotContainsString('/send', (string) $catalog[$tool]['handler']['uri']);
        }
    }

    public function test_artifact_tools_never_queue_mail(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, [
            'invite.link.create', 'quote.link.create', 'contract.open',
            'invoice.manual_create',
        ]);

        foreach (['invite.link.create', 'quote.link.create', 'contract.open', 'manual_invoice_create'] as $index => $tool) {
            $this->rpcTool($secret, $tool, $this->arguments($tool, $owner), $index + 1)
                ->assertJsonMissingPath('error');
        }

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_action_draft_tools_return_a_confirmation_url_without_sending(): void
    {
        Mail::fake();
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['action.draft.create', 'action.draft.get']);

        $created = $this->rpcTool($secret, 'action.draft.create', $this->arguments('action.draft.create', $owner))
            ->assertJsonMissingPath('error');
        $draftId = $created->json('result.structuredContent.result.draft.id');
        $this->assertNotNull($draftId);

        foreach ([
            ['action.draft.create', $created],
            ['action.draft.get', $this->rpcTool($secret, 'action.draft.get', ['id' => $draftId], 2)],
        ] as [$tool, $response]) {
            $url = $response->json('result.structuredContent.result.confirmation_url');
            $this->assertIsString($url, $tool.' has no confirmation_url');
            $this->assertStringContainsString($draftId, $url);
            $this->assertStringContainsString('?', $url);
        }

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    /** #531: `title` is an optional staff overview label accepted by both draft tools. */
    public function test_contract_title_is_accepted_through_mcp_draft_tools(): void
    {
        $owner = $this->userWithRole(UserRole::SUPER_ADMIN);
        [, $secret] = $this->issue($owner, ['contract.create', 'contract.update']);

        $created = $this->rpcTool($secret, 'contract.create_draft', ['title' => 'MCP Herbstshooting'])
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');
        $contractId = $created->json('result.structuredContent.result.contract.id');
        $this->assertNotNull($contractId);
        $this->assertDatabaseHas('contracts', ['id' => $contractId, 'title' => 'MCP Herbstshooting']);

        $this->rpcTool($secret, 'contract.update_draft', ['id' => $contractId, 'title' => 'MCP Wintershooting'], 2)
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.structuredContent.status', 'ok');
        $this->assertDatabaseHas('contracts', ['id' => $contractId, 'title' => 'MCP Wintershooting']);
    }
}
