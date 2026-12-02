<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;
use App\Models\Setting;
use App\Services\Ea\EaKindService;
use App\Services\SettingResolver;
use PHPUnit\Framework\Attributes\DataProvider;

/**
 * EAR · GET/PUT /management/ea/kinds (Portal #80/#81).
 *
 * Die gepinnten Referenztabellen sind der Fallback für Brands ohne eigene
 * Liste; eine gespeicherte Liste unter `ea_kinds` ist vollständig und
 * autoritativ — sie ersetzt die Vorgabe, statt sie zu ergänzen. Schreiben darf
 * nur `super_admin`.
 */
class EaKindApiTest extends EaBookkeepingTestCase
{
    public function test_kinds_require_authentication(): void
    {
        $this->getJson('/api/management/ea/kinds')->assertUnauthorized();
    }

    public function test_index_returns_the_default_kinds_for_a_management_role(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->assertJsonCount(41, 'expense')
            ->assertJsonCount(10, 'income')
            ->assertJsonPath('expense.0.type', 'Wareneinkäufe')
            ->assertJsonPath('expense.0.e1a', '9100 - Waren');
    }

    /**
     * Zusätzliche gepinnte Vorgaben (D-114): die Arten fehlen im
     * Cleanroom-Artefakt, werden aber als Default ausgeliefert. Reise-Arten
     * tragen 9160; Sacheinlagen und Nutzungseinlagen tragen die AfA-Kennzahl
     * 9130 mit 60 % Betriebsanteil, Leistungstausch in beiden Richtungen
     * 9040 — sie fallen nicht mehr auf 9230/100 % zurück.
     */
    public function test_the_additional_pinned_expense_kinds_are_served_as_defaults(): void
    {
        $token = $this->tokenFor();

        $lists = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->json();
        $byType = array_column($lists['expense'], null, 'type');

        foreach ([
            'Reisen/Diäten' => ['9160', null],
            'Nächtigung' => ['9160', null],
            'Sacheinlagen' => ['9130', 60],
            'Nutzungseinlagen' => ['9130', 60],
            'Leistungstausch' => ['9040', 60],
        ] as $type => [$e1a, $share]) {
            $this->assertArrayHasKey($type, $byType);
            $this->assertSame($e1a, $byType[$type]['e1a']);
            $this->assertSame($share, $byType[$type]['share_percent']);
        }

        // Regression D-114: die Einlage-Arten bleiben reine Ausgaben; nur der
        // Leistungstausch steht mit 9040 in beiden Listen. Die AfA-Zuordnung
        // der Einlagen ist oben bereits exakt auf 9130 geprüft.
        $incomeByType = array_column($lists['income'], null, 'type');
        $this->assertArrayNotHasKey('Sacheinlagen', $incomeByType);
        $this->assertArrayNotHasKey('Nutzungseinlagen', $incomeByType);
        $this->assertSame('Leistungstausch', $incomeByType['Leistungstausch']['type'] ?? null);
        $this->assertSame('9040', $incomeByType['Leistungstausch']['e1a']);
        $this->assertSame('9040', $byType['Leistungstausch']['e1a']);
    }

    /** #236: die fotografischen Zusatzarten tragen AfA-Kennzahl und Nutzungsdauer-Vorgabe. */
    public function test_reference_offers_the_photo_kinds_with_their_default_life_years(): void
    {
        $token = $this->tokenFor();

        $reference = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference')
            ->assertOk()
            ->json();

        $byType = array_column($reference['expense_kinds'], null, 'type');

        foreach ([
            'Kameras' => ['9130', 5],
            'Objektive' => ['9130', 8],
        ] as $type => [$e1a, $life]) {
            $this->assertArrayHasKey($type, $byType);
            $this->assertSame($e1a, $byType[$type]['e1a']);
            $this->assertSame($life, $byType[$type]['default_life_years']);
            $this->assertNull($byType[$type]['share_percent']);
        }
    }

