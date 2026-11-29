<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Enums\UserRole;
use App\Models\EaEntry;
use App\Models\EaWarehouseEntry;
use App\Models\Setting;
use App\Services\SettingResolver;
use App\Support\BrandRegistry;

/**
 * EAR · Zahlartenabgleich (EUE-005/122, #139/#141).
 *
 * Die Startsaldi werden über die echte Route `PUT /api/management/ea/settings/
 * payment-opening-balances` geschrieben; der Test prüft damit auch die
 * Verdrahtung inkl. `management`/`super_admin` aus `routes/api.php`.
 */
class EaPaymentReconciliationApiTest extends EaBookkeepingTestCase
{
    private const SETTING_OPENING = 'ea_payment_opening_balances';

    private const SETTING_SOLL = 'ea_payment_soll';

    private const SETTING_CORRECTIONS = 'ea_payment_corrections';

    public function test_payment_reconciliation_requires_authentication(): void
    {
        $this->getJson('/api/management/ea/payment-reconciliation?year=2026')
            ->assertUnauthorized();
    }

    public function test_opening_balances_are_stored_per_brand_and_read_back(): void
    {
        // #139 / EUE-005: bisher hart null im gepinnten Artefakt.
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings/payment-opening-balances', [
                'balances' => ['Bankkonto' => 12345, 'Bar' => 5000],
            ])
            ->assertOk()
            ->assertJsonPath('success', true)
            ->assertJsonPath('balances.Bankkonto', 12345);

        $this->assertSame(
            Brand::B2B,
            Setting::where('key', self::SETTING_OPENING)->value('brand'),
        );

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $cash = collect($response->json('methods'))->firstWhere('method', 'Bar');
        $this->assertSame(12345, $bank['opening_balance_cents']);
        $this->assertSame(12345, $bank['closing_balance_cents']);
        $this->assertSame(5000, $cash['opening_balance_cents']);
        $this->assertSame(5000, $cash['closing_balance_cents']);
    }

    public function test_empty_opening_balance_stays_null_and_counts_as_zero(): void
    {
        // #139: leere Eingabe → null → 0 wie Excels N().
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings/payment-opening-balances', [
                'balances' => ['Bankkonto' => null, 'Bar' => 0],
            ])
            ->assertOk();

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $cash = collect($response->json('methods'))->firstWhere('method', 'Bar');
        $this->assertNull($bank['opening_balance_cents']);
        $this->assertSame(0, $bank['closing_balance_cents']);
        $this->assertSame(0, $cash['opening_balance_cents']);
        $this->assertSame(0, $cash['closing_balance_cents']);
    }

    public function test_opening_balance_writes_are_super_admin_only_and_validate_known_methods(): void
    {
        $this->withHeaders($this->bearer($this->tokenFor()))
            ->putJson('/api/management/ea/settings/payment-opening-balances', [
                'balances' => ['Bankkonto' => 1],
            ])
            ->assertForbidden();

        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings/payment-opening-balances', [
                'balances' => ['Unbekannt' => 100],
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('balances.Unbekannt');

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/settings/payment-opening-balances', [
                'balances' => ['Bankkonto' => 1.5],
            ])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('balances.Bankkonto');
    }

    public function test_a_foreign_brand_opening_balance_is_never_fallen_back_to(): void
    {
        // EUE-005: Startsaldi sind Autorität pro Brand — kein rp-Fallback.
        Setting::updateOrCreate(
            ['key' => self::SETTING_OPENING, 'brand' => self::OTHER_BRAND],
            ['value' => json_encode(['Bankkonto' => 999999])],
        );

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $this->assertNull($bank['opening_balance_cents']);
        $this->assertStringNotContainsString('999999', (string) json_encode($response->json()));
    }

    public function test_flows_use_gross_amounts_and_keep_monthly_balances(): void
    {
        // #141 / EUE-122: e_brutto/a_brutto statt des betrieblichen Anteils.
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'income', 'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040',
            'payment_method' => 'Bankkonto', 'business_share' => 50,
            'amount_cents' => 100000, 'business_amount_cents' => 50000,
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 6, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Büro', 'category' => 'Büro', 'e1a_code' => '9230',
            'payment_method' => 'Bankkonto', 'business_share' => 20,
            'amount_cents' => 25000, 'business_amount_cents' => 5000,
        ]);

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $this->assertSame(100000, $bank['months'][4]['in_cents']);
        $this->assertSame(0, $bank['months'][4]['out_cents']);
        $this->assertSame(100000, $bank['months'][4]['closing_cents']);
        $this->assertSame(25000, $bank['months'][5]['out_cents']);
        $this->assertSame(75000, $bank['months'][5]['balance_cents']);
        $this->assertSame(75000, $bank['closing_balance_cents']);
    }

    public function test_web_counts_only_we_receipts_and_unassigned_entries_get_a_rest_row(): void
    {
        // #141 / EUE-122: WEB nur bei WE*, keine Doppelzählung mit A; Restzeile.
        $brand = BrandRegistry::currentId();

        foreach ([
            ['Bankkonto', 'income', 40000],
            [null, 'income', 7000],
            ['Unbekannt', 'expense', 3000],
        ] as [$method, $direction, $amount]) {
            EaEntry::create([
                'brand' => $brand, 'year' => 2026, 'month' => 3, 'day' => 5,
                'direction' => $direction, 'kind_type' => 'Buchung', 'category' => 'Buchung', 'e1a_code' => '9040',
                'payment_method' => $method, 'business_share' => 100,
                'amount_cents' => $amount, 'business_amount_cents' => $amount,
            ]);
        }

        foreach ([['WE-1', 9000], ['RE-1', 12000]] as [$receipt, $amount]) {
            EaWarehouseEntry::create([
                'brand' => $brand, 'year' => 2026, 'month' => 3, 'day' => 5,
                'description' => 'Ware', 'supplier' => 'Lieferant',
                'expense_kind' => 'Waren', 'amount_cents' => $amount,
                'business_share' => 100, 'receipt_no' => $receipt,
            ]);
        }

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk()->assertJsonCount(3, 'methods');
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $rest = collect($response->json('methods'))->firstWhere('method', 'Ohne Zahlart');
        $this->assertSame(40000, $bank['months'][2]['in_cents']);
        $this->assertSame(0, $bank['months'][2]['out_cents']);
        $this->assertSame(7000, $rest['months'][2]['in_cents']);
        // 3000 A ohne gültige Zahlart + 9000 WE, aber nicht die 12000 RE-Zeile.
        $this->assertSame(12000, $rest['months'][2]['out_cents']);
        $this->assertSame(-5000, $rest['closing_balance_cents']);
    }

    public function test_soll_presence_drives_the_e14_status_not_the_opening_balance(): void
    {
        // #141 / #190: Status aus den getrennten E/A-SOLL-Werten, nicht aus der
        // Anwesenheit eines Startsaldos oder aus der Korrektur.
        $brand = BrandRegistry::currentId();

        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'income', 'kind_type' => 'Honorar', 'category' => 'Honorar', 'e1a_code' => '9040',
            'payment_method' => 'Bankkonto', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 6,
            'direction' => 'expense', 'kind_type' => 'Büro', 'category' => 'Büro', 'e1a_code' => '9230',
            'payment_method' => 'Bankkonto', 'business_share' => 100,
            'amount_cents' => 25000, 'business_amount_cents' => 25000,
        ]);

        $resolver = app(SettingResolver::class);
        $resolver->set(self::SETTING_OPENING, json_encode(['Bankkonto' => 10000]));
        $resolver->set(self::SETTING_SOLL, json_encode([
            'Bankkonto' => [
                'income' => ['5' => 100000, '6' => 90000, '7' => 80000],
                'expense' => ['5' => 25000, '6' => 70000, '7' => 80000],
            ],
        ]));
        $resolver->set(self::SETTING_CORRECTIONS, json_encode([
            'Bankkonto' => ['6' => 5000],
        ]));

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');
        $cash = collect($response->json('methods'))->firstWhere('method', 'Bar');

        $this->assertSame('✓✓', $bank['months'][4]['status']);
        $this->assertSame(0, $bank['months'][4]['income_delta_cents']);
        $this->assertSame(0, $bank['months'][4]['expense_delta_cents']);
        // Die Korrektur bleibt im Saldo, senkt aber nicht den ✓✓-Status.
        $this->assertSame(90000, $bank['months'][5]['closing_cents']);
        $this->assertSame('E-Fehler Δ -900,00 € · A-Fehler Δ -700,00 €', $bank['months'][5]['status']);
        $this->assertSame('E-Fehler Δ -900,00 € · A-Fehler Δ -700,00 €', $bank['status']);
        // Ohne SOLL kein Status — auch nicht wegen eines gesetzten Startsaldos.
        $this->assertSame('', $cash['status']);
        foreach ($cash['months'] as $month) {
            $this->assertSame('', $month['status']);
            $this->assertNull($month['soll_income_cents']);
            $this->assertNull($month['soll_expense_cents']);
            $this->assertNull($month['income_delta_cents']);
            $this->assertNull($month['expense_delta_cents']);
        }
    }

    public function test_only_income_soll_gives_a_single_check_and_no_expense_delta(): void
    {
        // #190 / ZA!E9: nur die Einnahmenseite hat ein SOLL; die A-Seite bleibt
        // ohne Abweichung und ohne Statusbeitrag.
        app(SettingResolver::class)->set(self::SETTING_SOLL, json_encode([
            'Bankkonto' => [
                'income' => ['5' => 0, '6' => 5000],
            ],
        ]));

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');

        $this->assertSame('✓', $bank['months'][4]['status']);
        $this->assertSame(0, $bank['months'][4]['income_delta_cents']);
        $this->assertNull($bank['months'][4]['soll_expense_cents']);
        $this->assertNull($bank['months'][4]['expense_delta_cents']);

        $this->assertSame('E-Fehler Δ -50,00 €', $bank['months'][5]['status']);
        $this->assertSame(-5000, $bank['months'][5]['income_delta_cents']);
        $this->assertNull($bank['months'][5]['expense_delta_cents']);
        $this->assertSame('E-Fehler Δ -50,00 €', $bank['status']);
        $this->assertSame(5000, $bank['soll_income_cents']);
        $this->assertSame(0, $bank['soll_expense_cents']);
        $this->assertSame(-5000, $bank['income_delta_cents']);
        $this->assertSame(0, $bank['expense_delta_cents']);
    }

    public function test_both_solls_with_a_correction_keep_double_check_and_separate_deltas(): void
    {
        // #190 / ZA!E12+E14: zwei SOLL-Werte, getrennte E/A-Deltas und ✓✓ trotz
        // Korrektur; einseitige Fehler bleiben als E-Fehler/A-Fehler sichtbar.
        $brand = BrandRegistry::currentId();

        foreach ([['income', 100000], ['expense', 25000]] as [$direction, $amount]) {
            EaEntry::create([
                'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
                'direction' => $direction, 'kind_type' => 'Buchung', 'category' => 'Buchung',
                'e1a_code' => '9040', 'payment_method' => 'Bankkonto', 'business_share' => 100,
                'amount_cents' => $amount, 'business_amount_cents' => $amount,
            ]);
        }

        $resolver = app(SettingResolver::class);
        $resolver->set(self::SETTING_SOLL, json_encode([
            'Bankkonto' => [
                'income' => ['5' => 100000, '6' => 5000],
                'expense' => ['5' => 25000, '6' => 25000],
            ],
        ]));
        $resolver->set(self::SETTING_CORRECTIONS, json_encode([
            'Bankkonto' => ['5' => 5000],
        ]));

        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');

        $this->assertSame('✓✓', $bank['months'][4]['status']);
        $this->assertSame(5000, $bank['months'][4]['correction_cents']);
        $this->assertSame(80000, $bank['months'][4]['closing_cents']);
        $this->assertSame(0, $bank['months'][4]['income_delta_cents']);
        $this->assertSame(0, $bank['months'][4]['expense_delta_cents']);

        $this->assertSame(
            'E-Fehler Δ -50,00 € · A-Fehler Δ -250,00 €',
            $bank['months'][5]['status'],
        );
        $this->assertSame(-5000, $bank['months'][5]['income_delta_cents']);
        $this->assertSame(-25000, $bank['months'][5]['expense_delta_cents']);
        $this->assertSame(105000, $bank['soll_income_cents']);
        $this->assertSame(50000, $bank['soll_expense_cents']);
        $this->assertSame('E-Fehler Δ -50,00 € · A-Fehler Δ -250,00 €', $bank['status']);
    }

    public function test_reconciliation_values_are_whole_cents(): void
    {
        $response = $this->withHeaders($this->bearer($this->tokenFor()))
            ->getJson('/api/management/ea/payment-reconciliation?year=2026');

        $response->assertOk();
        $bank = collect($response->json('methods'))->firstWhere('method', 'Bankkonto');

        // Ein leerer Startsaldo bleibt null; alles Übrige ist ganze Cent.
        $this->assertTrue($bank['opening_balance_cents'] === null || is_int($bank['opening_balance_cents']));
        foreach (['closing_balance_cents', 'correction_cents'] as $key) {
            $this->assertIsInt($bank[$key]);
        }
        foreach (['in_cents', 'out_cents', 'correction_cents', 'balance_cents'] as $key) {
            $this->assertIsInt($bank['months'][0][$key]);
        }
        $this->assertIsInt($response->json('year'));
    }
}
