<?php

declare(strict_types=1);

namespace Tests\Feature\ActionDraft;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\ActionDraft;
use App\Models\Role;
use App\Models\User;
use App\Services\ActionDraftService;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Mail;
use PHPUnit\Framework\Attributes\DataProvider;
use Symfony\Component\HttpKernel\Exception\ConflictHttpException;
use Tests\TestCase;

/**
 * #335: a draft is a pre-filled business action, not a generic email.
 * The API creates/reviews/deletes payloads; no endpoint queues mail and a human
 * executes the action in the domain UI named by confirmation_url.
 */
final class ActionDraftApiTest extends TestCase
{
    use RefreshDatabase;

    private const ENDPOINT = '/api/management/action-drafts';

    private User $admin;

    private User $superAdmin;

    private User $photographer;

    protected function setUp(): void
    {
        parent::setUp();
        config()->set(['scout.driver' => 'collection', 'mail.default' => 'array', 'app.frontend_url' => 'https://portal.example.test']);
        BrandRegistry::set(Brand::B2B);
        Mail::fake();

        $this->admin = $this->userWithRole(UserRole::ADMIN);
        $this->superAdmin = $this->userWithRole(UserRole::SUPER_ADMIN);
        $this->photographer = $this->userWithRole(UserRole::PHOTOGRAPHER);
    }

