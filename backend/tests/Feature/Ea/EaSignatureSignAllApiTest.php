<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaSignature;
use App\Support\BrandRegistry;
use Illuminate\Testing\TestResponse;

/**
 * Nachtrag zu D-97/#94: alle vollständigen, noch unsignierten Monate bis zum
 * aktuellen Monat auf einmal signieren.
 *
 * Der Vorgang ist der Nachweis-Pfad: unvollständige Monate brechen ihn nicht
 * ab, sondern werden als `skipped`/`missing_receipts` gemeldet; vorhandene
 * Signaturen bleiben unangetastet und der Aufruf ist idempotent.
 */
class EaSignatureSignAllApiTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/signatures/sign-all';

    private function entry(string $brand, int $month, string $receiptNo): void
    {
        EaEntry::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => $month,
            'day' => 4,
            'direction' => 'expense',
            'kind_type' => 'Software', 'category' => 'Software',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'receipt_no' => $receiptNo,
        ]);
    }

    private function document(string $brand, int $month, string $receiptNo): void
    {
        EaDocument::create([
            'brand' => $brand,
            'year' => 2026,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => $receiptNo.'.pdf',
            'storage_path' => 'ea/'.$brand.'/'.$receiptNo.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => str_pad($receiptNo, 64, '0'),
            'status' => 'uploaded',
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     */
    private function signAll(string $token, array $overrides = []): TestResponse
    {
        return $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, array_merge(['provider' => 'Externe Signatur', 'status' => 'signed'], $overrides));
    }

    public function test_sign_all_signs_only_complete_months_and_names_the_incomplete_one(): void
    {
        $this->travelTo('2026-11-15 09:00:00');
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->entry($brand, 1, 'JAN-1');
        $this->document($brand, 1, 'JAN-1');
        $this->entry($brand, 2, 'FEB-1');
        $this->document($brand, 2, 'FEB-1');
        $this->entry($brand, 3, 'MAERZ-1');

        // Ein abgeschlossener Monat ist kein Hindernis: die Signatur ist der
        // Nachweis, nicht eine Buchung.
        EaMonthlyReport::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5,
            'status' => 'closed', 'closed_at' => now(),
        ]);

        $response = $this->signAll($token)->assertOk();

        // Januar bis November; der unvollständige März bleibt offen.
        $response->assertJsonPath('count', 10);

        $createdMonths = array_map(
            static fn (array $signature): int => (int) $signature['month'],
            $response->json('created'),
        );
        $this->assertSame([1, 2, 4, 5, 6, 7, 8, 9, 10, 11], $createdMonths);

        $skipped = $response->json('skipped');
        $this->assertCount(1, $skipped);
        $this->assertSame(3, $skipped[0]['month']);
        $this->assertSame('missing_receipts', $skipped[0]['reason']);
        $this->assertSame(['MAERZ-1'], $skipped[0]['missing_receipts']);

        $this->assertSame(10, EaSignature::forCurrentBrand()->count());
        $this->assertSame(0, EaSignature::forCurrentBrand()->whereNull('signed_at')->count());
        $this->assertSame(10, EaAuditLog::where('action', 'signed')->count());
        $this->assertDatabaseMissing('ea_signatures', [
            'brand' => $brand, 'year' => 2026, 'month' => 3,
        ]);
    }

    public function test_preview_lists_the_plan_without_writing_a_signature(): void
    {
        $this->travelTo('2026-11-15 09:00:00');
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->entry($brand, 1, 'JAN-1');
        $this->document($brand, 1, 'JAN-1');
        $this->entry($brand, 2, 'FEB-OHNE');

        $response = $this->withHeaders($this->bearer($token))
            ->getJson(self::URL.'?year=2026')
            ->assertOk()
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('count', 10);

        /** @var list<array<string, mixed>> $months */
        $months = $response->json('months');
        $this->assertCount(11, $months);
        $this->assertSame(
            ['month' => 1, 'action' => 'create', 'reason' => null],
            $months[0],
        );
        $this->assertSame('skip', $months[1]['action']);
        $this->assertSame('missing_receipts', $months[1]['reason']);
        $this->assertSame(1, $months[1]['count']);
        $this->assertSame(['FEB-OHNE'], $months[1]['missing_receipts']);

        // Read-only: the preview writes neither a signature nor an audit row.
        $this->assertSame(0, EaSignature::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::where('action', 'signed')->count());
    }

    public function test_sign_all_is_idempotent_on_replay(): void
    {
        $this->travelTo('2026-11-15 09:00:00');
        $token = $this->tokenFor();
        $brand = BrandRegistry::currentId();

        $this->entry($brand, 1, 'JAN-1');
        $this->document($brand, 1, 'JAN-1');
        $this->entry($brand, 3, 'MAERZ-1');

        $this->signAll($token)->assertOk()->assertJsonPath('count', 10);

        $this->signAll($token)
            ->assertOk()
            ->assertJsonPath('count', 0)
            ->assertJsonPath('created', []);

        $this->assertSame(10, EaSignature::forCurrentBrand()->count());
        $this->assertSame(10, EaAuditLog::where('action', 'signed')->count());

        $skipped = $this->signAll($token)->json('skipped');
        $reasons = [];

        foreach ($skipped as $entry) {
            $reasons[(int) $entry['month']] = $entry['reason'];
        }

        $this->assertSame('missing_receipts', $reasons[3]);
        $this->assertSame('already_signed', $reasons[1]);
        $this->assertSame('already_signed', $reasons[11]);
    }

    public function test_sign_all_is_brand_scoped_and_leaves_a_foreign_signature_untouched(): void
    {
        $this->travelTo('2026-11-15 09:00:00');
        $token = $this->tokenFor();

        $foreign = EaSignature::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 1,
            'provider' => 'FremdSign',
            'status' => 'signed',
            'signed_at' => now()->subDay(),
        ]);

        $this->signAll($token)->assertOk()->assertJsonPath('count', 11);

        $this->assertSame(2, EaSignature::where('year', 2026)->where('month', 1)->count());

        $foreign->refresh();
        $this->assertSame('FremdSign', $foreign->provider);
        $this->assertSame('signed', $foreign->status);

        $own = EaSignature::forCurrentBrand()->where('year', 2026)->where('month', 1)->firstOrFail();
        $this->assertNotSame($foreign->id, $own->id);
        $this->assertSame(12, EaSignature::count());
        $this->assertSame(11, EaAuditLog::where('action', 'signed')->count());
    }

    public function test_sign_all_covers_all_twelve_months_of_an_earlier_year(): void
    {
        $this->travelTo('2027-02-01 09:00:00');
        $token = $this->tokenFor();

        $this->signAll($token, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('count', 12);

        $this->assertSame(12, EaSignature::forCurrentBrand()->where('year', 2026)->count());
        $this->assertSame(12, EaAuditLog::where('action', 'signed')->count());
    }

    public function test_sign_all_requires_authentication_and_a_provider(): void
    {
        $this->postJson(self::URL, [])->assertUnauthorized();
        $this->getJson(self::URL.'?year=2026')->assertUnauthorized();

        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, [])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('provider');

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['provider' => 'TestSign', 'year' => 2025])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');

        $this->assertSame(0, EaSignature::count());
    }

    /** #392-F3: im Sammellauf wird der Dezember mit offener AfA übersprungen. */
    public function test_sign_all_skips_december_with_a_pending_business_depreciation(): void
    {
        $this->travelTo('2026-12-15 09:00:00');
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Dezember-Gate-Lauf',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ])->assertCreated();

        $response = $this->signAll($token, ['year' => 2026])->assertOk();

        $this->assertSame(11, (int) $response->json('count'));
        $skipped = collect($response->json('skipped'))->firstWhere('month', 12);
        $this->assertNotNull($skipped);
        $this->assertSame('pending_afa', $skipped['reason']);
        $this->assertSame(0, EaSignature::forCurrentBrand()->where('year', 2026)->where('month', 12)->count());
    }
}
