<?php

namespace Tests\Feature;

use App\Enums\UserRole;
use App\Models\EaAsset;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaProject;
use App\Models\EaWarehouseEntry;
use App\Models\Role;
use App\Models\User;
use App\Support\BrandRegistry;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Tests\Support\AuthTokenFactory;
use Tests\TestCase;

/**
 * EAR · API-Vertrag (Portal #24, #26, #27).
 *
 * Abgedeckt: Authentifizierung, Rollen, Brand-Trennung (fremde IDs → 404),
 * Validierung (Jahr 2026, 5-%-Schritte, ganze Cent), Audit ohne Inhalte,
 * Anlagenplan und DEG-Vergleich.
 */
class EaApiTest extends TestCase
{
    use RefreshDatabase;

    private const OTHER_BRAND = 'srp';

    protected function setUp(): void
    {
        parent::setUp();
        BrandRegistry::clearCache();
    }

    private function tokenFor(string $role): string
    {
        $user = User::factory()->create(['brand' => BrandRegistry::currentId()]);
        $user->roles()->attach(Role::firstOrCreate(['name' => $role]));

        return AuthTokenFactory::forUser($user);
    }

    private function bearer(string $token): array
    {
        return ['Authorization' => "Bearer {$token}"];
    }

    public function test_reference_endpoint_requires_authentication(): void
    {
        $this->getJson('/api/management/ea/reference')->assertUnauthorized();
    }

    public function test_reference_endpoint_returns_integer_catalogues(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference');

        $response->assertOk();
        $response->assertJsonPath('business_year', 2026);
        $response->assertJsonPath('units.money', 'cents');
        $response->assertJsonCount(41, 'expense_kinds');
        $response->assertJsonCount(10, 'income_kinds');
        $response->assertJsonCount(7, 'vat_kinds');
        $response->assertJsonCount(174, 'travel.countries');
        $response->assertJsonPath('travel.domestic.day_cents', 3000);
        $response->assertJsonPath('travel.domestic.night_cents', 1700);
        $response->assertJsonCount(5, 'income_tax.stages');
        $this->assertSame(808500, $response->json('social_insurance.amounts_cents.max_bgl'));
        // EUE-051: GWG-Grenze aus dem gepinnten Katalog (1.000 € = 100000 ct).
        $response->assertJsonPath('assets.gwg_limit_cents', 100000);
    }

    /**
     * EUE-006: die Referenz liefert echte, brand-scope Projekt-IDs, damit die
     * Buchung `ea_project_id` setzen kann (die Katalogliste `projects` bleibt
     * nur eine Anzeigehilfe).
     */
    public function test_reference_exposes_brand_scoped_project_ids_for_booking(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);
        $project = EaProject::create(['brand' => BrandRegistry::currentId(), 'name' => 'Projekt A']);
        EaProject::create(['brand' => self::OTHER_BRAND, 'name' => 'Fremdprojekt']);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference');

