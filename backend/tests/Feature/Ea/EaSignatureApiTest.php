<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaDocument;

class EaSignatureApiTest extends EaBookkeepingTestCase
{
    public function test_signatures_require_authentication(): void
    {
        $this->getJson('/api/management/ea/signatures')->assertUnauthorized();
        $this->postJson('/api/management/ea/signatures', [])->assertUnauthorized();
    }

    public function test_test_provider_is_flagged_and_repeat_post_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $payload = [
            'year' => 2026,
            'month' => 5,
            'provider' => 'TestSign',
            'status' => 'signed',
        ];

        $first = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload);

        $first->assertOk();
        $first->assertJsonPath('is_test', true);
        $first->assertJsonPath('signature.provider', 'TestSign');
        $first->assertJsonPath('signature.status', 'signed');

        $second = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload);

        $second->assertOk();
        $this->assertSame($first->json('signature.id'), $second->json('signature.id'));
        $this->assertDatabaseCount('ea_signatures', 1);
        $this->assertDatabaseCount('ea_audit_logs', 1);
    }

    public function test_signed_status_sets_signed_at_and_a_repeat_keeps_the_first_timestamp(): void
    {
        $token = $this->tokenFor();
        $payload = [
            'year' => 2026,
            'month' => 5,
            'provider' => 'eID-Partner',
            'status' => 'signed',
        ];

        $first = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload)
            ->assertOk();

        $signedAt = $first->json('signature.signed_at');
        $this->assertNotNull($signedAt);

        $this->travel(5)->minutes();

        $second = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload)
            ->assertOk();

        $this->assertSame($signedAt, $second->json('signature.signed_at'));
        $this->assertSame($first->json('signature.id'), $second->json('signature.id'));
        $this->assertDatabaseCount('ea_signatures', 1);
    }

    public function test_a_non_signed_status_clears_signed_at(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026, 'month' => 5, 'provider' => 'eID-Partner', 'status' => 'signed',
            ])
            ->assertOk()
            ->assertJsonPath('signature.status', 'signed');

        $this->assertNotNull(
            $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/signatures?year=2026')
                ->json('signatures.0.signed_at'),
        );

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026, 'month' => 5, 'provider' => 'eID-Partner', 'status' => 'pending',
            ])
            ->assertOk()
            ->assertJsonPath('signature.status', 'pending')
            ->assertJsonPath('signature.signed_at', null);
    }

    public function test_real_provider_is_not_flagged_as_test(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026, 'month' => 6, 'provider' => 'eID-Partner',
            ])
            ->assertOk()
            ->assertJsonPath('is_test', false)
            ->assertJsonPath('signature.status', 'pending');
    }

    public function test_foreign_document_and_foreign_year_are_rejected(): void
    {
        $token = $this->tokenFor();

        $foreign = EaDocument::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'original_name' => 'fremd.pdf',
            'storage_path' => 'ea/srp/fremd.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 5,
            'sha256' => str_repeat('a', 64),
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2026, 'month' => 5, 'provider' => 'eID',
                'ea_document_id' => $foreign->id,
            ])
            ->assertNotFound();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', [
                'year' => 2025, 'month' => 5, 'provider' => 'eID',
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');

        $this->assertDatabaseCount('ea_signatures', 0);
    }

    /**
     * #392-F3: der Dezember darf nicht signiert werden, solange die
     * betriebliche AfA ungebucht ist — sonst sperrt die Signatur die
     * Vorbereitung für immer. Nach der Vorbereitung ist er signierbar.
     */
    public function test_december_cannot_be_signed_before_the_business_depreciation_is_booked(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Dezember-Gate',
            'invoice_no' => 'CLOSING-DEC',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ])->assertCreated();

        $payload = [
            'year' => 2026, 'month' => 12,
            'provider' => 'Externe Signatur', 'status' => 'signed',
        ];

        $blocked = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload)
            ->assertUnprocessable()
            ->assertJsonPath('pending_afa', true);
        $this->assertStringContainsString('betriebliche AfA', (string) $blocked->json('message'));
        $this->assertDatabaseCount('ea_signatures', 0);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa', 1);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/signatures', $payload)
            ->assertOk()
            ->assertJsonPath('signature.month', 12);
        $this->assertDatabaseCount('ea_signatures', 1);
    }
}
