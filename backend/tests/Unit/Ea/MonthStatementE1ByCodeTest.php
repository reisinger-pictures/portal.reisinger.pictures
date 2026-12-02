<?php

declare(strict_types=1);

namespace Tests\Unit\Ea;

use App\Ea\Domain\E1Statement;
use App\Ea\Domain\MonthStatement;
use PHPUnit\Framework\TestCase;

/** EUE-099/100/116 — Per-KZ-Werte erreichen die Monatsansicht. */
class MonthStatementE1ByCodeTest extends TestCase
{
    public function test_e1_by_code_is_additive_to_the_existing_statement(): void
    {
        $view = MonthStatement::build(2026, 5, [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 100000, 'month' => 5],
            ['kind' => 'expense', 'code' => '9100', 'amount_cents' => 30000, 'month' => 5],
            ['kind' => 'income', 'code' => 'E1B 9460', 'amount_cents' => 50000, 'month' => 5],
        ]);

        foreach (['year', 'month', 'lines', 'totals', 'checks', 'social_insurance', 'income_tax', 'report', 'signature', 'hint'] as $key) {
            $this->assertArrayHasKey($key, $view);
        }

        $this->assertSame([
            E1Statement::GROUP_E1A => [
                '9040' => ['income_cents' => 100000, 'expense_cents' => 0],
                '9100' => ['income_cents' => 0, 'expense_cents' => 30000],
            ],
            E1Statement::GROUP_E1B => [
                '9460' => ['income_cents' => 50000, 'expense_cents' => 0],
            ],
        ], $view['e1_by_code']);
    }

    public function test_e1_by_code_contains_only_the_selected_month(): void
    {
        $view = MonthStatement::build(2026, 6, [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 100000, 'month' => 5],
            ['kind' => 'income', 'code' => '9050', 'amount_cents' => 70000, 'month' => 6],
        ]);

        $this->assertSame(
            ['9050' => ['income_cents' => 70000, 'expense_cents' => 0]],
            $view['e1_by_code'][E1Statement::GROUP_E1A],
        );
    }

    /** #252: eine Kennzahl auf beiden Seiten wird aus der Buchung, nicht aus dem Code getrennt. */
    public function test_one_code_booked_as_income_and_expense_fills_both_sides(): void
    {
        $view = MonthStatement::build(2026, 5, [
            ['kind' => 'income', 'code' => '9040', 'business_amount_cents' => 12000, 'month' => 5],
            ['kind' => 'expense', 'code' => '9040', 'business_amount_cents' => 7505, 'month' => 5],
        ]);

        $this->assertSame([
            '9040' => ['income_cents' => 12000, 'expense_cents' => 7505],
        ], $view['e1_by_code'][E1Statement::GROUP_E1A]);
        $this->assertSame([], $view['e1_by_code'][E1Statement::GROUP_E1B]);
    }

    /** #252: die Saldi der Zeilen ergeben denselben Gewinn wie ZA und die ESt-Kachel. */
    public function test_code_saldos_match_the_zwischenergebnis_and_the_tax_profit(): void
    {
        $view = MonthStatement::build(2026, 5, [
            ['kind' => 'income', 'code' => '9040', 'amount_cents' => 100000, 'month' => 5],
            ['kind' => 'expense', 'code' => '9100', 'amount_cents' => 30000, 'month' => 5],
        ]);

        $saldo = 0;

        foreach ($view['e1_by_code'][E1Statement::GROUP_E1A] as $amounts) {
            $saldo += $amounts['income_cents'] - $amounts['expense_cents'];
        }

        $za = null;

        foreach ($view['checks'] as $check) {
            if ($check['code'] === 'ZA') {
                $za = $check;

                break;
            }
        }

        $this->assertNotNull($za);
        $this->assertSame(70000, $saldo);
        $this->assertSame(70000, $view['income_tax']['profit_cents']);
        $this->assertTrue($za['ok']);
        $this->assertStringContainsString('700,00 €', $za['message']);
    }
}
