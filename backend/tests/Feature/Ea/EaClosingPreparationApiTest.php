<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetDirectorySwitch;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;

/** #384: Belegnummern erst in der Abschlussvorbereitung (POST statt PDF-GET). */
final class EaClosingPreparationApiTest extends EaBookkeepingTestCase
{
    private const URL = '/api/management/ea/closing-preparation';

    public function test_preparation_assigns_ne_group_ne_and_afa_once_and_is_idempotent(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Privat-Gut', 30);
        $memberA = $this->createAsset($token, 'Gruppenmitglied A', 30);
        $memberB = $this->createAsset($token, 'Gruppenmitglied B', 30);
        $groupId = $this->createGroup($token, 30);
        $this->assign($token, $groupId, $memberA);
        $this->assign($token, $groupId, $memberB);
        $business = $this->createAsset($token, 'Betriebsgut', 100, 'business');

        // Vor der Vorbereitung: keine Nummer, keine AfA-Buchung, kein Zähler.
        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertNull($this->groupRow($groupId)->nutzungseinlage_beleg_no);
        $this->assertNull($this->planRow($business)->ea_entry_id);
        $this->assertSame(0, EaNumberSequence::count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());

        $first = $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026]);
        $first->assertOk()
            ->assertJsonPath('year', 2026)
            ->assertJsonPath('month', null)
            ->assertJsonPath('prepared.ne', 1)
            ->assertJsonPath('prepared.ne_group', 1)
            ->assertJsonPath('prepared.nea', 0)
            ->assertJsonPath('prepared.afa', 1)
            // #384-B2: alle vier Güter des Kaufjahrs erhalten ihre `ANG-`Nummer.
            ->assertJsonPath('prepared.ang', 4)
            ->assertJsonPath('prepared.ia', 0)
            ->assertJsonPath('prepared.wechsel', 0)
            ->assertJsonPath('prepared.r', 0)
            // #466: je ein Sammelbeleg der Nutzungseinlagen und der Abschreibungen.
            ->assertJsonPath('prepared.ne_sammel', 1)
            ->assertJsonPath('prepared.afa_sammel', 1);

        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame('NE-2026-002', $this->groupRow($groupId)->nutzungseinlage_beleg_no);
        $entry = EaEntry::forCurrentBrand()
            ->where('receipt_no', 'AV-'.$business->id.'-2026')->firstOrFail();
        $this->assertSame(2026, (int) $entry->year);
        $this->assertSame(12, (int) $entry->month);
        $this->assertSame(31, (int) $entry->day);
        $this->assertNotNull($this->planRow($business)->ea_entry_id);
        $this->assertSame(2, (int) EaNumberSequence::where('circle', 'ne')->value('current_value'));
        // 4× `ang` + `ne` + `ne_group` + `afa` + `nes` + `afs` (#466).
        $this->assertSame(9, EaAuditLog::where('action', 'receipt_number_assigned')->count());
        $this->assertSame('ANG-2026-0001', $asset->fresh()->invoice_no);
        $this->assertSame('ANG-2026-0002', $memberA->fresh()->invoice_no);
        $this->assertSame('ANG-2026-0003', $memberB->fresh()->invoice_no);
        $this->assertSame('ANG-2026-0004', $business->fresh()->invoice_no);
        $this->assertSame(4, (int) EaNumberSequence::where('circle', 'ang')->value('current_value'));

        $second = $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026]);
        $second->assertOk()
            ->assertJsonPath('prepared.ne', 0)
            ->assertJsonPath('prepared.ne_group', 0)
            ->assertJsonPath('prepared.nea', 0)
            ->assertJsonPath('prepared.afa', 0)
            ->assertJsonPath('prepared.ne_sammel', 0)
            ->assertJsonPath('prepared.afa_sammel', 0)
            ->assertJsonPath('prepared.ang', 0);
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame('NE-2026-002', $this->groupRow($groupId)->nutzungseinlage_beleg_no);
        $this->assertSame(2, (int) EaNumberSequence::where('circle', 'ne')->value('current_value'));
        $this->assertSame(4, (int) EaNumberSequence::where('circle', 'ang')->value('current_value'));
        $this->assertSame(9, EaAuditLog::where('action', 'receipt_number_assigned')->count());
        $this->assertSame(1, EaEntry::forCurrentBrand()->count());
    }

    public function test_preparation_with_a_locked_december_skips_december_series_and_the_correction_hook_numbers_the_amendment(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Änderungsgut', 30);
        $bookings = app(EaNutzungseinlageBookingService::class);
        $bookings->syncAfterShareChange($asset->refresh(), 2026);
        $originalEntry = EaEntry::forCurrentBrand()->firstOrFail()->toArray();
        $this->assertNull($originalEntry['receipt_no']);

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $asset->forceFill(['business_share' => 40])->save();
        $bookings->syncAfterShareChange($asset->refresh(), 2026);
        $amendment = EaEntry::forCurrentBrand()->whereNotNull('external_id')->firstOrFail();
        $this->assertNull($amendment->receipt_no);
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'nea')->count());

        $decemberRowBefore = $this->planRow($asset)->toArray();
        $originalEntryBefore = EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->toArray();

        // #384-MEDIUM1: Monat Januar offen, Dezember geschlossen — die
        // dezembernahen Serien (`ne`, `ne_group`, `neä`) werden übersprungen
        // statt in Dezember-Zeilen zu schreiben; `ang` (jahresweit) läuft.
        $prepared = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026, 'month' => 1]);
        $prepared->assertOk()
            ->assertJsonPath('month', 1)
            ->assertJsonPath('prepared.ang', 1)
            ->assertJsonPath('prepared.ne', 0)
            ->assertJsonPath('prepared.nea', 0)
            ->assertJsonPath('prepared.afa', 0);

        // Die Dezember-Zeile ist byte-identisch — inklusive leerer `receipt_no`
        // am Originaleintrag und fehlender Belegnummer an der Jahreszeile.
        $this->assertSame($decemberRowBefore, $this->planRow($asset)->toArray());
        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame($originalEntryBefore, EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->toArray());
        $this->assertNull($amendment->fresh()->receipt_no);
        $this->assertDatabaseMissing('ea_number_sequences', [
            'brand' => BrandRegistry::currentId(), 'circle' => 'nea', 'year' => 2026,
        ]);

        // Die `NEÄ`-Nummer vergibt ausschließlich der Berichtigungs-Haken.
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepareForCorrection(2026));
        $this->assertSame('NEÄ-2026-001', $amendment->fresh()->receipt_no);
        $this->assertSame($decemberRowBefore, $this->planRow($asset)->toArray());
        $this->assertNull(EaEntry::forCurrentBrand()->findOrFail($originalEntry['id'])->receipt_no);

        // Idempotent: zweiter Haken-Aufruf vergibt nichts neu.
        $this->assertSame(0, app(EaClosingPreparationService::class)->prepareForCorrection(2026));
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'nea')->value('current_value'));
    }

    public function test_preparation_with_a_locked_december_assigns_master_numbers_but_leaves_december_entry_backfills_untouched(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Dezember-Backfill', 30);

        // Die automatische Entnahme (Kaufmonat Januar) steht hier als
        // Dezember-Buchung: ihr `receipt_no`-Backfill darf den gesperrten
        // Dezember nicht anfassen (#384-NEW-2).
        $entnahme = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', 'entnahme:'.$asset->id.':%')
            ->first();
        if (! $entnahme instanceof EaEntry) {
            $entnahme = EaEntry::create([
                'brand' => BrandRegistry::currentId(),
                'year' => 2026,
                'month' => 12,
                'day' => 15,
                'direction' => 'income',
                'kind_type' => 'Entnahme',
                'category' => 'Entnahme',
                'description' => 'Entnahme bei Anschaffung: Dezember-Backfill',
                'e1a_code' => '9040',
                'business_share' => 70,
                'amount_cents' => 70000,
                'business_amount_cents' => 70000,
                'receipt_no' => null,
                'external_id' => 'entnahme:'.$asset->id.':-:2026',
            ]);
        }
        $this->assertNull($entnahme->receipt_no);
        $entnahme->forceFill(['month' => 12])->save();
        $entnahmeBefore = $entnahme->fresh()->toArray();

        $preparation = EaInvoicePreparation::create([
            'brand' => BrandRegistry::currentId(),
            'invoice_number' => null,
            'year' => 2026,
            'month' => 12,
            'day' => 10,
            'amount_cents' => 12345,
            'paid_at' => now(),
        ]);
        $paidEntry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'day' => 10,
            'direction' => 'income',
            'kind_type' => 'Rechnung',
            'category' => 'Rechnung',
            'description' => 'Rechnung',
            'e1a_code' => null,
            'business_share' => 100,
            'amount_cents' => 12345,
            'business_amount_cents' => 12345,
            'receipt_no' => null,
            'external_id' => 'invoice-preparation:'.$preparation->id,
        ]);
        $paidEntryBefore = $paidEntry->fresh()->toArray();

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // Zielmonat Januar offen, Dezember geschlossen: die Nummern am
        // Stamm laufen, die Dezember-Backfills auf den Buchungen nicht.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026, 'month' => 1])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1)
            ->assertJsonPath('prepared.r', 1)
            ->assertJsonPath('prepared.ne', 0);

        $this->assertSame('ANG-2026-0001', $asset->fresh()->invoice_no);
        $this->assertSame('R-2026-001', $preparation->fresh()->invoice_number);
        $this->assertSame($entnahmeBefore, $entnahme->fresh()->toArray());
        $this->assertNull($entnahme->fresh()->receipt_no);
        $this->assertSame($paidEntryBefore, $paidEntry->fresh()->toArray());
        $this->assertNull($paidEntry->fresh()->receipt_no);
    }

    public function test_a_locked_december_interner_ausgabe_with_a_numbered_document_is_not_pending_work(): void
    {
        $token = $this->tokenFor();
        $entry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'day' => 20,
            'direction' => 'expense',
            'kind_type' => 'Ausgabe',
            'category' => 'Interne Ausgabe',
            'description' => 'Interne Ausgabe Dezember',
            'e1a_code' => null,
            'business_share' => 100,
            'amount_cents' => 5000,
            'business_amount_cents' => 5000,
            'receipt_no' => null,
        ]);
        EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'receipt_no' => 'IA-2026-001',
            'original_name' => 'Eigenbeleg-2026-12.pdf',
            'storage_path' => sprintf('ea/%s/eigenbeleg/ia-%d.pdf', BrandRegistry::currentId(), $entry->id),
            'mime_type' => 'application/pdf',
            'size_bytes' => 14,
            'sha256' => hash('sha256', '%PDF-1.4 ia'),
            'status' => 'uploaded',
        ]);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // Der Allokator bräche an der gesetzten Dokument-Nummer ab — die
        // Pending-Prüfung spiegelt das (#384-NEW-3) und meldet keine Arbeit:
        // 200 mit Nullen statt 409.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026, 'month' => 12])
            ->assertOk()
            ->assertJsonPath('prepared.ia', 0);
        $this->assertNull($entry->fresh()->receipt_no);
        $this->assertSame(0, EaNumberSequence::count());
    }

    public function test_a_switch_in_a_locked_month_gets_no_document_from_a_year_wide_preparation(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'März-Wechsel', 30);
        $switch = EaAssetDirectorySwitch::create([
            'brand' => BrandRegistry::currentId(),
            'name' => $asset->name,
            'ea_asset_id' => $asset->id,
            'old_scope' => 'nutzungseinlage',
            'new_scope' => 'business',
            'business_share' => 50,
            'reason' => 'Der März wird privat genutzt und ist abgeschlossen.',
            'switched_at' => '2026-03-15 10:00:00',
            'ea_document_id' => null,
            'receipt_no' => null,
        ]);
        $march = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 3,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // #384-NEW-4: jahresweite Vorbereitung (ohne Monat) darf für den
        // abgeschlossenen März keinen Wechselbeleg nachträglich erzeugen.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.wechsel', 0);

        $this->assertNull($switch->fresh()->ea_document_id);
        $this->assertNull($switch->fresh()->receipt_no);
        $this->assertSame(0, EaDocument::forCurrentBrand()->where('receipt_no', 'like', 'WECHSEL-%')->count());
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'wechsel')->count());
        $this->assertSame('closed', $march->fresh()->status);
    }

    public function test_backfills_leave_entries_in_a_locked_september_untouched_in_a_year_wide_preparation(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'September-Backfill', 30);

        $entnahme = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', 'entnahme:'.$asset->id.':%')
            ->first();
        if (! $entnahme instanceof EaEntry) {
            $entnahme = EaEntry::create([
                'brand' => BrandRegistry::currentId(),
                'year' => 2026,
                'month' => 9,
                'day' => 15,
                'direction' => 'income',
                'kind_type' => 'Entnahme',
                'category' => 'Entnahme',
                'description' => 'Entnahme bei Anschaffung: September-Backfill',
                'e1a_code' => '9040',
                'business_share' => 70,
                'amount_cents' => 70000,
                'business_amount_cents' => 70000,
                'receipt_no' => null,
                'external_id' => 'entnahme:'.$asset->id.':-:2026',
            ]);
        }
        $this->assertNull($entnahme->receipt_no);
        $entnahme->forceFill(['month' => 9])->save();
        $entnahmeBefore = $entnahme->fresh()->toArray();

        $preparation = EaInvoicePreparation::create([
            'brand' => BrandRegistry::currentId(),
            'invoice_number' => null,
            'year' => 2026,
            'month' => 9,
            'day' => 10,
            'amount_cents' => 12345,
            'paid_at' => now(),
        ]);
        $paidEntry = EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 9,
            'day' => 10,
            'direction' => 'income',
            'kind_type' => 'Rechnung',
            'category' => 'Rechnung',
            'description' => 'Rechnung',
            'e1a_code' => null,
            'business_share' => 100,
            'amount_cents' => 12345,
            'business_amount_cents' => 12345,
            'receipt_no' => null,
            'external_id' => 'invoice-preparation:'.$preparation->id,
        ]);
        $paidEntryBefore = $paidEntry->fresh()->toArray();

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 9,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // #384-NEW-4: jahresweit laufen die Stammnummern, aber die
        // Backfills lassen den abgeschlossenen September byte-identisch.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1)
            ->assertJsonPath('prepared.r', 1)
            ->assertJsonPath('prepared.wechsel', 0);

        $this->assertSame('ANG-2026-0001', $asset->fresh()->invoice_no);
        $this->assertSame('R-2026-001', $preparation->fresh()->invoice_number);
        $this->assertSame($entnahmeBefore, $entnahme->fresh()->toArray());
        $this->assertSame($paidEntryBefore, $paidEntry->fresh()->toArray());
    }

    /**
     * #393-HIGH2: bekam die Stammzeile ihre Nummer, während die Buchung in
     * einem gesperrten Monat stand, bleibt die Buchung zunächst ohne Nummer.
     * Ein späterer Vorbereitungs-Lauf zieht sie nach, sobald der Monat offen
     * ist — ohne Zähler oder Audit zu verbrauchen. Gesperrte Monate bleiben
     * weiterhin byte-identisch.
     */
    public function test_a_later_preparation_backfills_numbered_masters_onto_numberless_entries_in_open_months(): void
    {
        $token = $this->tokenFor();
        $assetOpen = $this->createAsset($token, 'Revisit-Offen', 100, 'business');
        $assetOpen->forceFill(['invoice_no' => 'ANG-2026-0001'])->save();
        $assetLocked = $this->createAsset($token, 'Revisit-Gesperrt', 100, 'business');
        $assetLocked->forceFill(['invoice_no' => 'ANG-2026-0002'])->save();

        $entnahme = static fn (EaAsset $asset, int $month): EaEntry => EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: '.$asset->name,
            'e1a_code' => '9040',
            'business_share' => 70,
            'amount_cents' => 70000,
            'business_amount_cents' => 70000,
            'receipt_no' => null,
            'external_id' => 'entnahme:'.$asset->id.':-:2026',
        ]);
        $entnahmeOpen = $entnahme($assetOpen, 5);
        $entnahmeLocked = $entnahme($assetLocked, 9);

        $preparation = static fn (string $number, int $month): EaInvoicePreparation => EaInvoicePreparation::create([
            'brand' => BrandRegistry::currentId(),
            'invoice_number' => $number,
            'year' => 2026,
            'month' => $month,
            'day' => 10,
            'amount_cents' => 12345,
            'paid_at' => now(),
        ]);
        $paidEntry = static fn (EaInvoicePreparation $preparation, int $month): EaEntry => EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => $month,
            'day' => 10,
            'direction' => 'income',
            'kind_type' => 'Rechnung',
            'category' => 'Rechnung',
            'description' => 'Rechnung',
            'e1a_code' => null,
            'business_share' => 100,
            'amount_cents' => 12345,
            'business_amount_cents' => 12345,
            'receipt_no' => null,
            'external_id' => 'invoice-preparation:'.$preparation->id,
        ]);
        $prepOpen = $preparation('R-2026-001', 5);
        $paidOpen = $paidEntry($prepOpen, 5);
        $prepLocked = $preparation('R-2026-002', 9);
        $paidLocked = $paidEntry($prepLocked, 9);

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 9,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 0)
            ->assertJsonPath('prepared.r', 0);

        // Offener Mai: die bereits vergebenen Stammnummern werden nachgezogen.
        $this->assertSame('ANG-2026-0001', $entnahmeOpen->fresh()->receipt_no);
        $this->assertSame('R-2026-001', $paidOpen->fresh()->receipt_no);
        // Gesperrter September: bleibt nummerlos.
        $this->assertNull($entnahmeLocked->fresh()->receipt_no);
        $this->assertNull($paidLocked->fresh()->receipt_no);
        // Die Stammzeilen bleiben unverändert; der Backfill verbraucht
        // weder Zähler noch erzeugt er eine zweite Audit-Nummer.
        $this->assertSame('ANG-2026-0001', $assetOpen->fresh()->invoice_no);
        $this->assertSame('R-2026-001', $prepOpen->fresh()->invoice_number);
        $this->assertSame(0, EaNumberSequence::whereIn('circle', ['ang', 'r'])->count());
        $numberAudits = EaAuditLog::where('action', 'receipt_number_assigned')->get()
            ->filter(static fn (EaAuditLog $log): bool => in_array($log->payload['circle'] ?? null, ['ang', 'r'], true));
        $this->assertSame(0, $numberAudits->count());
    }

    public function test_a_locked_december_whose_only_backlog_sits_in_locked_march_returns_zeros(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Nur-März-Rückstand', 30);
        // Keine andere Serie hat Arbeit: Stammnummer und NE-Beleg stehen.
        $asset->forceFill(['invoice_no' => 'ANG-2026-0001'])->save();
        $this->planRow($asset)->forceFill([
            'nutzungseinlage_beleg_no' => 'NE-2026-001',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ])->save();

        $switch = EaAssetDirectorySwitch::create([
            'brand' => BrandRegistry::currentId(),
            'name' => $asset->name,
            'ea_asset_id' => $asset->id,
            'old_scope' => 'nutzungseinlage',
            'new_scope' => 'business',
            'business_share' => 50,
            'reason' => 'Der März wird privat genutzt und ist abgeschlossen.',
            'switched_at' => '2026-03-15 10:00:00',
            'ea_document_id' => null,
            'receipt_no' => null,
        ]);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 3,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // #384-NEW-4 (Pending-Spiegel): der einzige Rückstand (März-Wechsel)
        // liegt in einem gesperrten Monat und ist keine anstehende Arbeit —
        // kein 409 für immer, sondern 200 mit Nullen.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 0)
            ->assertJsonPath('prepared.ne', 0)
            ->assertJsonPath('prepared.ne_group', 0)
            ->assertJsonPath('prepared.ia', 0)
            ->assertJsonPath('prepared.wechsel', 0)
            ->assertJsonPath('prepared.nea', 0)
            ->assertJsonPath('prepared.r', 0)
            ->assertJsonPath('prepared.afa', 0);

        $this->assertNull($switch->fresh()->ea_document_id);
        $this->assertSame(0, EaNumberSequence::count());
    }

    public function test_an_existing_number_is_byte_identical_and_consumes_no_counter(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Alt-Gut', 30);
        // Bestandsnummern (vor #384 angelegt) bleiben byte-identisch; die
        // Anlage per API verwirft einen mitgelieferten Wert (#384), daher
        // wird der Altbestand hier direkt als Zeile gesetzt.
        $asset->forceFill(['invoice_no' => 'ANG-2026-9999'])->save();
        $row = $this->planRow($asset);
        $row->forceFill([
            'nutzungseinlage_beleg_no' => 'EB-2026-ALT',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ])->save();
        $createdAt = $row->fresh()->nutzungseinlage_beleg_created_at?->toIso8601String();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ne', 0);

        $fresh = $this->planRow($asset);
        $this->assertSame('EB-2026-ALT', $fresh->nutzungseinlage_beleg_no);
        $this->assertSame($createdAt, $fresh->nutzungseinlage_beleg_created_at?->toIso8601String());
        $this->assertSame('ANG-2026-9999', $asset->fresh()->invoice_no);
        // #466: die Altzeile qualifiziert für den Nutzungseinlagen-Sammelbeleg
        // (eigener Kreis `nes`); der `ne`-Kreis und die Alt-Nummer bleiben
        // unangetastet — kein Zähler im `ne`-Kreis, kein Audit für `ne`.
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'ne')->count());
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'nes')->value('current_value'));
        $this->assertSame(1, EaAuditLog::where('action', 'receipt_number_assigned')->count());
    }

    public function test_a_zero_percent_asset_gets_no_ne_number_booking_or_audit(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Rein-privat', 0);

        // #383/#384: die 0-%-Regel sperrt den Eigenbeleg (`NE`) und die
        // Buchung — nicht die Anlagegut-Rechnungsnummer `ANG`, die jedes
        // Gut des Kaufjahrs erhält (Spec §3.6 ohne Anteils-Guard).
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne', 0)
            ->assertJsonPath('prepared.ang', 1);

        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_created_at);
        $this->assertSame('ANG-2026-0001', $asset->fresh()->invoice_no);
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::whereIn('action', [
            'nutzungseinlage_beleg_created', 'booked_depreciation',
        ])->count());
        $this->assertSame(1, EaAuditLog::where('action', 'receipt_number_assigned')->count());
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'ne')->count());
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'ang')->value('current_value'));
    }

    public function test_a_locked_december_is_rejected_without_any_write(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Gesperrt-Gut', 30);
        $business = $this->createAsset($token, 'Gesperrt-Betrieb', 100, 'business');
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $response = $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026, 'month' => 12]);
        $response->assertStatus(409)->assertJsonPath('error', 'Der abgeschlossene Monat 2026-12 ist gesperrt; die Abschlussvorbereitung schreibt nichts.');

        $this->assertNull($this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertNull($this->planRow($business)->ea_entry_id);
        $this->assertSame(0, EaNumberSequence::count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    public function test_a_locked_december_without_pending_work_returns_zeros_and_writes_nothing(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Fertig-Gut', 30);
        $business = $this->createAsset($token, 'Fertig-Betrieb', 100, 'business');

        // Erst alles vorbereiten: danach steht keine Arbeit mehr an.
        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 2)
            ->assertJsonPath('prepared.ne', 1)
            ->assertJsonPath('prepared.afa', 1);

        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        // Signierte Monatsfassung: erst damit hat der Dezember einen
        // Nachweis (`hasEvidence`), den der Dirty-Guard sonst gar nicht
        // prüfen könnte — der Regressionstest für NEW-1.
        EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'receipt_no' => null,
            'original_name' => 'Monatsbericht-2026-12.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/Monatsbericht-2026-12.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 14,
            'sha256' => hash('sha256', '%PDF-1.4 signiert'),
            'status' => 'uploaded',
            'signed_at' => now(),
            'signed_storage_path' => 'ea/'.BrandRegistry::currentId().'/signed/Monatsbericht-2026-12.pdf',
        ]);

        $sequencesBefore = EaNumberSequence::count();
        $auditsBefore = EaAuditLog::where('action', 'receipt_number_assigned')->count();
        $entriesBefore = EaEntry::forCurrentBrand()->count();
        $assetBefore = $asset->fresh()->invoice_no;
        $belegBefore = $this->planRow($asset)->nutzungseinlage_beleg_no;

        // #384-HIGH: ohne anstehende Arbeit ist der gesperrte Dezember kein
        // Fehler mehr — Jahres-/Anlagen-PDFs bleiben ladbar (200 + Nullen).
        foreach ([['year' => 2026], ['year' => 2026, 'month' => 12]] as $payload) {
            $this->withHeaders($this->bearer($token))
                ->postJson(self::URL, $payload)
                ->assertOk()
                ->assertJsonPath('prepared.ang', 0)
                ->assertJsonPath('prepared.ne', 0)
                ->assertJsonPath('prepared.ne_group', 0)
                ->assertJsonPath('prepared.ia', 0)
                ->assertJsonPath('prepared.wechsel', 0)
                ->assertJsonPath('prepared.nea', 0)
                ->assertJsonPath('prepared.r', 0)
                ->assertJsonPath('prepared.afa', 0);
        }

        $this->assertSame($sequencesBefore, EaNumberSequence::count());
        $this->assertSame($auditsBefore, EaAuditLog::where('action', 'receipt_number_assigned')->count());
        $this->assertSame($entriesBefore, EaEntry::forCurrentBrand()->count());
        $this->assertSame($assetBefore, $asset->fresh()->invoice_no);
        $this->assertSame($belegBefore, $this->planRow($asset)->nutzungseinlage_beleg_no);

        // #384-NEW-1: der No-Op ist kein Schreibzugriff auf den Monat — der
        // Dezember bleibt geschlossen, kein `month_dirtied`-Audit entsteht
        // (die Route ist im Dirty-Guard ausgenommen).
        $this->assertSame('closed', $report->fresh()->status);
        $this->assertNotNull($report->fresh()->closed_at);
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    public function test_an_unbookable_year_is_a_validation_error(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2025])
            ->assertUnprocessable()
            ->assertJsonValidationErrors('year');
    }

    public function test_preparation_only_touches_the_current_brand(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Eigenes Gut', 30);
        $foreignContext = new BrandConfig('srp', 'SRP', 'rp', 'SRP', null, null);
        BrandRegistry::set($foreignContext);
        $foreign = EaAsset::create([
            'brand' => 'srp',
            'name' => 'Fremdes Gut',
            'invoice_no' => 'CLOSING-FOREIGN',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);
        $foreignRow = EaAssetYear::create([
            'brand' => 'srp',
            'ea_asset_id' => $foreign->id,
            'year' => 2026,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
            'depreciation_cents' => 10000,
            'book_value_cents' => 90000,
            'private_use_percent' => 70,
            'usage_percent' => 30,
            'theoretical_depreciation_cents' => 10000,
            'nutzungseinlage_beleg_cents' => 3000,
        ]);
        BrandRegistry::set(Brand::B2B);

        $this->withHeaders($this->bearer($token))
            ->postJson(self::URL, ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ne', 1);

        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertNull($foreignRow->fresh()->nutzungseinlage_beleg_no);
        $this->assertSame(1, (int) EaNumberSequence::where('brand', 'rp')->where('circle', 'ne')->value('current_value'));

        BrandRegistry::set($foreignContext);
        try {
            app(EaClosingPreparationService::class)->prepare(2026);
            $this->assertSame('NE-2026-001', $foreignRow->fresh()->nutzungseinlage_beleg_no);
        } finally {
            BrandRegistry::set(Brand::B2B);
        }
    }

    /**
     * Owner-Entscheidung 2026-12-10: Ein mit dem Gut erstellter Beleg wird
     * nummerlos gespeichert; die Abschlussvorbereitung des Buchungsjahrs
     * zieht die `ANG`-Nummer des Guts auf die nummerlosen verknüpften
     * Belege dieses Jahrs nach — frisch vergeben wie bei `Beleg-Gut` oder
     * bereits vorhanden wie bei `Bestand-Gut`. Auch die Nutzungseinlagen-
     * Güter hier laufen im selben Pass (kein Scope-Filter); ein Gut ohne
     * `ANG`-Nummer im Vorbereitungsjahr (`Zukunft-Gut`, Kauf 2027) bleibt
     * nummerlos und fehlerfrei.
     */
    public function test_preparation_backfills_numberless_asset_documents_with_the_fresh_ang_number(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Beleg-Gut', 30);
        $this->assertNull($asset->fresh()->invoice_no);

        // Bereits nummeriertes Nutzungseinlagen-Gut (Bestand vor #384 bzw.
        // aus einem früheren Lauf): seine Nummer existiert schon.
        $other = $this->createAsset($token, 'Bestand-Gut', 30);
        $other->forceFill(['invoice_no' => 'ANG-2026-0999'])->save();

        // Die Asset-API lehnt Kaufjahre nach dem aktuellen Buchungsjahr ab;
        // für den „keine Vergabe im Vorbereitungsjahr"-Fall direkt anlegen.
        $future = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Zukunft-Gut',
            'invoice_no' => null,
            'supplier' => 'Lieferant',
            'purchase_date' => '2027-06-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => 30,
            'scope' => 'nutzungseinlage',
            'method' => 'linear',
        ]);

        $numberless = $this->linkedDocument($asset, null);
        $numbered = $this->linkedDocument($asset, 'EXT-999');
        $otherYear = $this->linkedDocument($asset, null, 2027, 1);
        $otherNumberless = $this->linkedDocument($other, null);
        $otherNumbered = $this->linkedDocument($other, 'R-ALT');
        $futureNumberless = $this->linkedDocument($future, null);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 1);

        // Der Floor aus dem Bestand (`ANG-2026-0999`) wird angehoben, nie wiederholt.
        $ang = $asset->fresh()->invoice_no;
        $this->assertSame('ANG-2026-1000', $ang);
        $this->assertSame($ang, $numberless->fresh()->receipt_no);
        // Vorhandene Nummern und andere Jahre bleiben unberührt.
        $this->assertSame('EXT-999', $numbered->fresh()->receipt_no);
        $this->assertNull($otherYear->fresh()->receipt_no);
        // Bestand wird nie neu vergeben, füllt aber den später abgelegten
        // nummerlosen Beleg (revisitable Pass, (a)); vorhandene Nummern
        // des Bestands-Guts bleiben unberührt (c).
        $this->assertSame('ANG-2026-0999', $other->fresh()->invoice_no);
        $this->assertSame('ANG-2026-0999', $otherNumberless->fresh()->receipt_no);
        $this->assertSame('R-ALT', $otherNumbered->fresh()->receipt_no);
        // Ohne `ANG`-Nummer im Vorbereitungsjahr: keine Füllung, kein Fehler (d).
        $this->assertNull($future->fresh()->invoice_no);
        $this->assertNull($futureNumberless->fresh()->receipt_no);
        // Die `NE`-Serie der Jahreszeilen wird vom Beleg-Nachzug nicht berührt.
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame('NE-2026-002', $this->planRow($other)->nutzungseinlage_beleg_no);
        $this->assertSame(1000, (int) EaNumberSequence::where('circle', 'ang')->value('current_value'));

        $documentsBefore = [
            $numberless->fresh()->toArray(),
            $numbered->fresh()->toArray(),
            $otherYear->fresh()->toArray(),
            $otherNumberless->fresh()->toArray(),
            $otherNumbered->fresh()->toArray(),
            $futureNumberless->fresh()->toArray(),
        ];

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ang', 0);

        $this->assertSame($ang, $asset->fresh()->invoice_no);
        // Zweiter Lauf (b): alles unverändert — auch der Bestands-Nachzug
        // verbraucht keinen Zähler und schreibt nichts ein zweites Mal.
        $this->assertSame('ANG-2026-0999', $other->fresh()->invoice_no);
        $this->assertSame($documentsBefore, [
            $numberless->fresh()->toArray(),
            $numbered->fresh()->toArray(),
            $otherYear->fresh()->toArray(),
            $otherNumberless->fresh()->toArray(),
            $otherNumbered->fresh()->toArray(),
            $futureNumberless->fresh()->toArray(),
        ]);
        $this->assertSame(1000, (int) EaNumberSequence::where('circle', 'ang')->value('current_value'));
    }

    private function linkedDocument(EaAsset $asset, ?string $receiptNo, int $year = 2026, int $month = 5): EaDocument
    {
        $suffix = bin2hex(random_bytes(4));
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => $year,
            'month' => $month,
            'receipt_no' => $receiptNo,
            'original_name' => 'beleg-'.$suffix.'.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/'.$suffix.'.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'beleg-'.$suffix),
            'status' => 'uploaded',
        ]);
        EaAssetDocument::firstOrCreate([
            'brand' => BrandRegistry::currentId(),
            'ea_asset_id' => $asset->id,
            'ea_document_id' => $document->id,
        ]);

        return $document;
    }

    private function createAsset(string $token, string $name, int $share, string $scope = 'nutzungseinlage'): EaAsset
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', [
            'name' => $name,
            'invoice_no' => 'CLOSING-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'scope' => $scope,
            'method' => 'linear',
        ]);
        $response->assertCreated();

        return EaAsset::forCurrentBrand()->findOrFail((int) $response->json('asset.id'));
    }

    private function createGroup(string $token, int $share): int
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/asset-groups', [
            'name' => 'Schluss-Gruppe '.$share, 'business_share' => $share,
        ]);
        $response->assertCreated();

        return (int) $response->json('group.id');
    }

    private function assign(string $token, int $groupId, EaAsset $asset): void
    {
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/asset-groups/'.$groupId.'/assets', ['asset_id' => $asset->id])
            ->assertOk();
    }

    private function planRow(EaAsset $asset): EaAssetYear
    {
        return EaAssetYear::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->where('year', 2026)->firstOrFail();
    }

    private function groupRow(int $groupId): EaAssetGroupYear
    {
        return EaAssetGroupYear::forCurrentBrand()
            ->where('ea_asset_group_id', $groupId)->where('year', 2026)->firstOrFail();
    }
}
