<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaEntry;
use App\Support\BrandRegistry;

/**
 * EAR · POST /vat/calc — acht Kennzahlen, Zahllast, Quartale und die beiden
 * Erklärungsblöcke (EUE-082 … EUE-088).
 */
class EaVatApiTest extends EaBookkeepingTestCase
{
    public function test_calc_requires_authentication(): void
    {
        $this->postJson('/api/management/ea/vat/calc', ['year' => 2026, 'month' => 5])->assertUnauthorized();
    }

    public function test_calc_returns_two_explanation_blocks_alongside_the_kz(): void
    {
        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/vat/calc', [
            'year' => 2026,
            'month' => 5,
            'small_business_income_cents' => 10000,
            'ig_bases_cents' => ['20' => 5000],
        ]);

        $response->assertOk();

        foreach (['000', '016', '057', '070', '072', '073', '008', '125'] as $code) {
            $this->assertArrayHasKey($code, $response->json('kz'));
        }

        $response->assertJsonPath('kz.016', 10000)
            ->assertJsonPath('zahllast_cents', 1000)
            ->assertJsonPath('quarters.2.016', 10000)
            ->assertJsonPath('year_totals.016', 10000)
            ->assertJsonPath('erklaerung.voranmeldung.title', '1. Umsatzsteuervoranmeldung')
            ->assertJsonPath('erklaerung.erklaerung.title', '2. Umsatzsteuererklärung');

        $voranmeldung = $response->json('erklaerung.voranmeldung');
        $erklaerung = $response->json('erklaerung.erklaerung');

        $this->assertStringContainsString('EUE-088', (string) $voranmeldung['text']);
        $this->assertSame($voranmeldung['text'], $erklaerung['text']);
        // EUE-088: Block 1 = Monatswerte, Block 2 = Jahressummen (AD5:AD14/AD20).
        $this->assertSame($response->json('kz'), $voranmeldung['kz']);
        $this->assertSame($response->json('year_totals'), $erklaerung['kz']);
        $this->assertSame($response->json('year_totals.zahllast'), $erklaerung['zahllast_cents']);
    }

    /** RT-4 — USt-Basis und Zahllast bleiben bei 50 % Betriebsanteil unverändert. */
    public function test_month_vat_is_identical_at_half_and_full_business_share(): void
    {
        $token = $this->tokenFor();
        $amounts = [
            'Reverse Charge 20 %' => 2000,
            'IG-Erwerb 20 %' => 100000,
            'IG-Erwerb 10 %' => 50000,
            'IG-Erwerb 13 %' => 30000,
            'IG-Erwerb 4,9 %' => 10000,
        ];

        foreach ([5 => 50, 6 => 100] as $month => $share) {
            foreach ($amounts as $vatKind => $cents) {
                EaEntry::create([
                    'brand' => BrandRegistry::currentId(),
                    'year' => 2026,
                    'month' => $month,
                    'day' => 5,
                    'direction' => 'expense',
                    'kind_type' => $vatKind,
                    'e1a_code' => '9130',
                    'business_share' => $share,
                    'amount_cents' => $cents,
                    'business_amount_cents' => intdiv($cents * $share, 100),
                    'vat_kind' => $vatKind,
                ]);
            }
        }

        $headers = $this->bearer($token);
        $half = $this->withHeaders($headers)->getJson('/api/management/ea/month?year=2026&month=5')->assertOk()->json();
        $full = $this->withHeaders($headers)->getJson('/api/management/ea/month?year=2026&month=6')->assertOk()->json();

        $this->assertSame($full['vat']['kennzahlen'], $half['vat']['kennzahlen']);
        $this->assertSame($full['vat']['zahllast_cents'], $half['vat']['zahllast_cents']);
        $this->assertSame($full['totals']['vat_cents'], $half['totals']['vat_cents']);
        $this->assertSame(190000, $half['vat']['kennzahlen']['070']);
        $this->assertSame(29790, $half['vat']['zahllast_cents']);
    }

    public function test_unknown_year_is_rejected(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->postJson('/api/management/ea/vat/calc', ['year' => 2025, 'month' => 5])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');
    }
}
