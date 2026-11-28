<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Ea\Domain\E1Statement;
use App\Ea\Domain\JournalRules;
use App\Ea\Reference\KzCatalogue;
use App\Enums\UserRole;
use App\Models\Setting;
use App\Services\Ea\EaKindService;

/**
 * EAR · KZ-Gültigkeit im Katalog (Excel-Roundtrip, D-107).
 *
 * `PUT /management/ea/kinds` nimmt nur Kennzahlen an, die im gepinnten
 * Katalog vorkommen. E1A-Codes werden nackt, E1B-Codes zwingend mit Präfix
 * (`E1B 9530`, `E1B 9460`) gespeichert; `null` bleibt für private Einnahmen
 * ausdrücklich zulässig. Ein verlorenes E1B-Präfix würde E1Statement in
 * E1A/9230 buchen (Excel-Audit, Schwere hoch).
 */
class EaKindNormalizationApiTest extends EaBookkeepingTestCase
{
    public function test_unknown_kz_is_rejected_with_a_german_field_error(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        foreach (['9999', 'Reisen, Fahrten und Diäten', 'KZ 9160 im Fließtext'] as $invalid) {
            $response = $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/kinds', [
                    'expense' => [['type' => 'Reisen', 'e1a' => $invalid, 'share_percent' => null]],
                    'income' => [['type' => 'Workshop', 'e1a' => null, 'share_percent' => null]],
                ])
                ->assertUnprocessable()
                ->assertJsonValidationErrors('expense.0.e1a');

            $this->assertStringContainsString('Kennzahl', (string) $response->json('message'));
            $this->assertDatabaseMissing('settings', ['key' => EaKindService::SETTING_KEY]);
        }
    }

    public function test_bare_codes_and_label_forms_are_normalized_to_the_canonical_code(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [
                    ['type' => 'Reisen', 'e1a' => '9160', 'share_percent' => null],
                    ['type' => 'Anlagegüter', 'e1a' => '9130 - Anlagegüter', 'share_percent' => null],
                    ['type' => 'Vermietung', 'e1a' => 'E1B 9530 - Sonstige Kosten Vermietung', 'share_percent' => null],
                ],
                'income' => [
                    ['type' => 'Honorare', 'e1a' => '9040 - Betriebseinnahmen', 'share_percent' => null],
                    ['type' => 'Mieteinnahmen', 'e1a' => 'E1B 9460 - Mieteinnahmen', 'share_percent' => null],
                ],
            ])
            ->assertOk();

        $this->assertSame(['9160', '9130', 'E1B 9530'], array_column($response->json('expense'), 'e1a'));
        $this->assertSame(['9040', 'E1B 9460'], array_column($response->json('income'), 'e1a'));
    }

    /** Excel-Audit: das E1B-Präfix muss bis in die E1-Auswertung erhalten bleiben. */
    public function test_e1b_codes_keep_the_prefix_and_are_not_booked_as_e1a_9230(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $lists = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Vermietung Ausgaben', 'e1a' => 'E1B 9530 - Sonstige Kosten Vermietung', 'share_percent' => null]],
                'income' => [['type' => 'Vermietung Einnahmen', 'e1a' => 'E1B 9460 - Mieteinnahmen', 'share_percent' => null]],
            ])
            ->assertOk()
            ->json();

        $this->assertSame('E1B 9530', $lists['expense'][0]['e1a']);
        $this->assertSame('E1B 9460', $lists['income'][0]['e1a']);
        $this->assertTrue(JournalRules::isRental($lists['income'][0]['e1a']));

        $statement = E1Statement::fromEntries([
            [
                'kind' => 'expense',
                'business_share' => 100,
                'amount_cents' => 7000,
                'business_amount_cents' => 7000,
                'e1a_code' => $lists['expense'][0]['e1a'],
            ],
            [
                'kind' => 'income',
                'business_share' => 100,
                'amount_cents' => 12000,
                'business_amount_cents' => 12000,
                'e1a_code' => $lists['income'][0]['e1a'],
            ],
        ]);

        $this->assertSame(7000, $statement['e1b']['9530'] ?? null);
        $this->assertSame(12000, $statement['e1b']['9460'] ?? null);
        $this->assertArrayNotHasKey('9530', $statement['e1a']);
        $this->assertArrayNotHasKey('9460', $statement['e1a']);
        $this->assertArrayNotHasKey('9230', $statement['e1a']);
    }

    public function test_every_pinned_kz_code_is_accepted(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);
        $catalogue = (new KzCatalogue)->all();
        $codes = array_values(array_unique(array_merge(
            $catalogue['expense_codes'],
            $catalogue['income_codes'],
            $catalogue['e1b_codes'],
        )));
        $rows = [];

        foreach ($codes as $index => $code) {
            $rows[] = ['type' => sprintf('Art %s %d', $code, $index), 'e1a' => $code, 'share_percent' => null];
        }

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => $rows,
                'income' => [['type' => 'Workshop', 'e1a' => null, 'share_percent' => null]],
            ])
            ->assertOk();

        $expected = array_map(static fn (string $code): string => in_array($code, $catalogue['e1b_codes'], true)
            ? 'E1B '.$code
            : $code, $codes);

        $this->assertSame($expected, array_column($response->json('expense'), 'e1a'));
        $this->assertContains('E1B 9530', $expected);
    }

    public function test_private_income_and_expense_may_keep_an_empty_kz(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Private Ausgaben', 'e1a' => null, 'share_percent' => 0]],
                'income' => [['type' => 'Private Einnahme', 'e1a' => null, 'share_percent' => 0]],
            ])
            ->assertOk();

        $this->assertSame([null], array_column($response->json('expense'), 'e1a'));
        $this->assertSame([null], array_column($response->json('income'), 'e1a'));
    }

    public function test_kz_normalization_does_not_touch_another_brands_saved_list(): void
    {
        Setting::create([
            'key' => EaKindService::SETTING_KEY,
            'brand' => self::OTHER_BRAND,
            'value' => json_encode([
                'expense' => [['type' => 'Fremd', 'e1a' => '9160 - Reisen, Fahrten und Diäten', 'share_percent' => null]],
                'income' => [],
            ], JSON_THROW_ON_ERROR),
        ]);

        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Eigen', 'e1a' => '9160 - Reisen, Fahrten und Diäten', 'share_percent' => null]],
                'income' => [['type' => 'Workshop', 'e1a' => null, 'share_percent' => null]],
            ])
            ->assertOk();

        $this->assertSame(['9160'], array_column($response->json('expense'), 'e1a'));

        $foreign = Setting::where('key', EaKindService::SETTING_KEY)
            ->where('brand', self::OTHER_BRAND)
            ->value('value');
        $this->assertIsString($foreign);
        $this->assertSame(
            '9160 - Reisen, Fahrten und Diäten',
            json_decode($foreign, true, 512, JSON_THROW_ON_ERROR)['expense'][0]['e1a'],
        );
    }
}