    public function test_super_admin_saves_kinds_and_the_reference_endpoint_exposes_them(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [
                    ['type' => 'Wareneinkäufe', 'e1a' => '9100 - Waren', 'share_percent' => 100],
                    ['type' => 'Kamerazubehör', 'e1a' => '9130 - Anlagegüter', 'share_percent' => 50],
                ],
                'income' => [
                    ['type' => 'Workshop', 'e1a' => '9040 - Sonstige', 'share_percent' => null],
                ],
            ])
            ->assertOk()
            ->assertJsonCount(2, 'expense')
            ->assertJsonCount(1, 'income')
            ->assertJsonPath('expense.0.type', 'Wareneinkäufe')
            ->assertJsonPath('expense.0.share_percent', 100)
            ->assertJsonPath('expense.1.type', 'Kamerazubehör')
            ->assertJsonPath('income.0.type', 'Workshop');

        $reference = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference');

        $reference->assertOk();

        $expenseTypes = array_column($reference->json('expense_kinds'), 'type');
        $this->assertSame(['Wareneinkäufe', 'Kamerazubehör'], $expenseTypes);
        // #236: auch die neuen Zusatzarten kommen nicht neben eine gespeicherte
        // Liste zurück — der Brand sieht genau seine eigenen Zeilen.
        $this->assertNotContains('Kameras', $expenseTypes);
        $this->assertNotContains('Objektive', $expenseTypes);

        $incomeTypes = array_column($reference->json('income_kinds'), 'type');
        $this->assertSame(['Workshop'], $incomeTypes);

        $wareneinkaeufe = array_values(array_filter(
            $reference->json('expense_kinds'),
            static fn (array $kind): bool => $kind['type'] === 'Wareneinkäufe',
        ));
        $this->assertCount(1, $wareneinkaeufe);
        $this->assertSame(100, $wareneinkaeufe[0]['share_percent']);
    }

    /**
     * Ein umbenannter Eintrag darf den alten gepinnten Namen nicht als zweite
     * Zeile stehen lassen; ein ausgelassener Vorgabewert verschwindet.
     */
    public function test_a_saved_list_replaces_the_defaults_instead_of_extending_them(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [
                    ['type' => 'Werkzeug', 'e1a' => null, 'share_percent' => null],
                ],
                'income' => [
                    ['type' => 'Private Entnahme', 'e1a' => null, 'share_percent' => null],
                ],
            ])
            ->assertOk()
            ->assertJsonCount(1, 'expense')
            ->assertJsonCount(1, 'income')
            ->assertJsonPath('expense.0.type', 'Werkzeug');

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk();

        $this->assertSame(['Werkzeug'], array_column($response->json('expense'), 'type'));
        $this->assertSame(['Private Entnahme'], array_column($response->json('income'), 'type'));
        // Der ausgelassene Vorgabewert ist wirklich weg und nicht als
        // zweite Zeile neben dem neuen Namen stehen geblieben.
        $this->assertNotContains('Wareneinkäufe', array_column($response->json('expense'), 'type'));
        // Auch die zusätzlichen gepinnten Defaults gelten nur ohne gespeicherte
        // Liste; eine gespeicherte Brand-Liste ist vollständig autoritativ.
        $this->assertNotContains('Reisen/Diäten', array_column($response->json('expense'), 'type'));
    }

    public function test_two_brands_keep_their_own_lists(): void
    {
        // Der Katalog liest strikt `(key, brand)` ohne den rp-Fallback des
        // SettingResolvers: eine gespeicherte Fremdliste leckt nicht in die
        // aktive Brand-Liste und wird von `save()` nicht überschrieben.
        Setting::create([
            'key' => EaKindService::SETTING_KEY,
            'brand' => 'srp',
            'value' => json_encode([
                'expense' => [['type' => 'Kamera S', 'e1a' => null, 'share_percent' => null]],
                'income' => [],
            ], JSON_THROW_ON_ERROR),
        ]);

        $kinds = app(EaKindService::class);
        $kinds->save([
            'expense' => [['type' => 'Kamera R', 'e1a' => null, 'share_percent' => null]],
            'income' => [],
        ]);

        $this->assertSame(['Kamera R'], array_column($kinds->lists()['expense'], 'type'));

        $foreign = Setting::where('key', EaKindService::SETTING_KEY)->where('brand', 'srp')->value('value');
        $this->assertIsString($foreign);
        $foreignLists = json_decode($foreign, true, 512, JSON_THROW_ON_ERROR);
        $this->assertIsArray($foreignLists);
        $this->assertSame(['Kamera S'], array_column($foreignLists['expense'], 'type'));
    }

    public function test_a_plain_admin_cannot_save_kinds(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', ['expense' => [], 'income' => []])
            ->assertForbidden();

        $this->assertDatabaseMissing('settings', ['key' => 'ea_kinds']);
    }

    public function test_duplicate_kinds_in_one_direction_are_rejected_case_insensitively(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [
                    ['type' => 'Software', 'e1a' => null, 'share_percent' => null],
                    ['type' => '  software  ', 'e1a' => null, 'share_percent' => null],
                ],
                'income' => [],
            ])
            ->assertUnprocessable();

        $this->assertDatabaseMissing('settings', ['key' => 'ea_kinds']);
    }

    public function test_invalid_share_steps_are_rejected(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Software', 'e1a' => null, 'share_percent' => 33]],
                'income' => [],
            ])
            ->assertUnprocessable();
    }

    /**
     * Vorgabe-Nutzungsdauer je Kategorie: ein gespeicherter Wert kommt als
     * ganze Zahl zurück, auch für E1B-Kennzahlen (`E1B 9500`) — dort wird das
     * Präfix nur für die AfA-Prüfung abgestreift, gespeichert bleibt es.
     */
    public function test_default_life_years_roundtrip_through_put_and_get(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [
                    ['type' => 'Kamerazubehör', 'e1a' => '9130 - Anlagegüter', 'share_percent' => null, 'default_life_years' => 7],
                    ['type' => 'Fahrzeug', 'e1a' => 'E1B 9500', 'share_percent' => null, 'default_life_years' => 9],
                ],
                'income' => [
                    ['type' => 'Workshop', 'e1a' => '9040 - Betriebseinnahmen', 'share_percent' => null, 'default_life_years' => null],
                ],
            ])
            ->assertOk()
            ->assertJsonPath('expense.0.default_life_years', 7)
            ->assertJsonPath('expense.1.default_life_years', 9)
            ->assertJsonPath('income.0.default_life_years', null);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk();

        $this->assertSame([7, 9], array_column($response->json('expense'), 'default_life_years'));
        $this->assertSame('9130', $response->json('expense.0.e1a'));
        $this->assertSame('E1B 9500', $response->json('expense.1.e1a'));
    }

    /** Eine Nutzungsdauer ist nur an AfA-Kennzahlen sinnvoll, nicht an jeder Ausgabe. */
    public function test_default_life_years_on_a_non_afa_expense_kind_is_rejected(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        foreach (['9100 - Waren', null] as $e1a) {
            $response = $this->withHeaders($this->bearer($token))
                ->putJson('/api/management/ea/kinds', [
                    'expense' => [['type' => 'Waren', 'e1a' => $e1a, 'share_percent' => null, 'default_life_years' => 5]],
                    'income' => [['type' => 'Workshop', 'e1a' => null, 'share_percent' => null]],
                ])
                ->assertUnprocessable();

            $this->assertSame(
                'expense[0].default_life_years: eine Vorgabe-Nutzungsdauer ist nur bei AfA-Kennzahlen (9130, 9134, 9135, 9500) zulässig.',
                $response->json('message'),
            );
        }

        $this->assertDatabaseMissing('settings', ['key' => EaKindService::SETTING_KEY]);
    }

    /**
     * Auch eine AfA-Kennzahl macht aus einer Einnahme kein Anlagegut: die
     * Richtung entscheidet, nicht nur der Code.
     */
    public function test_default_life_years_on_an_income_kind_is_rejected(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Wareneinkäufe', 'e1a' => '9100 - Waren', 'share_percent' => null]],
                'income' => [['type' => 'Vermietung', 'e1a' => 'E1B 9135', 'share_percent' => null, 'default_life_years' => 5]],
            ])
            ->assertUnprocessable();

        $this->assertSame(
            'income[0].default_life_years: eine Vorgabe-Nutzungsdauer ist nur bei AfA-Kennzahlen (9130, 9134, 9135, 9500) zulässig.',
            $response->json('message'),
        );
        $this->assertDatabaseMissing('settings', ['key' => EaKindService::SETTING_KEY]);
    }

    /** @return array<string, array{0: mixed}> */
    public static function invalidDefaultLifeProvider(): array
    {
        return [
            'below minimum' => [1],
            'above maximum' => [100],
            'zero' => [0],
            'negative' => [-5],
            'numeric string' => ['7'],
            'fraction' => [7.5],
            'boolean' => [true],
        ];
    }

    #[DataProvider('invalidDefaultLifeProvider')]
    public function test_default_life_years_must_be_a_whole_number_between_2_and_99(mixed $life): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Kamerazubehör', 'e1a' => '9130 - Anlagegüter', 'share_percent' => null, 'default_life_years' => $life]],
                'income' => [['type' => 'Workshop', 'e1a' => null, 'share_percent' => null]],
            ])
            ->assertUnprocessable();

        $this->assertSame(
            'expense[0].default_life_years muss eine ganze Zahl zwischen 2 und 99 sein oder null.',
            $response->json('message'),
        );
        $this->assertDatabaseMissing('settings', ['key' => EaKindService::SETTING_KEY]);
    }

    /** Gepinnte Vorgaben tragen nur eine ausdrücklich angegebene Nutzungsdauer (#236). */
    public function test_pinned_defaults_carry_only_explicit_default_life_years(): void
    {
        $token = $this->tokenFor();

        $lists = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->json();

        foreach (array_merge($lists['expense'], $lists['income']) as $row) {
            $this->assertArrayHasKey('default_life_years', $row);
            $expected = match ($row['type']) {
                'Kameras' => 5,
                'Objektive' => 8,
                default => null,
            };
            $this->assertSame($expected, $row['default_life_years'], $row['type']);
        }
    }

    /** Legacy-Zeilen ohne den Schlüssel lesen als null: fail soft beim Lesen, streng beim Schreiben. */
    public function test_legacy_saved_rows_without_the_key_read_as_null(): void
    {
        Setting::create([
            'key' => EaKindService::SETTING_KEY,
            'brand' => 'rp',
            'value' => json_encode([
                'expense' => [['type' => 'Altbestand', 'e1a' => '9130 - Anlagegüter', 'share_percent' => null]],
                'income' => [['type' => 'Alte Einnahme', 'e1a' => null, 'share_percent' => null]],
            ], JSON_THROW_ON_ERROR),
        ]);

        $token = $this->tokenFor();

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->assertJsonPath('expense.0.type', 'Altbestand')
            ->assertJsonPath('expense.0.default_life_years', null)
            ->assertJsonPath('income.0.default_life_years', null);

        $this->assertArrayHasKey('default_life_years', $response->json('expense.0'));
        $this->assertArrayHasKey('default_life_years', $response->json('income.0'));
    }

    public function test_the_same_kind_may_exist_in_both_directions(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Material', 'e1a' => null, 'share_percent' => null]],
                'income' => [['type' => 'Material', 'e1a' => null, 'share_percent' => null]],
            ])
            ->assertOk();

        $this->assertDatabaseHas('settings', ['key' => 'ea_kinds']);
    }

    public function test_a_brand_without_its_own_list_never_inherits_another_brands_list(): void
    {
        // Review-Runde 2/F7: `SettingResolver::get()` fällt auf rp zurück. Für
        // Kataloge wäre damit rp's gespeicherte Liste die Vorgabe jeder anderen
        // Marke — `getForBrand()` liest dagegen nur die eigene Zeile.
        $this->assertNull(app(SettingResolver::class)
            ->getForBrand(EaKindService::SETTING_KEY, 'srp'));

        Setting::create([
            'key' => EaKindService::SETTING_KEY,
            'brand' => 'rp',
            'value' => json_encode([
                'expense' => [['type' => 'Nur RP', 'e1a' => null, 'share_percent' => null]],
                'income' => [],
            ], JSON_THROW_ON_ERROR),
        ]);

        $resolver = app(SettingResolver::class);
        $this->assertSame('Nur RP', json_decode(
            (string) $resolver->get(EaKindService::SETTING_KEY), true, 512, JSON_THROW_ON_ERROR,
        )['expense'][0]['type']);
        $this->assertNull($resolver->getForBrand(EaKindService::SETTING_KEY, 'srp'));
    }

    /** D-110: das Artefakt bleibt gepinnt, die Vorgaben kommen bereinigt aus der Serviceschicht. */
    public function test_default_names_have_no_private_share_suffix_and_carry_the_business_share(): void
    {
        $token = $this->tokenFor();

        $kinds = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->json('expense');

        $byType = array_column($kinds, null, 'type');

        foreach ([
            'Laptop' => 60,
            'Drucker' => 60,
            'Internetzugang' => 50,
            'Handyvertrag' => 40,
        ] as $type => $share) {
            $this->assertArrayHasKey($type, $byType);
            $this->assertSame($share, $byType[$type]['share_percent']);
        }

        $types = array_column($kinds, 'type');

        foreach ([
            'Laptop 40% privat',
            'Drucker 40% privat',
            'Internetzugang 50% privat',
            'Handyvertrag 60% privat',
        ] as $legacy) {
            $this->assertNotContains($legacy, $types);
        }
    }

    /** D-110: alte Namen bleiben Auflösungsaliase, aber keine Auswahloptionen. */
    public function test_legacy_names_resolve_to_their_direction_without_appearing_in_the_selection(): void
    {
        $kinds = app(EaKindService::class);

        foreach ([
            'Laptop 40% privat' => 'expense',
            '  LAPTOP 40% PRIVAT  ' => 'expense',
            'Internetzugang 50% privat' => 'expense',
            'Handyvertrag 60% privat' => 'expense',
        ] as $name => $direction) {
            $this->assertSame($direction, $kinds->directionFor($name));
            $resolved = $kinds->resolveKind($name);
            $this->assertIsArray($resolved);
            $this->assertSame($direction, $resolved['direction']);
            $this->assertNotSame($name, $resolved['type']);
        }

        $this->assertSame([
            'direction' => 'expense',
            'type' => 'Laptop',
            'e1a' => '9130 - Anlagegüter',
        ], $kinds->resolveKind('Laptop 40% privat'));

        $this->assertSame('expense', $kinds->directionFor('Laptop'));
        $this->assertNull($kinds->directionFor('Eine unbekannte Art'));

        $lists = $kinds->lists();
        $types = array_merge(
            array_column($lists['expense'], 'type'),
            array_column($lists['income'], 'type'),
        );

        foreach (['Laptop 40% privat', 'Internetzugang 50% privat', 'Handyvertrag 60% privat'] as $legacy) {
            $this->assertNotContains($legacy, $types);
        }
    }

    /** D-111: gespeicherte Listen sind autoritativ; Entfernen ist kein Backfill. */
    public function test_a_saved_list_is_authoritative_and_does_not_restore_removed_defaults(): void
    {
        $token = $this->tokenFor(UserRole::SUPER_ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/kinds', [
                'expense' => [['type' => 'Werkzeug', 'e1a' => null, 'share_percent' => null]],
                'income' => [['type' => 'Private Einnahme', 'e1a' => null, 'share_percent' => 0]],
            ])
            ->assertOk();

        $this->assertSame(['Werkzeug'], array_column($response->json('expense'), 'type'));
        $this->assertSame(['Private Einnahme'], array_column($response->json('income'), 'type'));

        $kinds = app(EaKindService::class);
        $this->assertSame(['Werkzeug'], array_column($kinds->lists()['expense'], 'type'));

        // Der entfernte Default taucht nicht wieder auf …
        $this->assertNull($kinds->directionFor('Laptop'));
        // … aber der Legacy-Name löst alte Buchungen und CSV-Zeilen weiter auf.
        $this->assertSame('expense', $kinds->directionFor('Laptop 40% privat'));
    }
}
