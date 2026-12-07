<?php

declare(strict_types=1);

namespace Tests\Feature\Contract;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\Contract;
use App\Models\Role;
use App\Models\TextSnippet;
use App\Models\User;
use App\Services\Mcp\McpAccessTokenService;
use App\Services\Mcp\McpBruteForceGuard;
use App\Support\BrandRegistry;
use Illuminate\Database\Events\QueryExecuted;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\Bus;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Notification;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

final class ContractDraftDocumentTest extends TestCase
{
    use RefreshDatabase;

    private User $admin;

    /** @var array<string, string> */
    private array $headers;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array']);
        BrandRegistry::set(Brand::B2B);

        $this->admin = User::factory()->create(['brand' => Brand::B2B]);
        $this->admin->roles()->attach(Role::firstOrCreate(['name' => UserRole::SUPER_ADMIN->value]));
        $token = AuthTokenFactory::forUser($this->admin);
        $this->headers = ['Authorization' => "Bearer {$token}", 'Accept' => 'application/json'];

        Mail::fake();
        Notification::fake();
        Bus::fake();
    }

    private function draft(array $attributes = []): Contract
    {
        return Contract::factory()->draft()->create(['brand' => Brand::B2B] + $attributes);
    }

    /** @param array<string, mixed> $payload */
    private function appendBlocks(Contract $contract, array $payload)
    {
        return $this->withHeaders($this->headers)
            ->postJson('/api/management/contracts/'.$contract->id.'/draft/append', $payload);
    }

    /** @param array<string, mixed> $payload */
    private function patchOperations(Contract $contract, array $payload)
    {
        return $this->withHeaders($this->headers)
            ->postJson('/api/management/contracts/'.$contract->id.'/draft/patch', $payload);
    }

    public function test_mixed_batch_appends_html_and_snippets_in_order(): void
    {
        $snippet = TextSnippet::factory()->create([
            'brand' => Brand::B2B,
            'shortcut' => 'agb',
            'content_html' => '<p>AGB-Text</p>',
        ]);
        $contract = $this->draft([
            'terms_html' => '<p>Start</p>',
            'content_version' => 5,
        ]);

        $response = $this->appendBlocks($contract, ['blocks' => [
            ['kind' => 'html', 'html' => '<p>Eigener Absatz</p>'],
            ['kind' => 'snippet', 'snippet_id' => $snippet->id],
            ['kind' => 'snippet', 'shortcut' => 'agb'],
            ['kind' => 'html', 'html' => '<p>Ende</p>'],
        ]])->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('contract.terms_html', '<p>Start</p><p>Eigener Absatz</p><p>AGB-Text</p><p>AGB-Text</p><p>Ende</p>')
            ->assertJsonPath('contract.content_version', 5);

        $this->assertSame(5, (int) $contract->fresh()->content_version);
        $this->assertDatabaseCount('contracts', 1);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
        Notification::assertNothingSent();
        Bus::assertNothingDispatched();
    }

    public function test_two_append_calls_build_one_document(): void
    {
        $contract = $this->draft(['terms_html' => '']);

        $this->appendBlocks($contract, ['blocks' => [['kind' => 'html', 'html' => '<p>Eins</p>']]])
            ->assertOk()
            ->assertJsonPath('contract.terms_html', '<p>Eins</p>');
        $this->appendBlocks($contract, ['blocks' => [['kind' => 'html', 'html' => '<p>Zwei</p>']]])
            ->assertOk()
            ->assertJsonPath('contract.terms_html', '<p>Eins</p><p>Zwei</p>');

        $this->assertSame('<p>Eins</p><p>Zwei</p>', $contract->fresh()->terms_html);
        $this->assertDatabaseCount('contracts', 1);
    }

    public function test_patch_replace_with_exactly_one_match_changes_only_that_spot(): void
    {
        $contract = $this->draft([
            'terms_html' => '<p>Alpha</p><p>Ziel</p><p>Omega</p>',
            'content_version' => 7,
        ]);

        $this->patchOperations($contract, ['operations' => [[
            'op' => 'replace', 'search' => '<p>Ziel</p>', 'replace' => '<p>Neu</p>',
        ]]])->assertOk()
            ->assertJsonPath('contract.terms_html', '<p>Alpha</p><p>Neu</p><p>Omega</p>')
            ->assertJsonPath('contract.content_version', 7);

        $this->assertSame(7, (int) $contract->fresh()->content_version);
        Mail::assertNothingSent();
        Notification::assertNothingSent();
        Bus::assertNothingDispatched();
    }

    public function test_draft_patch_locks_the_row_before_writing_it(): void
    {
        $contract = $this->draft(['terms_html' => '<p>Alt</p>']);

        $statements = [];
        DB::listen(function (QueryExecuted $query) use (&$statements): void {
            $statements[] = $query->sql;
        });
        try {
            $this->patchOperations($contract, ['operations' => [[
                'op' => 'replace', 'search' => 'Alt', 'replace' => 'Neu',
            ]]])->assertOk();
        } finally {
            DB::getEventDispatcher()->forget(QueryExecuted::class);
        }

        $locks = array_values(array_filter(
            $statements,
            static fn (string $sql): bool => str_contains($sql, 'from "contracts"') && str_contains($sql, 'for update'),
        ));
        $this->assertCount(1, $locks, 'Ein Patch muss genau eine Sperre auf der Vertragszeile nehmen.');

        $writes = array_values(array_filter(
            $statements,
            static fn (string $sql): bool => str_contains($sql, 'update "contracts"') && str_contains($sql, 'terms_html'),
        ));
        $this->assertCount(1, $writes, 'Ein Patch muss genau einen Schreibvorgang ausführen.');
        $this->assertLessThan(
            (int) array_search($writes[0], $statements, true),
            (int) array_search($locks[0], $statements, true),
            'Die Zeile muss vor dem Schreiben gesperrt werden.',
        );
    }

    public function test_patch_replace_preserves_existing_markup_byte_for_byte(): void
    {
        $contract = $this->draft([
            'terms_html' => '<blockquote>Zitat</blockquote><p>A <code>x</code></p><p>Alt</p>',
        ]);

        $this->patchOperations($contract, ['operations' => [[
            'op' => 'replace', 'search' => 'Alt', 'replace' => 'Neu',
        ]]])->assertOk()
            ->assertJsonPath('contract.terms_html', '<blockquote>Zitat</blockquote><p>A <code>x</code></p><p>Neu</p>');

        $stored = (string) $contract->fresh()->terms_html;
        $this->assertStringContainsString('<blockquote>Zitat</blockquote>', $stored);
        $this->assertStringContainsString('<p>A <code>x</code></p>', $stored);
        $this->assertStringContainsString('Neu', $stored);
        $this->assertStringNotContainsString('Alt', $stored);
    }

    /** @return array<string, array{0: string, 1: int}> */
    public static function matchCountProvider(): array
    {
        return [
            'no match' => ['FEHLT', 0],
            'two matches' => ['Doppelt', 2],
        ];
    }

    #[DataProvider('matchCountProvider')]
    public function test_patch_replace_requires_exactly_one_match(string $search, int $count): void
    {
        $contract = $this->draft(['terms_html' => '<p>Doppelt</p><p>Anders</p><p>Doppelt</p>']);

        $this->patchOperations($contract, ['operations' => [[
            'op' => 'replace', 'search' => $search, 'replace' => '<p>Neu</p>',
        ]]])->assertStatus(422)
            ->assertJsonPath('errors.operations.0', sprintf(
                'Der Suchtext „%s“ wurde %d Mal gefunden; für einen Patch ist genau ein Treffer erforderlich.',
                $search,
                $count,
            ));

        $this->assertSame('<p>Doppelt</p><p>Anders</p><p>Doppelt</p>', $contract->fresh()->terms_html);
    }

    /** @return array<string, array{0: string}> */
    public static function nonDraftStatusProvider(): array
    {
        return ['active' => ['active'], 'closed' => ['closed']];
    }

    #[DataProvider('nonDraftStatusProvider')]
    public function test_non_draft_contract_cannot_be_edited(string $status): void
    {
        $contract = Contract::factory()->create([
            'brand' => Brand::B2B, 'status' => $status, 'terms_html' => '<p>Original</p>',
        ]);

        $this->appendBlocks($contract, ['blocks' => [['kind' => 'html', 'html' => '<p>Neu</p>']]])
            ->assertStatus(409)
            ->assertJsonPath('error', 'Nur Entwürfe können bearbeitet werden.');
        $this->patchOperations($contract, ['operations' => [['op' => 'append_html', 'html' => '<p>Neu</p>']]])
            ->assertStatus(409)
            ->assertJsonPath('error', 'Nur Entwürfe können bearbeitet werden.');

        $this->assertSame('<p>Original</p>', $contract->fresh()->terms_html);
    }

    public function test_foreign_brand_contract_is_not_editable(): void
    {
        $contract = Contract::factory()->draft()->create([
            'brand' => 'test-brand', 'terms_html' => '<p>Fremd</p>',
        ]);

        $this->appendBlocks($contract, ['blocks' => [['kind' => 'html', 'html' => '<p>Neu</p>']]])
            ->assertStatus(403);
        $this->patchOperations($contract, ['operations' => [['op' => 'append_html', 'html' => '<p>Neu</p>']]])
            ->assertStatus(403);

        $this->assertSame('<p>Fremd</p>', $contract->fresh()->terms_html);
    }

    public function test_snippet_is_resolved_only_in_the_current_brand(): void
    {
        TextSnippet::factory()->create([
            'brand' => 'test-brand', 'shortcut' => 'fremd', 'content_html' => '<p>Fremd</p>',
        ]);
        $contract = $this->draft(['terms_html' => '<p>Start</p>']);

        $this->appendBlocks($contract, ['blocks' => [['kind' => 'snippet', 'shortcut' => 'fremd']]])
            ->assertStatus(422)
            ->assertJsonPath('errors.blocks.0', 'Textbaustein „fremd“ wurde in dieser Marke nicht gefunden.');

        $this->assertSame('<p>Start</p>', $contract->fresh()->terms_html);
    }

    public function test_html_is_sanitized_before_it_is_appended(): void
    {
        $contract = $this->draft(['terms_html' => '<p>Start</p>']);

        $this->appendBlocks($contract, ['blocks' => [[
            'kind' => 'html', 'html' => '<script>alert(1)</script><p>Sicher</p>',
        ]]])->assertOk();

        $stored = (string) $contract->fresh()->terms_html;
        $this->assertStringContainsString('<p>Sicher</p>', $stored);
        $this->assertStringNotContainsString('<script', $stored);
        $this->assertStringNotContainsString('alert(1)', $stored);
    }

    public function test_new_mcp_tools_build_a_draft_and_list_only_own_brand(): void
    {
        app(McpBruteForceGuard::class)->clear('127.0.0.1');
        [, $secret] = app(McpAccessTokenService::class)->issue('Welle 1', null, [
            'contract.read', 'contract.update', 'text_snippet.read',
        ], $this->admin);

        $snippet = TextSnippet::factory()->create([
            'brand' => Brand::B2B, 'shortcut' => 'agb', 'content_html' => '<p>AGB</p>',
        ]);
        $foreignSnippet = TextSnippet::factory()->create([
            'brand' => 'test-brand', 'shortcut' => 'fremd', 'content_html' => '<p>Fremder AGB</p>',
        ]);
        $template = Contract::factory()->template()->create(['brand' => Brand::B2B]);
        $foreignTemplate = Contract::factory()->template()->create(['brand' => 'test-brand']);
        $contract = $this->draft(['terms_html' => '<p>Start</p>']);

        $rpc = function (string $tool, array $arguments, int $id) use ($secret) {
            return $this->postJson('/api/mcp/'.$secret, [
                'jsonrpc' => '2.0', 'id' => $id, 'method' => 'tools/call',
                'params' => ['name' => $tool, 'arguments' => $arguments],
            ])->assertOk()
                ->assertJsonMissingPath('error')
                ->assertJsonPath('result.structuredContent.status', 'ok')
                ->assertJsonMissingPath('result.isError');
        };

        $templates = $rpc('contract.templates.list', [], 1)
            ->json('result.structuredContent.result');
        $this->assertContains($template->id, array_column($templates, 'id'));
        $this->assertNotContains($contract->id, array_column($templates, 'id'));
        $this->assertNotContains($foreignTemplate->id, array_column($templates, 'id'));

        $snippets = $rpc('text_snippet.list', [], 2)
            ->json('result.structuredContent.result');
        $this->assertContains($snippet->id, array_column($snippets, 'id'));
        $this->assertNotContains($foreignSnippet->id, array_column($snippets, 'id'));

        $rpc('text_snippet.get', ['id' => $snippet->id], 3)
            ->assertJsonPath('result.structuredContent.result.snippet.content_html', '<p>AGB</p>');

        // The inner brand-scoped GET answers 404 for the foreign snippet; the
        // dispatcher reports that as an MCP tool error without leaking its HTML.
        $foreignRead = $this->postJson('/api/mcp/'.$secret, [
            'jsonrpc' => '2.0', 'id' => 4, 'method' => 'tools/call',
            'params' => ['name' => 'text_snippet.get', 'arguments' => ['id' => $foreignSnippet->id]],
        ])->assertOk()
            ->assertJsonMissingPath('error')
            ->assertJsonPath('result.isError', true)
            ->assertJsonPath('result.structuredContent.status', 'error');
        $this->assertStringNotContainsString('Fremder AGB', (string) $foreignRead->getContent());

        $rpc('contract.draft.append', [
            'id' => $contract->id,
            'blocks' => [['kind' => 'snippet', 'shortcut' => 'agb']],
        ], 5)->assertJsonPath('result.structuredContent.result.contract.terms_html', '<p>Start</p><p>AGB</p>');
        $rpc('contract.draft.patch', [
            'id' => $contract->id,
            'operations' => [['op' => 'replace', 'search' => '<p>AGB</p>', 'replace' => '<p>Korrigiert</p>']],
        ], 6)->assertJsonPath('result.structuredContent.result.contract.terms_html', '<p>Start</p><p>Korrigiert</p>');

        $this->assertSame('<p>Start</p><p>Korrigiert</p>', $contract->fresh()->terms_html);
        Mail::assertNothingSent();
        Mail::assertNothingQueued();
        Notification::assertNothingSent();
        Bus::assertNothingDispatched();
    }

    public function test_snippet_show_is_brand_isolated(): void
    {
        $own = TextSnippet::factory()->create([
            'brand' => Brand::B2B, 'shortcut' => 'eigen', 'content_html' => '<p>Eigener Text</p>',
        ]);
        $foreign = TextSnippet::factory()->create([
            'brand' => 'test-brand', 'shortcut' => 'fremd', 'content_html' => '<p>Fremder Text</p>',
        ]);

        $this->withHeaders($this->headers)->getJson('/api/management/text-snippets/'.$own->id)
            ->assertOk()
            ->assertJsonPath('snippet.id', $own->id)
            ->assertJsonPath('snippet.shortcut', 'eigen')
            ->assertJsonPath('snippet.content_html', '<p>Eigener Text</p>');
        $this->withHeaders($this->headers)->getJson('/api/management/text-snippets/'.$foreign->id)
            ->assertStatus(404);
    }
}