    private function userWithRole(UserRole $role): User
    {
        $user = User::factory()->create(['brand' => Brand::B2B]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role->value]));

        return $user;
    }

    /** @param array<string, mixed> $overrides @return array<string, mixed> */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'ORD-1'],
        ], $overrides);
    }

    /** @param array<string, mixed> $overrides */
    private function createDraft(array $overrides = [], ?User $actor = null): string
    {
        $response = $this->actingAs($actor ?? $this->admin, 'api')
            ->postJson(self::ENDPOINT, $this->payload($overrides))
            ->assertCreated();

        return (string) $response->json('draft.id');
    }

    /** @return array<string, array{string, array<string, mixed>, string}> */
    public static function actionCases(): array
    {
        return [
            'quote' => [ActionDraft::ACTION_QUOTE, ['order_id' => 'ORD-1'], '/admin-orders?draft='],
            'invite' => [ActionDraft::ACTION_INVITE, ['gallery_slug' => 'sommer-2026'], '/galleries/sommer-2026?inviteDraft='],
            'gallery_mail' => [ActionDraft::ACTION_GALLERY_MAIL, [
                'gallery_slug' => 'sommer-2026', 'subject' => 'Hallo', 'body' => '<p>Hallo Kunde</p>',
            ], '/galleries/sommer-2026?mailDraft='],
            'collective_invoice' => [ActionDraft::ACTION_COLLECTIVE_INVOICE, ['org_id' => 'ORG-9'], '/orgs/ORG-9?collectiveInvoiceDraft='],
            'contract_close' => [ActionDraft::ACTION_CONTRACT_CLOSE, ['contract_id' => 'C-7'], '/admin-contracts?closeDraft='],
        ];
    }

    #[DataProvider('actionCases')]
    public function test_create_persists_each_business_action_without_sending_mail(
        string $action,
        array $payload,
        string $confirmationPath,
    ): void {
        $response = $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT, ['action' => $action, 'payload' => $payload])
            ->assertCreated()
            ->assertJsonPath('draft.action', $action)
            ->assertJsonPath('draft.status', ActionDraft::STATUS_DRAFT)
            ->assertJsonPath('draft.created_by', (string) $this->admin->getKey())
            ->assertJsonPath('draft.created_by_label', (string) $this->admin->name)
            ->assertJsonPath('draft.sent_by', null)
            ->assertJsonPath('draft.sent_at', null);

        $id = (string) $response->json('draft.id');
        $response->assertJsonPath('draft.payload', $payload);
        $response->assertJsonPath('confirmation_url', 'https://portal.example.test'.$confirmationPath.$id);
        $this->assertNotSame('', (string) $response->json('draft.summary'));
        $this->assertSame(1, ActionDraft::query()->count());
        $this->assertSame(Brand::B2B->value, BrandRegistry::normalizeId(ActionDraft::query()->firstOrFail()->brand));
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_create_rejects_missing_unknown_and_invalid_payload_keys_with_422(): void
    {
        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_QUOTE, 'payload' => [],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload');

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_QUOTE, 'payload' => ['subject' => 'Ohne Auftrag'],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload.order_id');

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_QUOTE, 'payload' => ['order_id' => 'ORD-1', 'bogus' => 'x'],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload');

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_INVITE, 'payload' => ['subject' => 'Einladung'],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload');

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_GALLERY_MAIL, 'payload' => ['gallery_slug' => 'sommer-2026'],
        ])->assertUnprocessable()->assertJsonValidationErrors(['payload.subject', 'payload.body']);

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => 'unknown', 'payload' => ['order_id' => 'ORD-1'],
        ])->assertUnprocessable()->assertJsonValidationErrors('action');

        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_quote_payload_accepts_whole_cents_and_rights_text_without_sending(): void
    {
        $payload = [
            'order_id' => 'ORD-1',
            'subject' => 'Dein Angebot',
            'body' => '<p>Hallo Kunde</p>',
            'custom_price_cents' => 14900,
            'rights_text' => '<p>Nutzung nur im Web</p>',
            'context' => ['note' => 'E2E'],
        ];

        $response = $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT, ['action' => ActionDraft::ACTION_QUOTE, 'payload' => $payload])
            ->assertCreated()
            ->assertJsonPath('draft.action', ActionDraft::ACTION_QUOTE)
            ->assertJsonPath('draft.payload', $payload)
            ->assertJsonPath('draft.summary', 'Angebot · ORD-1 · 149,00 €');

        $id = (string) $response->json('draft.id');
        $preview = $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT.'/'.$id.'/preview')
            ->assertOk()
            ->json('payload_preview');
        $this->assertStringContainsString('149,00 €', (string) $preview);
        $this->assertStringContainsString('Nutzung nur im Web', (string) $preview);

        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    /** @return array<string, array{mixed}> */
    public static function invalidQuotePriceCases(): array
    {
        return [
            'zero' => [0],
            'negative' => [-1],
            'float' => [149.5],
            'float string' => ['149.50'],
            'numeric string' => ['14900'],
            'above ceiling' => [100_000_001],
        ];
    }

    #[DataProvider('invalidQuotePriceCases')]
    public function test_quote_price_rejects_anything_but_positive_whole_cents(mixed $price): void
    {
        $response = $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'ORD-1', 'custom_price_cents' => $price],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload.custom_price_cents');

        $errors = $response->json('errors');
        $this->assertStringContainsString(
            '€',
            (string) ($errors['payload.custom_price_cents'][0] ?? ''),
        );
        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{mixed}> */
    public static function invalidQuoteRightsCases(): array
    {
        return [
            'too long' => [str_repeat('a', 2001)],
            'wrong type' => [42],
            'list' => [['not text']],
        ];
    }

    #[DataProvider('invalidQuoteRightsCases')]
    public function test_quote_rights_text_is_bounded_and_must_be_text(mixed $rights): void
    {
        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'ORD-1', 'rights_text' => $rights],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload.rights_text');

        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_quote_and_collective_invoice_confirmation_urls_stay_on_the_domain_pages(): void
    {
        foreach ([
            [
                'action' => ActionDraft::ACTION_QUOTE,
                'payload' => ['order_id' => 'ORD-1', 'custom_price_cents' => 14900, 'rights_text' => 'Web'],
                'path' => '/admin-orders?draft=',
            ],
            [
                'action' => ActionDraft::ACTION_COLLECTIVE_INVOICE,
                'payload' => ['org_id' => 'ORG-9', 'subject' => 'Sammelrechnung', 'body' => '<p>Hallo</p>'],
                'path' => '/orgs/ORG-9?collectiveInvoiceDraft=',
            ],
        ] as $case) {
            $response = $this->actingAs($this->admin, 'api')
                ->postJson(self::ENDPOINT, $case)
                ->assertCreated();

            $this->assertSame(
                'https://portal.example.test'.$case['path'].(string) $response->json('draft.id'),
                (string) $response->json('confirmation_url'),
            );
        }
    }

    public function test_invite_payload_accepts_person_data_rights_and_delivery_hints_without_sending(): void
    {
        $payload = [
            'gallery_slug' => 'sommer-2026',
            'invite_type' => 'gallery',
            'name' => 'Oma Erna',
            'can_edit_metadata' => true,
            'delivery' => 'email',
            'email' => 'erna@example.de',
        ];

        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_INVITE, 'payload' => $payload,
        ])->assertCreated()
            ->assertJsonPath('draft.payload', $payload)
            ->assertJsonPath('draft.status', ActionDraft::STATUS_DRAFT);

        Mail::assertNothingQueued();
        Mail::assertNothingSent();

        foreach ([
            ['org_id' => 'ORG-9', 'invite_type' => 'org', 'delivery' => 'copy_link', 'email' => 'team@example.de'],
            ['model_email' => 'model@example.de', 'invite_type' => 'model', 'name' => 'Anna'],
        ] as $otherPayload) {
            $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
                'action' => ActionDraft::ACTION_INVITE, 'payload' => $otherPayload,
            ])->assertCreated()->assertJsonPath('draft.payload', $otherPayload);
        }
        Mail::assertNothingQueued();
    }

    /** @return array<string, array{array<string, mixed>, string}> */
    public static function invalidInvitePayloadCases(): array
    {
        return [
            'unknown type' => [['invite_type' => 'customer'], 'payload.invite_type'],
            'type without matching target' => [['invite_type' => 'org'], 'payload.invite_type'],
            'type with a different target' => [['invite_type' => 'model'], 'payload.invite_type'],
            'unknown delivery' => [['delivery' => 'sms'], 'payload.delivery'],
            'invalid email' => [['email' => 'not-an-email'], 'payload.email'],
            'name too long' => [['name' => str_repeat('a', 256)], 'payload.name'],
            'rights not boolean' => [['can_edit_metadata' => 'yes'], 'payload.can_edit_metadata'],
        ];
    }

    #[DataProvider('invalidInvitePayloadCases')]
    public function test_invite_payload_rejects_invalid_prefill_fields(array $overrides, string $errorKey): void
    {
        $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_INVITE,
            'payload' => array_merge(['gallery_slug' => 'sommer-2026'], $overrides),
        ])->assertUnprocessable()->assertJsonValidationErrors($errorKey);

        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_invite_type_rejects_competing_target_keys_with_a_german_message(): void
    {
        foreach ([
            ['invite_type' => 'org', 'gallery_slug' => 'sommer-2026'],
            ['invite_type' => 'org', 'org_id' => 'ORG-9', 'gallery_slug' => 'sommer-2026'],
            ['invite_type' => 'model', 'model_email' => 'model@example.de', 'org_id' => 'ORG-9'],
        ] as $payload) {
            $response = $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
                'action' => ActionDraft::ACTION_INVITE,
                'payload' => $payload,
            ])->assertUnprocessable()->assertJsonValidationErrors('payload.invite_type');

            $errors = $response->json('errors');
            $this->assertStringContainsString(
                'Bitte gib genau ein passendes Ziel an.',
                (string) ($errors['payload.invite_type'][0] ?? ''),
            );
        }

        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_invite_confirmation_url_uses_only_the_declared_invite_type_target(): void
    {
        foreach ([
            [['invite_type' => 'gallery', 'gallery_slug' => 'sommer-2026'], '/galleries/sommer-2026?inviteDraft='],
            [['invite_type' => 'org', 'org_id' => 'ORG-9'], '/orgs/ORG-9?inviteDraft='],
            [['invite_type' => 'model', 'model_email' => 'model@example.de'], '/admin-models?inviteDraft='],
        ] as [$payload, $path]) {
            $response = $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
                'action' => ActionDraft::ACTION_INVITE,
                'payload' => $payload,
            ])->assertCreated();

            $this->assertSame(
                'https://portal.example.test'.$path.(string) $response->json('draft.id'),
                (string) $response->json('confirmation_url'),
            );
        }
    }

    public function test_invite_prefill_validation_applies_to_updates_too(): void
    {
        $id = $this->createDraft([
            'action' => ActionDraft::ACTION_INVITE,
            'payload' => ['gallery_slug' => 'sommer-2026'],
        ]);

        $this->actingAs($this->admin, 'api')->putJson(self::ENDPOINT.'/'.$id, [
            'payload' => ['gallery_slug' => 'sommer-2026', 'delivery' => 'push'],
        ])->assertUnprocessable()->assertJsonValidationErrors('payload.delivery');

        $this->assertSame(['gallery_slug' => 'sommer-2026'], ActionDraft::query()->findOrFail($id)->payload);
    }

    public function test_payload_is_sanitized_and_credentials_are_stripped(): void
    {
        $response = $this->actingAs($this->admin, 'api')->postJson(self::ENDPOINT, [
            'action' => ActionDraft::ACTION_GALLERY_MAIL,
            'payload' => [
                'gallery_slug' => 'sommer-2026',
                'subject' => '<b>Betreff</b>',
                'body' => '<script>alert(1)</script><p onclick="x()">Hallo <strong>Kunde</strong></p><img src=x onerror=alert(1)>',
                'context' => ['api_secret' => 'never-persist', 'file_bytes' => 'AAAA', 'note' => 'ok'],
            ],
        ])->assertCreated();

        $payload = (array) $response->json('draft.payload');
        $body = (string) ($payload['body'] ?? '');
        $this->assertStringContainsString('<p>Hallo <strong>Kunde</strong></p>', $body);
        $this->assertStringNotContainsString('<script', $body);
        $this->assertStringNotContainsString('onerror', $body);
        $this->assertStringNotContainsString('<b>', (string) ($payload['subject'] ?? ''));
        $this->assertStringContainsString('Betreff', (string) ($payload['subject'] ?? ''));
        $this->assertSame(['note' => 'ok'], $payload['context']);

        $preview = $this->actingAs($this->admin, 'api')
            ->getJson(self::ENDPOINT.'/'.$response->json('draft.id').'/preview')
            ->assertOk()
            ->assertJsonPath('action', ActionDraft::ACTION_GALLERY_MAIL)
            ->assertJsonCount(4);
        $this->assertStringContainsString('<strong>Galerie:</strong> sommer-2026', (string) $preview->json('payload_preview'));
        // The body is rendered as sanitized HTML, never as escaped literal tags.
        $this->assertStringContainsString('<p>Hallo <strong>Kunde</strong></p>', (string) $preview->json('payload_preview'));
        $this->assertStringNotContainsString('&lt;p&gt;', (string) $preview->json('payload_preview'));
        $this->assertStringNotContainsString('<script', (string) $preview->json('payload_preview'));
        Mail::assertNothingQueued();
    }

    public function test_update_preview_and_show_carry_the_confirmation_url_and_never_send(): void
    {
        $config = config('app.frontend_url');
        $this->assertSame('https://portal.example.test', $config);
        $id = $this->createDraft();
        $expected = 'https://portal.example.test/admin-orders?draft='.$id;

        $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT.'/'.$id)
            ->assertOk()->assertJsonPath('draft.id', $id)->assertJsonPath('confirmation_url', $expected);

        $this->actingAs($this->admin, 'api')->putJson(self::ENDPOINT.'/'.$id, [
            'payload' => ['order_id' => 'ORD-2'], 'summary' => 'Angebot ORD-2',
        ])->assertOk()
            ->assertJsonPath('draft.payload.order_id', 'ORD-2')
            ->assertJsonPath('draft.summary', 'Angebot ORD-2')
            ->assertJsonPath('confirmation_url', 'https://portal.example.test/admin-orders?draft='.$id);

        $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT.'/'.$id.'/preview')
            ->assertOk()->assertJsonPath('confirmation_url', $expected);

        $this->actingAs($this->admin, 'api')->putJson(self::ENDPOINT.'/'.$id, ['action' => ActionDraft::ACTION_INVITE])
            ->assertUnprocessable()->assertJsonValidationErrors('action');
        $this->actingAs($this->admin, 'api')->putJson(self::ENDPOINT.'/'.$id, ['status' => ActionDraft::STATUS_SENT])
            ->assertUnprocessable()->assertJsonValidationErrors('status');

        $this->assertSame(ActionDraft::STATUS_DRAFT, ActionDraft::query()->findOrFail($id)->status);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    /**
     * A human confirms in the portal that the action was performed. The status
     * is bookkeeping, not a delivery: no mail is queued and `sent_by`/`sent_at`
     * record only the confirming actor.
     */
    #[DataProvider('actionCases')]
    public function test_human_completion_records_the_status_without_sending(
        string $action,
        array $payload,
        string $confirmationPath,
    ): void {
        $id = $this->createDraft(['action' => $action, 'payload' => $payload]);

        $response = $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/complete')
            ->assertOk()
            ->assertJsonPath(
                'draft.status',
                $action === ActionDraft::ACTION_CONTRACT_CLOSE
                    ? ActionDraft::STATUS_PUBLISHED
                    : ActionDraft::STATUS_SENT,
            )
            ->assertJsonPath('draft.sent_by', (string) $this->admin->getKey())
            ->assertJsonPath('confirmation_url', 'https://portal.example.test'.$confirmationPath.$id);

        $this->assertNotNull($response->json('draft.sent_at'));
        $this->assertSame($response->json('draft.status'), ActionDraft::query()->findOrFail($id)->status);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_completed_or_cancelled_drafts_cannot_transition_again(): void
    {
        $id = $this->createDraft();
        $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/complete')
            ->assertOk();

        $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/complete')
            ->assertStatus(409);
        $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/cancel')
            ->assertStatus(409);
        $this->actingAs($this->admin, 'api')
            ->deleteJson(self::ENDPOINT.'/'.$id)
            ->assertStatus(409);

        $this->actingAs($this->admin, 'api')
            ->putJson(self::ENDPOINT.'/'.$id, ['summary' => 'Zu spät'])
            ->assertStatus(409);
        $this->assertSame(ActionDraft::STATUS_SENT, ActionDraft::query()->findOrFail($id)->status);
        Mail::assertNothingQueued();
    }

    /**
     * The status write is conditional: a competing transition that landed
     * after the row was loaded must not be overwritten by a stale actor.
     */
    public function test_a_stale_confirmation_cannot_overwrite_a_competing_transition(): void
    {
        $id = $this->createDraft();
        $stale = ActionDraft::query()->findOrFail($id);

        $stale->newQuery()->whereKey($id)->update(['status' => ActionDraft::STATUS_CANCELLED]);

        try {
            app(ActionDraftService::class)->complete($stale, $this->admin);
            $this->fail('A stale confirmation must not succeed.');
        } catch (ConflictHttpException) {
            // expected
        }

        $this->assertSame(
            ActionDraft::STATUS_CANCELLED,
            ActionDraft::query()->findOrFail($id)->status,
        );
        Mail::assertNothingQueued();
    }

    public function test_cancel_marks_a_draft_without_executing_it(): void
    {
        $id = $this->createDraft();

        $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/cancel')
            ->assertOk()
            ->assertJsonPath('draft.status', ActionDraft::STATUS_CANCELLED)
            ->assertJsonPath('draft.sent_by', null)
            ->assertJsonPath('draft.sent_at', null);

        $this->assertSame(ActionDraft::STATUS_CANCELLED, ActionDraft::query()->findOrFail($id)->status);
        Mail::assertNothingQueued();
        Mail::assertNothingSent();
    }

    public function test_status_transitions_are_brand_scoped_and_admin_only(): void
    {
        $id = $this->createDraft();
        $foreignId = (string) ActionDraft::query()->create([
            'brand' => 'other-brand',
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'FOREIGN'],
            'status' => ActionDraft::STATUS_DRAFT,
            'created_by' => (string) $this->admin->getKey(),
        ])->getKey();

        $this->actingAs($this->admin, 'api')
            ->postJson(self::ENDPOINT.'/'.$foreignId.'/complete')
            ->assertNotFound();
        $this->actingAs($this->photographer, 'api')
            ->postJson(self::ENDPOINT.'/'.$id.'/complete')
            ->assertForbidden();

        $this->assertSame(ActionDraft::STATUS_DRAFT, ActionDraft::query()->findOrFail($id)->status);
        $this->assertSame(ActionDraft::STATUS_DRAFT, ActionDraft::withTrashed()->findOrFail($foreignId)->status);
    }

    public function test_foreign_brand_drafts_are_invisible_and_all_actions_return_404(): void
    {
        $foreignId = (string) ActionDraft::query()->create([
            'brand' => 'other-brand',
            'action' => ActionDraft::ACTION_QUOTE,
            'payload' => ['order_id' => 'FOREIGN'],
            'status' => ActionDraft::STATUS_DRAFT,
            'created_by' => (string) $this->admin->getKey(),
        ])->getKey();

        $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT)->assertOk()->assertJsonCount(0, 'drafts');
        $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT.'/'.$foreignId)->assertNotFound();
        $this->actingAs($this->admin, 'api')->getJson(self::ENDPOINT.'/'.$foreignId.'/preview')->assertNotFound();
        $this->actingAs($this->admin, 'api')->putJson(self::ENDPOINT.'/'.$foreignId, ['summary' => 'X'])->assertNotFound();
        $this->actingAs($this->admin, 'api')->deleteJson(self::ENDPOINT.'/'.$foreignId)->assertNotFound();

        Mail::assertNothingQueued();
    }

    public function test_non_admin_has_no_access_to_action_draft_endpoints(): void
    {
        $this->actingAs($this->photographer, 'api')->getJson(self::ENDPOINT)->assertForbidden();
        $this->actingAs($this->photographer, 'api')->postJson(self::ENDPOINT, $this->payload())->assertForbidden();

        $this->assertSame(0, ActionDraft::query()->count());
        Mail::assertNothingQueued();
    }

    public function test_soft_delete_and_restore_run_through_the_action_draft_domain(): void
    {
        $id = $this->createDraft([], $this->superAdmin);

        $this->actingAs($this->superAdmin, 'api')->deleteJson(self::ENDPOINT.'/'.$id)
            ->assertOk()->assertJsonPath('success', true);

        $row = DB::table('action_drafts')->where('id', $id)->first();
        $this->assertNotNull($row);
        $this->assertNotNull($row->deleted_at);
        $this->assertSame((string) $this->superAdmin->getKey(), (string) $row->deleted_by);
        $this->assertNull(ActionDraft::query()->find($id));
        $this->assertNotNull(ActionDraft::withTrashed()->find($id));

        $this->actingAs($this->superAdmin, 'api')->getJson('/api/management/trash?domain=action_draft')
            ->assertOk()->assertJsonPath('items.0.id', $id)
            ->assertJsonPath('items.0.domain', 'action_draft')
            ->assertJsonPath('items.0.label', 'Angebot · ORD-1');

        $this->actingAs($this->superAdmin, 'api')->postJson('/api/management/trash/action_draft/'.$id.'/restore')
            ->assertOk()->assertJsonPath('restored', true);

        $restored = DB::table('action_drafts')->where('id', $id)->first();
        $this->assertNull($restored->deleted_at);
        $this->assertNull($restored->deleted_by);
        $this->assertNotNull(ActionDraft::query()->find($id));
        Mail::assertNothingQueued();
    }
}
