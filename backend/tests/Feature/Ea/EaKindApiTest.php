<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\UserRole;
use App\Models\Setting;
use App\Services\Ea\EaKindService;
use App\Services\SettingResolver;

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
            ->assertJsonCount(39, 'expense')
            ->assertJsonCount(9, 'income')
            ->assertJsonPath('expense.0.type', 'Wareneinkäufe')
            ->assertJsonPath('expense.0.e1a', '9100 - Waren');
    }

    /**
     * Zusätzliche gepinnte Vorgaben: die Arten fehlen im Cleanroom-Artefakt,
     * werden aber als Default ausgeliefert. Reise-Arten tragen 9160, die
     * Einlage-Arten bleiben ohne erfundene Kennzahl (Journal-Fallback 9230).
     */
    public function test_the_additional_pinned_expense_kinds_are_served_as_defaults(): void
    {
        $token = $this->tokenFor();

        $kinds = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/kinds')
            ->assertOk()
            ->json('expense');

        $byType = array_column($kinds, null, 'type');

        foreach ([
            'Reisen/Diäten' => '9160',
            'Nächtigung' => '9160',
            'Sacheinlagen' => null,
            'Nutzungseinlagen' => null,
            'Leistungstausch' => null,
        ] as $type => $e1a) {
            $this->assertArrayHasKey($type, $byType);
            $this->assertSame($e1a, $byType[$type]['e1a']);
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
