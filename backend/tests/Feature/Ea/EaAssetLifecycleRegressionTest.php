<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAuditLog;
use App\Models\EaEntry;
use App\Models\EaSignature;
use App\Support\BrandRegistry;

/**
 * Regressionsfälle um den automatischen Entnahme-Lebenszyklus eines
 * Anlageguts (Portal #59, #85, #91).
 *
 * Die Entnahme bei Anschaffung hängt (#384) am stabilen `external_id` aus
 * Anlagegut-ID, Positionsschlüssel und Kaufjahr, nicht an einem Fremdschlüssel.
 * Ändern, Löschen und Gruppen-Sync müssen die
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
     * #211/#384: die Belegnummer ist schreibgeschützt. Ein Client darf sie über das
     * Update nicht ändern; die Entnahme bleibt über dieselbe Nummer idempotent.
     * Der frühere Regressionsfall (Aufräumen mit neuer Nummer, alte Buchung
     * blieb stehen) ist damit strukturell ausgeschlossen. #384: eine
     * mitgelieferte Nummer wird beim Anlegen verworfen — `ANG-…` vergibt erst
     * die Abschlussvorbereitung, und erst diese Nummer ist geschützt.
     */
    public function test_the_invoice_number_is_immutable_and_the_entnahme_stays(): void
    {
        $asset = $this->createAsset('Belegwechsel-Gut', 70, '2026-05-04', 'LIFE-ALT-1');

        $this->assertNull($asset->fresh()->invoice_no);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertNull(EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail()->receipt_no);
        $this->assertDatabaseMissing('ea_entries', ['receipt_no' => 'LIFE-ALT-1']);

        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1);
        $assigned = $asset->fresh()->invoice_no;
        $this->assertSame('ANG-2026-0001', $assigned);
        $this->assertSame($assigned, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail()->receipt_no);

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
        $response->assertJsonPath('asset.invoice_no', $assigned);
        $response->assertJsonPath('asset.entnahme.done', true);

        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entries);
        $this->assertSame($assigned, $entries->first()->receipt_no);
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

        // #384: Gut und Entnahme entstehen ohne Nummer; `ANG-…`/`receipt_no`
        // zieht erst die Abschlussvorbereitung nach.
        $this->assertNull($current->fresh()->invoice_no);
        $entries = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->get();
        $this->assertCount(1, $entries);
        $this->assertNull($entries->first()->receipt_no);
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

        // #384: die Entnahme hängt am stabilen `external_id`, nicht an einer
        // (noch nicht vergebenen) Belegnummer.
        $entnahme = EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail();
        $this->assertNull($entnahme->receipt_no);
        $this->assertSame('entnahme:'.$asset->id.':-:2026', $entnahme->external_id);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id)
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_assets', ['id' => $asset->id]);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSoftDeleted('ea_entries', ['id' => $entnahme->id]);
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
     * D-136: eine reine Signaturerfassung ohne gespeicherte Monats-PDF ist kein
     * Nachweis. Der Stamm bleibt änderbar; die unveränderliche Belegnummer
     * hält die automatische Entnahme, und es gibt keine Dirty-Markierung.
     */
    public function test_a_signature_only_month_allows_master_changes_and_deleting_the_automatic_entnahme(): void
    {
        $asset = $this->createAsset('Signiertes Gut', 70, '2026-05-04', 'LIFE-SIGN-1');

        // #384: die mitgelieferte Nummer wird verworfen; die Vorbereitung
        // vergibt `ANG-…` und zieht sie in die Entnahme nach — erst sie ist
        // die unveränderliche Nummer dieses Falls.
        $this->assertNull($asset->fresh()->invoice_no);
        $this->withHeaders($this->bearer($this->token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 5])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1);
        $assigned = $asset->fresh()->invoice_no;
        $this->assertSame('ANG-2026-0001', $assigned);

        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$asset->id,
            $this->payload([
                'name' => 'Umbenannt',
                'invoice_no' => 'LIFE-SIGN-2',
                'purchase_date' => '2026-05-04',
                'business_share' => 70,
            ]),
        )->assertOk();

        $fresh = $asset->refresh();
        $this->assertSame('Umbenannt', $fresh->name);
        // Die in der Vorbereitung vergebene Rechnungsnummer ist auf dem Stamm
        // unveränderlich; die Entnahme bleibt deshalb an ihr hängen.
        $this->assertSame($assigned, $fresh->invoice_no);
        $this->assertSame(1, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSame($assigned, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->firstOrFail()->receipt_no);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id)
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_assets', ['id' => $asset->id]);
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('kind_type', 'Entnahme')->count());
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    /**
     * D-136: eine Entnahme im signierten Monat verhindert das Löschen nicht
     * mehr. Stamm, Jahreszeilen und Entnahme werden zusammen entfernt; der
     * Abschluss bleibt unangetastet, weil ohne Nachweis-PDF kein Dirty-Eintrag
     * entsteht. Die gebuchten-Jahre-Sperre des Controllers bleibt davon
     * unberührt.
     */
    public function test_deleting_an_asset_with_an_entnahme_in_a_signature_only_month_is_allowed(): void
    {
        // Ungebuchtes Gut mit Entnahme im Juni; der Juni wird erst danach
        // signiert, damit der Anlagepfad selbst noch läuft.
        $asset = $this->createAsset('Löschsperre-Gut', 70, '2026-06-10', 'LIFE-DEL-LOCK-JUNI');
        // #384: Suche über den stabilen Schlüssel statt über eine Nummer,
        // die es vor der Vorbereitung nicht gibt.
        $entry = EaEntry::forCurrentBrand()
            ->where('external_id', 'entnahme:'.$asset->id.':-:2026')
            ->firstOrFail();
        $this->assertNull($entry->receipt_no);

        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 6,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        $this->withHeaders($this->bearer($this->token))
            ->deleteJson('/api/management/ea/assets/'.$asset->id)
            ->assertOk()
            ->assertJsonPath('success', true);

        $this->assertDatabaseMissing('ea_assets', ['id' => $asset->id]);
        $this->assertDatabaseMissing('ea_asset_years', ['ea_asset_id' => $asset->id]);
        $this->assertSoftDeleted('ea_entries', ['id' => $entry->id]);
        $this->assertDatabaseHas('ea_audit_logs', [
            'action' => 'deleted',
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
        ]);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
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
     * D-136: die Monatssperre entfällt auch für neue und umgezielte Entnahmen.
     * Der Guard löst den Zielmonat weiterhin über den Anlagepfad auf; ohne
     * gespeicherte Nachweis-PDF markiert er ihn jedoch nicht dirty.
     */
    public function test_a_signature_only_month_allows_creating_or_retargeting_an_entnahme(): void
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
        )->assertCreated();
        // #384: gefunden wird über `external_id`; die Nummer bleibt bis zur
        // Vorbereitung leer (mitgeliefertes `LIFE-LOCK-NEW` wird verworfen).
        $newEntry = EaEntry::forCurrentBrand()
            ->where('external_id', 'entnahme:'.$created->json('asset.id').':-:2026')
            ->firstOrFail();
        $this->assertNull($newEntry->receipt_no);
        $this->assertSame(6, (int) $newEntry->month);

        // Ein reines Privatgut hat keine Entnahme. Der Sprung auf 70 % würde
        // das Verzeichnis wechseln; das bleibt über den Update-Pfad gesperrt —
        // jetzt aber wegen des Scope-Guards, nicht wegen der Monatssperre.
        $private = $this->createAsset('Privatgut', 0, '2026-05-04', 'LIFE-LOCK-0');
        $privateUpdate = $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$private->id,
            $this->payload([
                'name' => 'Privatgut',
                'invoice_no' => 'LIFE-LOCK-0',
                'purchase_date' => '2026-06-10',
                'business_share' => 70,
            ]),
        );
        $privateUpdate->assertUnprocessable();
        $this->assertStringContainsString('Verzeichnis', (string) $privateUpdate->json('error'));
        $this->assertSame(0, (int) $private->refresh()->business_share);
        $this->assertSame(0, EaEntry::forCurrentBrand()
            ->where('external_id', 'entnahme:'.$private->id.':-:2026')->count());

        // Die vorhandene Entnahme liegt im offenen Mai; das neue Kaufdatum
        // zielt auf den signierten Juni und wird dorthin umgeplant.
        $business = $this->createAsset('Mischgut', 70, '2026-05-04', 'LIFE-LOCK-MAY');
        $this->withHeaders($this->bearer($this->token))->putJson(
            '/api/management/ea/assets/'.$business->id,
            $this->payload([
                'name' => 'Mischgut',
                'invoice_no' => 'LIFE-LOCK-MAY',
                'purchase_date' => '2026-06-10',
                'business_share' => 70,
            ]),
        )->assertOk();
        $entry = EaEntry::forCurrentBrand()
            ->where('external_id', 'entnahme:'.$business->id.':-:2026')
            ->firstOrFail();
        $this->assertNull($entry->receipt_no);
        $this->assertSame(6, (int) $entry->month);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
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
