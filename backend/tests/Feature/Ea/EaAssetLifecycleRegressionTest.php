<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Models\EaSignature;
use App\Support\BrandRegistry;

/**
 * Regressionsfälle um den automatischen Entnahme-Lebenszyklus eines
 * Anlageguts (Portal #59, #85, #91).
 *
 * Die Entnahme bei Anschaffung hängt an Belegnummer und Positionsschlüssel,
 * nicht an einem Fremdschlüssel. Ändern, Löschen und Gruppen-Sync müssen die
 * vorhandene Buchung deshalb gezielt ersetzen statt eine zweite anzulegen oder
 * eine verwaiste Einnahme zu hinterlassen.
 */
class EaAssetLifecycleRegressionTest extends EaBookkeepingTestCase
{
    private string $token;

    protected function setUp(): void
    {
        parent::setUp();
        $this->token = $this->tokenFor();
    }

    /**
     * #211: die Belegnummer ist schreibgeschützt. Ein Client darf sie über das
     * Update nicht ändern; die Entnahme bleibt über dieselbe Nummer idempotent.
     * Der frühere Regressionsfall (Aufräumen mit neuer Nummer, alte Buchung
     * blieb stehen) ist damit strukturell ausgeschlossen.
     */
    public function test_the_invoice_number_is_immutable_and_the_entnahme_stays(): void
    {
        $asset = $this->createAsset('Belegwechsel-Gut', 70, '2026-05-04', 'LIFE-ALT-1');

        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertDatabaseHas('ea_entries', ['receipt_no' => 'LIFE-ALT-1', 'kind_type' => 'Entnahme', 'category' => 'Entnahme']);

        $response = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Belegwechsel-Gut',
                'invoice_no' => 'LIFE-NEU-1',
                'purchase_date' => '2026-05-04',
                'business_share' => 70,
            ]),
        );

        $response->assertOk();
        $response->assertJsonPath('asset.invoice_no', 'LIFE-ALT-1');
        $response->assertJsonPath('asset.entnahme.done', true);

        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entries);
        $this->assertSame('LIFE-ALT-1', $entries->first()->receipt_no);
        // 240000 ct × 30 % privat = 72000 ct.
        $this->assertSame(72000, (int) $entries->first()->amount_cents);
        $this->assertDatabaseMissing('ea_entries', ['receipt_no' => 'LIFE-NEU-1']);
    }

    /**
     * #85/#91: das Kaufdatum ist frei, das Journal beginnt aber mit den
     * Buchungsjahren. Ein Altbestand von 2022 erzeugt keine Einnahme in einem
     * Regeljahr, das kein anderer Schreibpfad akzeptiert.
     */
    public function test_an_acquisition_before_the_booking_years_creates_no_entnahme(): void
    {
        $old = $this->createAsset('Altbestand-Gut', 70, '2022-05-04', 'LIFE-ALT-2');

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        // Der AfA-Plan folgt weiterhin dem Kaufdatum.
        $this->assertSame([2022, 2023, 2024], $old->years()->pluck('year')->all());

        $current = $this->createAsset('Neugut-2026', 70, '2026-05-04', 'LIFE-NEU-2');

        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entries);
        $this->assertSame('LIFE-NEU-2', $entries->first()->receipt_no);
        $this->assertSame(72000, (int) $entries->first()->amount_cents);
        $this->assertSame(2026, (int) $entries->first()->year);
        $this->assertSame(5, (int) $entries->first()->month);
        $this->assertSame('business', $current->scope);
    }

    /**
     * Portal #91: das Löschen des Stamms ließ die automatische Entnahme als
     * verwaiste Einnahme stehen (kein Fremdschlüssel in `ea_entries`).
     */
    public function test_deleting_an_asset_removes_its_automatic_entnahme(): void
    {
        $asset = $this->createAsset('Löschgut', 70, '2026-05-04', 'LIFE-DEL-1');

        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id)
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_assets', ['id' => $asset->id]);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertDatabaseMissing('ea_entries', ['receipt_no' => 'LIFE-DEL-1']);
    }

    /**
     * Portal #57/#91: die Gruppen-Entnahme summiert die Kosten der Mitglieder.
     * Nach dem Löschen eines Mitglieds muss sie sinken und mit dem letzten
     * Mitglied ganz verschwinden.
     */
    public function test_deleting_group_members_recalculates_the_group_entnahme(): void
    {
        $groupId = $this->createGroup('Lösch-Set', 60);
        $first = $this->createAsset('Set-Objektiv', 80, '2026-05-04', 'LIFE-GRP-1', 240000);
        $second = $this->createAsset('Set-Blende', 80, '2026-05-04', 'LIFE-GRP-2', 60000);

        foreach ([$first, $second] as $asset) {
            $this->withHeaders($this->bearer($this->token))
                ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
                ->assertOk();
        }

        $entnahme = $this->groupEntnahme($groupId);
        // 300000 ct × 40 % privat = 120000 ct.
        $this->assertSame(120000, (int) $entnahme->amount_cents);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$first->id)
            ->assertOk();

        // 60000 ct × 40 % privat = 24000 ct.
        $entnahme = $this->groupEntnahme($groupId);
        $this->assertSame(24000, (int) $entnahme->amount_cents);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$second->id)
            ->assertOk();

        // Eine geleerte Gruppe ist keine Abrechnungseinheit mehr.
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('receipt_no', 'GR-'.$groupId)
            ->where('kind_type', 'Entnahme')
            ->count());
    }

    /**
     * Portal #91: AfA- und Gruppenbuchungen sind Systembuchungen mit
     * synthetischer Belegnummer. Ihre Quelle ist der Nachweis; ein Beleg
     * entsteht dafür nie, sonst wäre jeder solche Monat unsignierbar.
     */
    public function test_system_postings_do_not_block_the_month_signature(): void
    {
        $this->entry('AV-1-2026', 'AfA', 'expense', 5);
        $this->entry('GR-7', 'Entnahme', 'income', 5);
        $this->entry('R-NORMAL', 'Material', 'expense', 5);

        $response = $this->withHeaders($this->bearer($this->token))->postJson(
            '/api/management/ea/signatures',
            ['year' => 2026, 'month' => 5, 'provider' => 'TestSign', 'status' => 'signed'],
        );

        $response->assertUnprocessable()
            ->assertJsonPath('missing_receipts', ['R-NORMAL'])
            ->assertJsonPath('count', 1);
        $this->assertDatabaseCount('ea_signatures', 0);
    }

    /**
     * Portal #91: eine signierte Monatsangabe ist Nachweis. Die automatische
     * Entnahme darf weder ersetzt noch mit dem Stamm gelöscht werden.
     */
    public function test_a_signed_month_blocks_changing_or_deleting_the_automatic_entnahme(): void
    {
        $asset = $this->createAsset('Signiertes Gut', 70, '2026-05-04', 'LIFE-SIGN-1');
        $entry = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail();

        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $update = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'LIFE-SIGN-2',
                'purchase_date' => '2026-05-04',
                'business_share' => 70,
            ]),
        );

        $update->assertUnprocessable();
        $this->assertStringContainsString('abgeschlossen oder signiert', (string) $update->json('error'));

        $fresh = $asset->refresh();
        $this->assertSame('Signiertes Gut', $fresh->name);
        $this->assertSame('LIFE-SIGN-1', $fresh->invoice_no);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSame('LIFE-SIGN-1', $entry->fresh()->receipt_no);

        $delete = $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id);

        $delete->assertUnprocessable();
        $this->assertStringContainsString('abgeschlossen oder signiert', (string) $delete->json('error'));

        $this->assertDatabaseHas('ea_assets', ['id' => $asset->id]);
        $this->assertDatabaseHas('ea_entries', ['id' => $entry->id, 'receipt_no' => 'LIFE-SIGN-1']);
    }

    /**
     * #241/P1-3: eine Entnahme im gesperrten Monat verhindert das Löschen und
     * lässt Stamm, Jahreszeilen und Entnahme unverändert. Der HTTP-Guard
     * `EnsureEaMonthWritable` greift vor `EaAssetController::destroy`, deshalb
     * trägt die 422 dessen MESSAGE statt des eng gefassten
     * `MONTH_LOCK_MESSAGE` aus dem Controller. Beide sperren denselben Monat;
     * die hier festgehaltene Antwort ist die tatsächlich client-sichtbare.
     */
    public function test_deleting_an_asset_with_an_entnahme_in_a_signed_month_is_refused(): void
    {
        // Ungebuchtes Gut mit Entnahme im Juni; der Juni wird erst danach
        // signiert, damit der Anlagepfad selbst noch läuft.
        $asset = $this->createAsset('Löschsperre-Gut', 70, '2026-06-10', 'LIFE-DEL-LOCK-JUNI');
        $assetBefore = $asset->fresh()->toArray();
        $yearsBefore = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->get()->toArray();
        $entry = EaEntry::forCurrentBrand()->where('receipt_no', 'LIFE-DEL-LOCK-JUNI')->firstOrFail();
        $entryBefore = $entry->toArray();

        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 6,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $response = $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id);

        $response->assertUnprocessable()
            ->assertJsonPath('locked', 'signed')
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', 6)
            ->assertJsonPath('error', 'Der Monat 06/2026 ist abgeschlossen oder signiert; Buchungen, Belege, Stunden, Wareneingänge und Anlagen dieses Monats sind gesperrt.');

        $this->assertSame($assetBefore, $asset->fresh()->toArray());
        $this->assertSame($yearsBefore, EaAssetYear::forCurrentBrand()->where('ea_asset_id', $asset->id)->get()->toArray());
        $this->assertSame($entryBefore, $entry->fresh()->toArray());
        $this->assertDatabaseMissing('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
    }

    /**
     * Review-Runde 2/F1: die Belege der Nutzungseinlage der Gruppe hängen an Nutzungsdauer und
     * Kaufdatum jedes Mitglieds. Eine reine Stamm-Korrektur an diesen Feldern
     * muss die Gruppe neu rechnen, sonst bleibt der alte Jahresbetrag stehen.
     */
    public function test_member_life_and_purchase_date_changes_resync_group_nutzungseinlage_belege(): void
    {
        $this->travelTo('2026-03-01 09:00:00');
        $first = $this->createAsset('Gruppengut A', 100, '2024-01-15', 'LIFE-GRP-A', 240000);
        $second = $this->createAsset('Gruppengut B', 100, '2024-01-15', 'LIFE-GRP-B', 60000);
        $groupId = $this->createGroup('Privat-Set', 30);
        foreach ([$first, $second] as $asset) {
            $this->withHeaders($this->bearer($this->token))
                ->postJson("/api/management/ea/asset-groups/{$groupId}/assets", ['asset_id' => $asset->id])
                ->assertOk();
        }

        $years = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->get();
        $this->assertSame(30000, (int) $years->first()->nutzungseinlage_beleg_cents);

        // 240000/5 + 60000/3 = 68000 ct Abschreibung, davon 30 % Beleg der Nutzungseinlage.
        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$first->id,
            $this->payload([
                'name' => 'Gruppengut A korrigiert',
                'invoice_no' => 'LIFE-GRP-A',
                'purchase_date' => '2024-01-15',
                'useful_life_years' => 5,
                'business_share' => 100,
            ]),
        )->assertOk();

        $years = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->get();
        $this->assertSame(68000, (int) $years->first()->depreciation_cents);
        $this->assertSame(20400, (int) $years->first()->nutzungseinlage_beleg_cents);

        // Ein späteres Kaufdatum verschiebt das erste Gruppenjahr.
        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$first->id,
            $this->payload([
                'name' => 'Gruppengut A korrigiert',
                'invoice_no' => 'LIFE-GRP-A',
                'purchase_date' => '2025-01-15',
                'useful_life_years' => 5,
                'business_share' => 100,
            ]),
        )->assertOk();

        // Erst wenn alle Mitglieder später gekauft wurden, beginnen die
        // Belege der Nutzungseinlage der Gruppe 2025; das zweite Gut blieb bisher auf 2024.
        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$second->id,
            $this->payload([
                'name' => 'Gruppengut B korrigiert',
                'invoice_no' => 'LIFE-GRP-B',
                'purchase_date' => '2025-01-15',
                'useful_life_years' => 3,
                'business_share' => 100,
            ]),
        )->assertOk();

        $years = EaAssetGroup::findOrFail($groupId)->years()->orderBy('year')->pluck('year')->all();
        $this->assertSame(2025, min($years));
        $this->assertNotContains(2024, $years);
    }

    /**
     * Review-Runde 2/F2: die Monatssperre darf nicht nur die vorhandene
     * Entnahme prüfen. Weder ein Neueintrag noch eine Anteilserhöhung oder
     * eine Verschiebung des Kaufdatums darf in einen signierten Monat buchen.
     */
    public function test_signed_month_blocks_creating_or_retargeting_an_entnahme(): void
    {
        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 6,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $created = $this->withHeaders($this->bearer($this->token))->postJson(
            '/api/management/ea/assets',
            $this->payload([
                'name' => 'Neues Gut im signierten Monat',
                'invoice_no' => 'LIFE-LOCK-NEW',
                'purchase_date' => '2026-06-10',
                'business_share' => 70,
            ]),
        );
        $created->assertUnprocessable();
        $this->assertStringContainsString('abgeschlossen oder signiert', (string) $created->json('error'));
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());

        // Ein reines Privatgut hat keine Entnahme; der Anteil-Wechsel erzeugt
        // eine neue Einnahme — die Sperre muss den Zielmonat des Guts prüfen.
        $private = $this->createAsset('Privatgut', 0, '2026-05-04', 'LIFE-LOCK-0');
        $increased = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$private->id,
            $this->payload([
                'name' => 'Privatgut',
                'invoice_no' => 'LIFE-LOCK-0',
                'purchase_date' => '2026-06-10',
                'business_share' => 70,
            ]),
        );
        $increased->assertUnprocessable();
        $this->assertSame(0, (int) $private->refresh()->business_share);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());

        // Die vorhandene Entnahme liegt im offenen Mai; das neue Kaufdatum
        // zielt auf den signierten Juni und darf nicht unbemerkt buchen.
        $business = $this->createAsset('Mischgut', 70, '2026-05-04', 'LIFE-LOCK-MAY');
        $moved = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$business->id,
            $this->payload([
                'name' => 'Mischgut',
                'invoice_no' => 'LIFE-LOCK-MAY',
                'purchase_date' => '2026-06-10',
                'business_share' => 70,
            ]),
        );
        $moved->assertUnprocessable();
        $entry = EaEntry::forCurrentBrand()->where('receipt_no', 'LIFE-LOCK-MAY')->firstOrFail();
        $this->assertSame(5, (int) $entry->month);
    }

    private function groupEntnahme(int $groupId): EaEntry
    {
        return EaEntry::forCurrentBrand()
            ->where('receipt_no', 'GR-'.$groupId)
            ->where('kind_type', 'Entnahme')
            ->firstOrFail();
    }

    private function entry(string $receiptNo, string $kind, string $direction, int $month): EaEntry
    {
        return EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'direction' => $direction,
            'kind_type' => $kind,
            'e1a_code' => $direction === 'income' ? '9040' : '9230',
            'business_share' => 100,
            'amount_cents' => 1000,
            'business_amount_cents' => 1000,
            'description' => 'Systembuchung '.$kind,
            'receipt_no' => $receiptNo,
        ]);
    }

    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function payload(array $overrides = []): array
    {
        return array_merge([
            'name' => 'Testgut',
            'invoice_no' => 'LIFE-TEST-1',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-05-04',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => 70,
            'method' => 'linear',
        ], $overrides);
    }

    private function createAsset(
        string $name,
        int $share,
        string $purchaseDate,
        string $invoiceNo,
        int $costCents = 240000,
    ): EaAsset {
        $response = $this->withHeaders($this->bearer($this->token))->postJson(
            '/api/management/ea/assets',
            $this->payload([
                'name' => $name,
                'invoice_no' => $invoiceNo,
                'purchase_date' => $purchaseDate,
                'business_share' => $share,
                'cost_cents' => $costCents,
            ]),
        );
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
    }

    private function createGroup(string $name, int $share): int
    {
        $response = $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/asset-groups', ['name' => $name, 'business_share' => $share]);
        $response->assertCreated();

        return (int) $response->json('group.id');
    }
}
