<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\VatReturnService;
use InvalidArgumentException;
use PHPUnit\Framework\TestCase;

/** EAR · USt-Voranmeldung aus Buchungen (EUE-082 … EUE-088). */
class VatReturnServiceTest extends TestCase
{
    /** @return list<array<string, mixed>> */
    private function entries(): array
    {
        return [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 125000, 'month' => 5],
            ['kind' => 'expense', 'code' => '9230', 'amount_cents' => 2000, 'month' => 5, 'vat_kind' => 'Reverse Charge 20 %'],
            ['kind' => 'expense', 'code' => '9130', 'amount_cents' => 100000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 20 %'],
            ['kind' => 'expense', 'code' => '9130', 'amount_cents' => 50000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 10 %'],
            ['kind' => 'expense', 'code' => '9130', 'amount_cents' => 30000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 13 %'],
            ['kind' => 'expense', 'code' => '9130', 'amount_cents' => 10000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 4,9 %'],
        ];
    }

    /** EUE-082 … EUE-086 */
    public function test_eight_kennzahlen_and_zahllast(): void
    {
        $result = VatReturnService::forMonth($this->entries());
        $kenn = $result['kennzahlen'];

        $this->assertSame(VatReturnService::CODES, array_map('strval', array_keys($kenn)));
        $this->assertSame(125000, $kenn['000']);
        $this->assertSame(125000, $kenn['016']);
        $this->assertSame(400, $kenn['057']);
        $this->assertSame(190000, $kenn['070']);
        $this->assertSame(100000, $kenn['072']);
        $this->assertSame(50000, $kenn['073']);
        $this->assertSame(30000, $kenn['008']);
        $this->assertSame(10000, $kenn['125']);
        // 400 + 20 % von 100000 + 10 % von 50000 + 13 % von 30000 + 4,9 % von 10000.
        $this->assertSame(29790, $result['zahllast_cents']);
        $this->assertFalse($result['empty']);
    }

    /** EUE-085 — die Basis ist der Bruttobetrag, nicht Netto- oder Betriebsanteil. */
    public function test_ig_base_is_the_gross_amount_not_a_net_amount(): void
    {
        $entry = ['kind' => 'expense', 'code' => '9130', 'amount_cents' => 119000, 'month' => 5, 'vat_kind' => 'IG-Erwerb 20 %'];
        $result = VatReturnService::forMonth([$entry]);

        $this->assertSame(119000, $result['kennzahlen']['072']);
        $this->assertSame(23800, $result['zahllast_cents']);

        $shared = VatReturnService::forMonth([$entry + [
            'business_share' => 50,
            'business_amount_cents' => 59500,
        ]]);

        $this->assertSame($result['kennzahlen'], $shared['kennzahlen']);
        $this->assertSame($result['zahllast_cents'], $shared['zahllast_cents']);
    }

    /** EUE-084/085 — 50 % Betriebsanteil ändert keine Kennzahl und keine Zahllast. */
    public function test_business_share_does_not_change_kennzahlen_or_zahllast(): void
    {
        $full = VatReturnService::forMonth($this->vatEntries(100));
        $half = VatReturnService::forMonth($this->vatEntries(50));

        $this->assertSame($full['kennzahlen'], $half['kennzahlen']);
        $this->assertSame($full['zahllast_cents'], $half['zahllast_cents']);
        $this->assertSame(400, $half['kennzahlen']['057']);
        $this->assertSame(190000, $half['kennzahlen']['070']);
        $this->assertSame(100000, $half['kennzahlen']['072']);
        $this->assertSame(50000, $half['kennzahlen']['073']);
        $this->assertSame(30000, $half['kennzahlen']['008']);
        $this->assertSame(10000, $half['kennzahlen']['125']);
        $this->assertSame(29790, $half['zahllast_cents']);
    }

    /** @return list<array<string, mixed>> */
    private function vatEntries(int $share): array
    {
        $entries = [];

        foreach ([
            'Reverse Charge 20 %' => 2000,
            'IG-Erwerb 20 %' => 100000,
            'IG-Erwerb 10 %' => 50000,
            'IG-Erwerb 13 %' => 30000,
            'IG-Erwerb 4,9 %' => 10000,
        ] as $vatKind => $amount) {
            $entries[] = [
                'kind' => 'expense',
                'code' => '9130',
                'amount_cents' => $amount,
                'business_amount_cents' => intdiv($amount * $share, 100),
                'business_share' => $share,
                'month' => 5,
                'vat_kind' => $vatKind,
            ];
        }

        return $entries;
    }

    /** EUE-034 — Mieteinnahmen erhöhen nicht KZ 016/000. */
    public function test_rental_income_is_excluded_from_kz_016(): void
    {
        $entries = $this->entries();
        $entries[] = ['kind' => 'income', 'code' => 'E1B 9460', 'amount_cents' => 50000, 'month' => 5];

        $kenn = VatReturnService::forMonth($entries)['kennzahlen'];

        $this->assertSame(125000, $kenn['016']);
        $this->assertSame(125000, $kenn['000']);
    }

    /** EUE-087 — Monate zu Quartalen und Jahr, leere Gruppen bleiben leer. */
    public function test_quarterly_and_yearly_sums(): void
    {
        $entries = [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 10000, 'month' => 1],
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 20000, 'month' => 2],
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 30000, 'month' => 3],
            ['kind' => 'expense', 'code' => '9230', 'amount_cents' => 1000, 'month' => 5, 'vat_kind' => 'Reverse Charge 20 %'],
        ];

        $result = VatReturnService::forYear(2026, $entries);

        $this->assertCount(12, $result['months']);
        $this->assertSame(60000, $result['quarters'][1]['000']);
        $this->assertSame(200, $result['quarters'][2]['057']);
        $this->assertNull($result['quarters'][3]['000']);
        $this->assertSame(60000, $result['year_totals']['000']);
        $this->assertSame(200, $result['year_totals']['057']);
    }