        $response->assertOk();
        $response->assertJsonCount(1, 'ea_projects');
        $response->assertJsonPath('ea_projects.0.id', $project->id);
        $response->assertJsonPath('ea_projects.0.name', 'Projekt A');
    }

    /**
     * EUE-029: der Verwendungszähler zählt echte Journalbuchungen des Brands,
     * nicht die statischen Katalogarten.
     */
    public function test_reference_exposes_journal_usage_counts(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);
        $brand = BrandRegistry::currentId();

        // Echte Katalog-Typen aus tables.json (`ausgaben_arten`), damit der
        // Vertrag kind_type (Buchung) ↔ type (Katalog) mitgeprüft wird.
        foreach (['Wareneinkäufe', 'Wareneinkäufe', 'Rohstoffe'] as $type) {
            EaEntry::create([
                'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
                'direction' => 'expense', 'kind_type' => $type, 'business_share' => 100,
                'amount_cents' => 10000, 'business_amount_cents' => 10000,
            ]);
        }

        EaEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Wareneinkäufe', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000,
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference');

        $response->assertOk();
        $response->assertJsonPath('usage_counts.expense.Wareneinkäufe', 2);
        $response->assertJsonPath('usage_counts.expense.Rohstoffe', 1);
        $response->assertJsonPath('usage_counts.income', []);
    }

    /**
     * AUDIT-M6 / #198 — EUE-029 verlangt die Summe aus A-, AV- und
     * WEB-Verwendungen. Regression: der Zähler zählte nur `ea_entries` und
     * übersah Anlagenverzeichnis und Wareneingang.
     */
    public function test_reference_counts_expense_kind_across_a_av_and_web_with_brand_scope(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);
        $brand = BrandRegistry::currentId();

        // A: eine echte Ausgabenbuchung im Journal.
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Wareneinkäufe', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000,
        ]);

        // AV: die Art steht am Anlagegut; die AfA-Buchung selbst heißt „AfA".
        EaAsset::create([
            'brand' => $brand, 'name' => 'Kamera', 'invoice_no' => 'R-1', 'supplier' => 'Händler',
            'purchase_date' => '2026-01-15', 'cost_cents' => 200000, 'useful_life_years' => 5,
            'business_share' => 100, 'method' => 'linear', 'category' => 'Wareneinkäufe',
        ]);

        // WEB: Wareneingänge werden nicht in die Buchungen gemischt (D-83b).
        EaWarehouseEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5, 'description' => 'Ware',
            'supplier' => 'Lieferant', 'expense_kind' => 'Wareneinkäufe',
            'amount_cents' => 5000, 'business_share' => 100, 'receipt_no' => 'WE-1',
        ]);

        // E: Einnahmen zählen weiterhin nur aus dem E-Journal.
        EaEntry::create([
            'brand' => $brand, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'income', 'kind_type' => 'Dienstleistung', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000,
        ]);

        // Dieselben Belege in einer fremden Brand zählen nicht mit.
        EaEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'day' => 5,
            'direction' => 'expense', 'kind_type' => 'Wareneinkäufe', 'business_share' => 100,
            'amount_cents' => 10000, 'business_amount_cents' => 10000,
        ]);
        EaAsset::create([
            'brand' => self::OTHER_BRAND, 'name' => 'Fremdkamera', 'invoice_no' => 'R-F',
            'supplier' => 'Händler', 'purchase_date' => '2026-01-15', 'cost_cents' => 200000,
            'useful_life_years' => 5, 'business_share' => 100, 'method' => 'linear',
            'category' => 'Fremdware',
        ]);
        EaWarehouseEntry::create([
            'brand' => self::OTHER_BRAND, 'year' => 2026, 'month' => 5, 'day' => 5,
            'description' => 'Fremdware', 'supplier' => 'Lieferant', 'expense_kind' => 'Fremdware',
            'amount_cents' => 5000, 'business_share' => 100, 'receipt_no' => 'WE-F',
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference');

        $response->assertOk();
        $response->assertJsonPath('usage_counts.expense.Wareneinkäufe', 3);
        $response->assertJsonPath('usage_counts.income.Dienstleistung', 1);
        $this->assertArrayNotHasKey('Fremdware', $response->json('usage_counts.expense'));
    }

    public function test_photographer_is_rejected_by_management_scope(): void
    {
        $token = $this->tokenFor(UserRole::PHOTOGRAPHER->value);

        $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/reference')
            ->assertForbidden();
    }

    public function test_creating_an_entry_computes_the_business_amount_and_writes_an_audit_row(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/entries', [
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Software',
            // D-119: die Kategorie ist Pflicht und der Katalogname der Art.
            'category' => 'Software',
            'description' => 'Software-Abo',
            'e1a_code' => '9190',
            'business_share' => 60,
            'amount_cents' => 10000,
            'receipt_no' => 'B-1',
        ]);

        $response->assertCreated();
        $response->assertJsonPath('entry.business_amount_cents', 6000);
        $response->assertJsonPath('entry.amount_cents', 10000);
        // D-107: Kategorie und Kennzahl stammen aus derselben Katalogzeile.
        $response->assertJsonPath('entry.kind_type', 'Software');
        $response->assertJsonPath('entry.category', 'Software');
        $response->assertJsonPath('entry.e1a_code', '9190');

        $this->assertDatabaseHas('ea_entries', [
            'business_share' => 60,
            'amount_cents' => 10000,
            'business_amount_cents' => 6000,
        ]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'created',
            'subject_type' => 'ea_entry',
        ]);

        $audit = EaAuditLog::query()->firstOrFail();
        $this->assertIsArray($audit->payload);
        $this->assertSame(6000, $audit->payload['business_amount_cents']);
    }

    public function test_entry_validation_rejects_foreign_year_and_non_five_percent_share(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $base = [
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'business_share' => 60,
            'amount_cents' => 10000,
            'receipt_no' => 'B-VALIDATION-1',
        ];

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', array_merge($base, ['year' => 2025]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', array_merge($base, ['business_share' => 53]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('business_share');

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', array_merge($base, ['amount_cents' => 12.5]))
            ->assertUnprocessable()
            ->assertJsonValidationErrors('amount_cents');

        $this->assertDatabaseCount('ea_entries', 0);
    }

    public function test_updating_and_deleting_an_entry_write_their_audit_actions(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 5,
            'direction' => 'expense',
            'kind_type' => 'Software',
            'category' => 'Software',
            'description' => 'Software-Abo',
            'e1a_code' => '9190',
            'business_share' => 100,
            'amount_cents' => 10000,
            'business_amount_cents' => 10000,
            'receipt_no' => 'B-9',
        ]);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/entries/{$entry->id}", [
                'year' => 2026,
                'month' => 5,
                'day' => 6,
                'direction' => 'expense',
                'kind_type' => 'Software',
                // D-119: die Kategorie ist Pflicht und der Katalogname der Art.
                'category' => 'Software',
                'description' => 'Software-Abo korrigiert',
                'e1a_code' => '9190',
                'business_share' => 100,
                'amount_cents' => 12000,
                'receipt_no' => 'B-9',
            ])
            ->assertOk()
            ->assertJsonPath('entry.amount_cents', 12000);

        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'updated',
            'subject_type' => 'ea_entry',
            'subject_id' => $entry->id,
        ]);

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/entries/{$entry->id}")
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertSoftDeleted('ea_entries', ['id' => $entry->id]);
        $this->assertNull(EaEntry::query()->find($entry->id));
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_entry',
            'subject_id' => $entry->id,
        ]);
    }

    public function test_foreign_brand_entry_is_not_addressable(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $foreign = EaEntry::create([
            'brand' => self::OTHER_BRAND,
            'year' => 2026,
            'month' => 1,
            'direction' => 'income',
            'kind_type' => 'Dienstleistung',
            'business_share' => 100,
            'amount_cents' => 5000,
            'business_amount_cents' => 5000,
        ]);

        $this->withHeaders($this->bearer($token))
            ->putJson("/api/management/ea/entries/{$foreign->id}", [
                'year' => 2026,
                'month' => 2,
                'direction' => 'income',
                'kind_type' => 'Dienstleistung',
                'category' => 'Dienstleistung',
                'business_share' => 100,
                'amount_cents' => 5000,
            ])
            ->assertNotFound();

        $this->withHeaders($this->bearer($token))
            ->deleteJson("/api/management/ea/entries/{$foreign->id}")
            ->assertNotFound();

        $this->assertDatabaseHas('ea_entries', ['id' => $foreign->id, 'month' => 1]);
        $this->assertDatabaseMissing('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_entry',
            'subject_id' => $foreign->id,
        ]);
    }

    public function test_summary_sums_integer_cents(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        EaEntry::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 1,
            'direction' => 'income', 'kind_type' => 'Dienstleistung', 'business_share' => 100,
            'amount_cents' => 100000, 'business_amount_cents' => 100000,
        ]);
        EaEntry::create([
            'brand' => BrandRegistry::currentId(), 'year' => 2026, 'month' => 1,
            'direction' => 'expense', 'kind_type' => 'Software', 'business_share' => 50,
            'amount_cents' => 20000, 'business_amount_cents' => 10000,
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/summary?year=2026');

        $response->assertOk();
        $response->assertJsonPath('income_cents', 100000);
        $response->assertJsonPath('expense_cents', 10000);
        $response->assertJsonPath('profit_cents', 90000);
    }

    public function test_asset_plan_uses_half_year_rule_and_private_share(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Kamera',
            'invoice_no' => 'R-1',
            'supplier' => 'Fotohandel',
            'purchase_date' => '2026-08-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 80,
            'method' => 'linear',
        ]);

        $response->assertCreated();
        $response->assertJsonPath('asset.years.0.depreciation_cents', 40000);
        $response->assertJsonPath('asset.years.0.private_use_percent', 20);
        $response->assertJsonPath('asset.years.0.private_use_cents', 8000);
        $response->assertJsonPath('asset.years.0.business_use_cents', 32000);
    }

    /**
     * EUE-053/058: neue Eingaben mit einer Kategorie ohne AfA-Kennzahl oder
     * einem Kaufdatum im Zukunftsjahr lehnt #121/D-104 mit 422 ab; die
     * AfA-KZ-Whitelist kommt aus dem gepinnten Regeltext (nicht hartcodiert).
     * Für Altbestand bleiben die Hinweise Antwortfelder.
     */
    public function test_asset_exposes_pinned_afa_and_future_year_warnings(): void
    {
        $this->travelTo('2026-06-01 09:00:00');
        $token = $this->tokenFor(UserRole::ADMIN->value);
        $payload = [
            'name' => 'Drucker',
            'invoice_no' => 'R-2',
            'supplier' => 'Fotohandel',
            'purchase_date' => '2027-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'linear',
        ];

        $badCategory = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            [...$payload, 'purchase_date' => '2026-01-15', 'category' => 'Wareneinkäufe']);
        $badCategory->assertUnprocessable();
        $badCategory->assertJsonPath(
            'errors.category.0',
            'Die Kategorie ist keiner AfA-Kennzahl zugeordnet. Bitte eine Kategorie aus dem AfA-Katalog wählen.',
        );

        $future = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            [...$payload, 'category' => 'Firmen-Drucker']);
        $future->assertUnprocessable();
        $future->assertJsonPath(
            'errors.purchase_date.0',
            'Das Kaufdatum darf nicht in einem Jahr nach dem aktuellen Buchungsjahr liegen.',
        );

        // Die Whitelist akzeptiert eine echte AfA-Kategorie; im laufenden Jahr
        // entsteht weder ein EUE-053- noch ein EUE-058-Hinweis.
        $good = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            [...$payload, 'purchase_date' => '2026-01-15', 'category' => 'Firmen-Drucker']);
        $good->assertCreated();
        $goodCodes = array_column($good->json('asset.warnings'), 'code');
        $this->assertNotContains('EUE-053', $goodCodes);
        $this->assertNotContains('EUE-058', $goodCodes);

        // Altbestand: direkt angelegte Zeilen (vor #121) bleiben lesbar und
        // tragen die Hinweise unverändert als Antwortfeld.
        $legacy = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Altbestand Drucker',
            'invoice_no' => 'R-2-ALT',
            'supplier' => 'Fotohandel',
            'purchase_date' => '2027-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'linear',
            'category' => 'Wareneinkäufe',
        ]);

        $list = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $list->assertOk();
        $warnings = collect(collect($list->json('assets'))->firstWhere('id', $legacy->id)['warnings'])->keyBy('code');

        $this->assertSame('⚠ Ausgaben-Art muss zu einer AfA-Kennzahl zugeordnet sein', $warnings['EUE-053']['text']);
        $this->assertSame('⚠ Jahr liegt in der Zukunft', $warnings['EUE-058']['text']);
    }

    /**
     * EUE-058: "Jahr liegt in der Zukunft" vergleicht gegen das laufende
     * Buchungsjahr, nicht gegen das letzte gepinnte Regeljahr. In 2027 ist ein
     * 2027 gekauftes Gut kein Zukunftsfall (#121: das Zukunftsjahr selbst ist
     * bei neuen Eingaben ein 422).
     */
    public function test_eue_058_compares_the_purchase_year_with_the_current_booking_year(): void
    {
        $this->travelTo('2027-02-01 09:00:00');
        $token = $this->tokenFor(UserRole::ADMIN->value);
        $payload = [
            'name' => 'Drucker 2027',
            'invoice_no' => 'R-3',
            'supplier' => 'Fotohandel',
            'purchase_date' => '2027-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'linear',
            'category' => 'Firmen-Drucker',
        ];

        $current = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', $payload);
        $current->assertCreated();
        $this->assertNotContains('EUE-058', array_column($current->json('asset.warnings'), 'code'));

        $future = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            ...$payload,
            'name' => 'Drucker 2028',
            'invoice_no' => 'R-4',
            'purchase_date' => '2028-01-15',
        ]);
        $future->assertUnprocessable();
        $future->assertJsonPath(
            'errors.purchase_date.0',
            'Das Kaufdatum darf nicht in einem Jahr nach dem aktuellen Buchungsjahr liegen.',
        );

        // Altbestand aus der Zeit vor #121: der Hinweis bleibt als Antwortfeld
        // sichtbar, obwohl neue Eingaben mit diesem Datum abgelehnt werden.
        $legacy = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Drucker 2028 Altbestand',
            'invoice_no' => 'R-4-ALT',
            'supplier' => 'Fotohandel',
            'purchase_date' => '2028-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'method' => 'linear',
            'category' => 'Firmen-Drucker',
        ]);

        $list = $this->withHeaders($this->bearer($token))->getJson('/api/management/ea/assets');
        $list->assertOk();
        $codes = array_column(collect($list->json('assets'))->firstWhere('id', $legacy->id)['warnings'], 'code');
        $this->assertContains('EUE-058', $codes);
    }

    public function test_degressive_comparison_matches_the_pinned_example(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->getJson(
            '/api/management/ea/assets/compare?cost_cents=2000000&useful_life_years=10&degressive_rate=3000&acquisition_month=1'
        );

        $response->assertOk();
        $response->assertJsonPath('switch_recommended_year', 8);
        // #464: without the former year-10 remainder balloon, the cumulative
        // advantage through the switched plan is 56494 ct (old pin: 25804 ct).
        $response->assertJsonPath('switch_advantage_cents', 56494);
        $response->assertJsonPath('degressive.0.depreciation_cents', 600000);
        $response->assertJsonPath('linear.0.depreciation_cents', 200000);
    }

    public function test_switch_to_linear_requires_a_reason_and_is_allowed_only_once(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $tokenResponse = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => 'Drucker',
            'invoice_no' => 'R-2',
            'supplier' => 'Technik',
            'purchase_date' => '2026-01-10',
            'cost_cents' => 2000000,
            'useful_life_years' => 10,
            'business_share' => 100,
            'method' => 'degressive',
            'degressive_rate' => 3000,
        ]);

        $tokenResponse->assertCreated();
        $id = $tokenResponse->json('asset.id');

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/assets/{$id}/switch-to-linear", ['year' => 2026])
            ->assertUnprocessable();

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/assets/{$id}/switch-to-linear", ['year' => 2033, 'reason' => 'Linear ist ab Jahr 8 günstiger'])
            ->assertOk();

        $this->withHeaders($this->bearer($token))
            ->postJson("/api/management/ea/assets/{$id}/switch-to-linear", ['year' => 2034, 'reason' => 'Nochmal'])
            ->assertUnprocessable();

        $this->assertDatabaseHas('ea_audit_logs', ['action' => 'switched_to_linear', 'subject_type' => 'ea_asset']);
    }

    public function test_vat_calculation_returns_the_eight_kennzahlen_and_zahllast(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/vat/calc', [
            'year' => 2026,
            'month' => 5,
            'small_business_income_cents' => 125000,
            'reverse_charge_cents' => 2000,
            'ig_bases_cents' => ['20' => 100000, '10' => 50000, '13' => 30000, '49' => 10000],
        ]);

        $response->assertOk();
        $response->assertJsonPath('kz.000', 125000);
        $response->assertJsonPath('kz.016', 125000);
        $response->assertJsonPath('kz.057', 2000);
        $response->assertJsonPath('kz.070', 190000);
        $response->assertJsonPath('kz.zahllast', 31390);
    }

    public function test_vat_calculation_rejects_a_rule_only_year(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/vat/calc', [
            'year' => 2025,
            'month' => 5,
        ])->assertUnprocessable();
    }

    public function test_bookable_years_are_accepted_by_summary_and_vat(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        foreach ([2026, 2027] as $year) {
            $this->withHeaders($this->bearer($token))
                ->getJson('/api/management/ea/summary?year='.$year)
                ->assertOk()
                ->assertJsonPath('year', $year);

            $this->withHeaders($this->bearer($token))
                ->postJson('/api/management/ea/vat/calc', ['year' => $year, 'month' => 5])
                ->assertOk()
                ->assertJsonPath('year', $year);
        }
    }

    public function test_travel_calculation_uses_pinned_rates_and_the_business_units(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/travel/calc', [
            'year' => 2026,
            'vehicle' => 'Privatauto',
            'kilometres' => 100,
            'passengers' => 0,
            'country' => 'Österreich',
            'days' => 2,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 50,
        ]);

        // Issue #285: der übermittelte Prozentanteil ist superseded; nur die
        // Geschäftseinheiten bestimmen den betrieblichen Betrag.
        $response->assertOk();
        $response->assertJsonPath('kilometre_cents', 5000);
        $response->assertJsonPath('day_cents', 6000);
        $response->assertJsonPath('night_cents', 3400);
        $response->assertJsonPath('total_cents', 14400);
        $response->assertJsonPath('business_cents', 14400);
        $response->assertJsonPath('business_share', 100);
    }

    public function test_travel_calculation_rejects_a_rule_only_year_without_a_server_error(): void
    {
        // 2024/2025 sind reine Regeljahre und kein Buchungsjahr. Der Request
        // endet in der 422 der Jahresregel und nicht in einem 500 aus dem
        // Regel-Lookup (Vorjahresvergleiche und AfA lesen 2024/2025 weiterhin).
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/travel/calc', [
            'year' => 2025,
            'month' => 6,
            'vehicle' => 'Motorrad',
            'kilometres' => 100,
            'passengers' => 0,
            'country' => 'Österreich',
            'days' => 1,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 100,
        ]);

        $response->assertStatus(422);
        $response->assertJsonValidationErrors('year');
        $this->assertStringContainsString('Buchungsjahre ab 2026', (string) $response->json('message'));
        $this->assertStringNotContainsString('unlesbarer Parameterwert', json_encode($response->json()));
    }

    public function test_income_tax_calculation_applies_allowance_and_tariff(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/est/calc', [
            'year' => 2026,
            'profit_cents' => 5000000,
        ]);

        $response->assertOk();
        $response->assertJsonPath('basic_allowance_cents', 495000);
        $response->assertJsonPath('taxable_cents', 4505000);
        $this->assertGreaterThan(0, $response->json('income_tax_cents'));
        $this->assertCount(5, $response->json('stages'));
    }

    public function test_travel_calculation_rejects_an_unknown_country(): void
    {
        $token = $this->tokenFor(UserRole::ADMIN->value);

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/travel/calc', [
            'year' => 2026,
            'vehicle' => 'Privatauto',
            'kilometres' => 100,
            'country' => 'Atlantis',
            'days' => 2,
            'meals' => 0,
            'with_receipts' => true,
            'business_share' => 50,
        ])->assertUnprocessable();
    }
}