    /**
     * EUE-085/087 — die Rundung erfolgt pro Monat und Steuersatz, nicht auf
     * der Jahresbasis: 1 ct + 20 ct zu 4,9 % ergibt 21 ct Basis, aber 0 ct
     * Zahllast (jeweils 0 ct), nicht 1 ct aus 21 × 49/1000.
     */
    public function test_yearly_zahllast_sums_monthly_floored_terms(): void
    {
        $result = VatReturnService::forYear(2026, [
            ['kind' => 'expense', 'amount_cents' => 1, 'month' => 1, 'vat_kind' => 'IG-Erwerb 4,9 %'],
            ['kind' => 'expense', 'amount_cents' => 20, 'month' => 2, 'vat_kind' => 'IG-Erwerb 4,9 %'],
        ]);

        $this->assertSame(21, $result['year_totals']['125']);
        $this->assertSame(21, $result['year_totals']['070']);
        $this->assertSame(0, $result['year_totals']['zahllast']);
        $this->assertSame(1, $result['months'][1]['125']);
        $this->assertSame(20, $result['months'][2]['125']);
    }

    /** EUE-086 — Zahllast wird gegen null abgerundet (9 ct × 10 % → 0 ct). */
    public function test_zahllast_truncates_toward_zero(): void
    {
        $nine = VatReturnService::forMonth([
            ['kind' => 'expense', 'amount_cents' => 9, 'vat_kind' => 'IG-Erwerb 10 %'],
        ]);
        $nineteen = VatReturnService::forMonth([
            ['kind' => 'expense', 'amount_cents' => 19, 'vat_kind' => 'IG-Erwerb 10 %'],
        ]);

        $this->assertSame(9, $nine['kennzahlen']['070']);
        $this->assertSame(0, $nine['zahllast_cents']);
        $this->assertSame(19, $nineteen['kennzahlen']['070']);
        $this->assertSame(1, $nineteen['zahllast_cents']);
    }

    /** EUE-001 — unterhalb des ältesten Regeljahres wird abgewiesen. */
    public function test_a_year_before_the_first_rule_year_is_rejected(): void
    {
        $this->expectException(InvalidArgumentException::class);
        VatReturnService::forYear(2023, []);
    }

    /** EUE-087 und keine Float-Geldwerte. */
    public function test_empty_month_stays_blank_and_has_no_floats(): void
    {
        $result = VatReturnService::forMonth([]);

        $this->assertTrue($result['empty']);
        $this->assertNull($result['zahllast_cents']);

        foreach ($result['kennzahlen'] as $cents) {
            $this->assertNull($cents);
        }

        $filled = VatReturnService::forMonth($this->entries());

        foreach ([...$filled['kennzahlen'], $filled['zahllast_cents']] as $cents) {
            $this->assertIsInt($cents);
        }
    }
}
