<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDirectorySwitch;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Models\EaSignature;
use App\Services\Ea\EaPdfTextService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Storage;
use PHPUnit\Framework\Attributes\DataProvider;

/** D-131/#289: freie 50-%-Wahl, Wechselpfad und documentation-only Beleg. */
class EaAssetDirectorySwitchTest extends EaBookkeepingTestCase
{
    public function test_a_50_percent_asset_can_be_created_in_either_directory(): void
    {
        $token = $this->tokenFor();

        $business = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-BUS', 50, ['scope' => 'business']));
        $business->assertCreated()
            ->assertJsonPath('asset.scope', 'business')
            ->assertJsonPath('asset.business_share', 50);
        foreach ($business->json('asset.years') as $year) {
            $this->assertSame('business', $year['scope']);
        }
        // D-131: bei 50 % im betrieblichen Verzeichnis gilt der betriebliche
        // Festplan — kein D-130-Verbrauchsplan mit Belegen der Nutzungseinlage.
        $businessYears = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $business->json('asset.id'))
            ->orderBy('year')->get();
        $this->assertCount(3, $businessYears);
        foreach ($businessYears as $year) {
            $this->assertNull($year->nutzungseinlage_beleg_cents);
            $this->assertNull($year->nutzungseinlage_beleg_no);
        }
        $this->assertSame(1, (int) $businessYears->last()->book_value_cents);

        $private = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-PRIV', 50, ['scope' => 'nutzungseinlage']));
        $private->assertCreated()
            ->assertJsonPath('asset.scope', 'nutzungseinlage')
            ->assertJsonPath('asset.business_share', 50);
        foreach ($private->json('asset.years') as $year) {
            $this->assertSame('nutzungseinlage', $year['scope']);
        }
        $privateYears = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $private->json('asset.id'))
            ->orderBy('year')->get();
        $this->assertCount(6, $privateYears);
        foreach ($privateYears as $year) {
            $this->assertSame(40000, (int) $year->nutzungseinlage_beleg_cents);
        }
        $this->assertSame(0, (int) $privateYears->last()->book_value_cents);

        // Ohne clientseitigen Wert bleibt 50 % wie bisher eine Nutzungseinlage.
        $default = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-DEFAULT', 50));
        $default->assertCreated()->assertJsonPath('asset.scope', 'nutzungseinlage');
    }

    /**
     * @return array<string, array{int, string, bool}>
     */
    public static function conflictingScopeProvider(): array
    {
        return [
            'Store 25 % in das betriebliche Verzeichnis' => [25, 'business', false],
            'Store 55 % in die Nutzungseinlage' => [55, 'nutzungseinlage', false],
            'Store 80 % in die Nutzungseinlage' => [80, 'nutzungseinlage', false],
            'Store 30 % in das betriebliche Verzeichnis' => [30, 'business', false],
            'Update 25 % in das betriebliche Verzeichnis' => [25, 'business', true],
        ];
    }

    #[DataProvider('conflictingScopeProvider')]
    public function test_a_conflicting_scope_outside_50_is_rejected_by_store_and_update(int $share, string $scope, bool $update): void
    {
        $token = $this->tokenFor();
        $name = sprintf('SHIFT-WRONG-%d-%s%s', $share, $scope, $update ? '-UPD' : '');

        if ($update) {
            $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
                $this->payload($name, $share))->assertCreated()->json('asset');

            $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/assets/'.$asset['id'],
                $this->payload($name, $share, ['scope' => $scope]))
                ->assertUnprocessable()
                ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

            $this->assertSame('nutzungseinlage', EaAsset::findOrFail($asset['id'])->scope);

            return;
        }

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload($name, $share, ['scope' => $scope]))
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');
    }

    public function test_a_share_edit_that_would_change_the_directory_is_rejected(): void
    {
        $token = $this->tokenFor();
        $private = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-PRIV-EDIT', 50))->assertCreated()->json('asset');
        $business = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-BUS-EDIT', 50, ['scope' => 'business']))->assertCreated()->json('asset');

        $toBusiness = $this->withHeaders($this->bearer($token))->putJson(
            '/api/management/ea/assets/'.$private['id'],
            $this->payload('SHIFT-PRIV-EDIT', 55),
        );
        $toBusiness->assertUnprocessable();
        $this->assertStringContainsString('Verzeichniswechsel-Beleg', (string) $toBusiness->json('error'));
        $this->assertStringContainsString('Begründung', (string) $toBusiness->json('error'));

        $toPrivate = $this->withHeaders($this->bearer($token))->putJson(
            '/api/management/ea/assets/'.$business['id'],
            $this->payload('SHIFT-BUS-EDIT', 45),
        );
        $toPrivate->assertUnprocessable();
        $this->assertStringContainsString('Verzeichniswechsel-Beleg', (string) $toPrivate->json('error'));

        $this->assertSame('nutzungseinlage', EaAsset::findOrFail($private['id'])->scope);
        $this->assertSame('business', EaAsset::findOrFail($business['id'])->scope);
    }

    public function test_the_switch_creates_a_documentation_only_beleg_and_replans_open_years(): void
    {
        $token = $this->tokenFor();
        $created = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-SPLIT', 50, ['scope' => 'business']))->assertCreated()->json('asset');
        $assetId = (int) $created['id'];

        // #396: das gebuchte Jahr entsteht über die Abschlussvorbereitung.
        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/closing-preparation', ['year' => 2026],
        )->assertOk()->assertJsonPath('prepared.afa', 1);

        $bookedBefore = EaAssetYear::forCurrentBrand()->findOrFail(
            EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)->where('status', 'booked')->firstOrFail()->id,
        )->toArray();
        $afaBefore = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count();

        // #466: die jahresweite Vorbereitung oben erzeugt bereits den
        // `AFS`-Sammelbeleg — gezählt wird daher der Zuwachs durch den
        // Wechsel selbst, nicht der Gesamtbestand.
        $documentsBeforeSwitch = EaDocument::forCurrentBrand()->count();

        $response = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$assetId.'/switch-directory',
            ['reason' => 'Der Betrieb wird im laufenden Jahr privat genutzt.'],
        );
        $response->assertOk()
            ->assertJsonPath('asset.scope', 'nutzungseinlage')
            ->assertJsonPath('document', null)
            ->assertJsonPath('switch.name', 'SHIFT-SPLIT')
            ->assertJsonPath('switch.old_scope', 'business')
            ->assertJsonPath('switch.new_scope', 'nutzungseinlage')
            ->assertJsonPath('switch.receipt_no', null)
            ->assertJsonPath('switch.ea_document_id', null);

        // #384: kein Dokument, keine Nummer, kein Zähler beim Wechsel selbst.
        $this->assertSame($documentsBeforeSwitch, EaDocument::forCurrentBrand()->count());
        $this->assertSame(0, (int) EaNumberSequence::where('circle', 'wechsel')->count());
        $switch = EaAssetDirectorySwitch::forCurrentBrand()->firstOrFail();
        $this->assertSame((int) $response->json('switch.id'), (int) $switch->id);
        $this->assertSame(50, (int) $switch->business_share);
        $this->assertSame('SHIFT-SPLIT', $switch->name);
        $this->assertSame('Der Betrieb wird im laufenden Jahr privat genutzt.', $switch->reason);

        // #384-Fix: der Beleg trägt den Namens-Snapshot des Wechsels, auch
        // wenn das Gut danach umbenannt wird.
        EaAsset::findOrFail($assetId)->forceFill(['name' => 'Umbenannt-Spaeter'])->save();

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'verzeichniswechsel_beleg_created')
            ->where('subject_id', $assetId)
            ->firstOrFail();
        $this->assertSame('business', $audit->payload['old_scope']);
        $this->assertSame('nutzungseinlage', $audit->payload['new_scope']);
        $this->assertSame(50, (int) $audit->payload['business_share']);
        $this->assertSame('Der Betrieb wird im laufenden Jahr privat genutzt.', $audit->payload['reason']);
        $this->assertArrayNotHasKey('document_id', $audit->payload);
        $this->assertArrayNotHasKey('receipt_no', $audit->payload);
        $this->assertSame((int) $switch->id, (int) $audit->payload['switch_id']);

        // Gebuchte Zeilen bleiben byte-identisch; nur offene Jahre werden neu
        // geplant und tragen das Zielverzeichnis.
        $this->assertSame($bookedBefore, EaAssetYear::findOrFail($bookedBefore['id'])->toArray());
        $openYears = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)
            ->where('status', '!=', 'booked')
            ->whereNull('ea_entry_id')
            ->orderBy('year')
            ->get();
        $this->assertGreaterThan(0, $openYears->count());
        foreach ($openYears as $year) {
            $this->assertSame('nutzungseinlage', $year->scope);
        }

        // Die Abschlussvorbereitung erzeugt Beleg, PDF und Nummer.
        $switchYear = (int) $switch->switched_at->format('Y');
        $prepared = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => $switchYear]);
        $prepared->assertOk()->assertJsonPath('prepared.wechsel', 1);

        $receiptNo = sprintf('WECHSEL-%d-001', $switchYear);
        $document = EaDocument::forCurrentBrand()->where('receipt_no', $receiptNo)->firstOrFail();
        $this->assertStringStartsWith('Verzeichniswechsel-Beleg-'.$switchYear.'-', $document->original_name);
        $this->assertStringEndsWith('.pdf', $document->original_name);
        $this->assertSame((int) $document->id, (int) $switch->fresh()->ea_document_id);
        $this->assertSame($receiptNo, $switch->fresh()->receipt_no);
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists(
            sprintf('ea/%s/verzeichniswechsel/%s.pdf', BrandRegistry::currentId(), $receiptNo),
        ));
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()
            ->where('ea_asset_id', $assetId)
            ->where('ea_document_id', $document->id)
            ->count());

        // Die PDF enthält die vergebene Nummer.
        $download = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/documents/'.$document->id.'/download');
        $download->assertOk();
        $text = app(EaPdfTextService::class);
        $pdfText = $text->normalize($text->extractText($download->streamedContent()) ?? '');
        $this->assertStringContainsString($receiptNo, $pdfText);
        // Namens-Snapshot statt des späteren Namens.
        $this->assertStringContainsString('SHIFT-SPLIT', $pdfText);
        $this->assertStringNotContainsString('Umbenannt-Spaeter', $pdfText);

        // Zweite Vorbereitung: idempotent, ein Beleg, kein neuer Zähler.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => $switchYear])
            ->assertOk()->assertJsonPath('prepared.wechsel', 0);
        $this->assertSame(1, EaDocument::forCurrentBrand()->where('receipt_no', $receiptNo)->count());
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'wechsel')
            ->where('year', $switchYear)->value('current_value'));

        // Der Beleg selbst bucht nichts: keine AfA-Ausbuchung und kein Journal
        // unter der Belegnummer des Verzeichniswechsel-Belegs.
        $this->assertSame($afaBefore, EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count());
        $this->assertSame(0, EaEntry::forCurrentBrand()->where('receipt_no', $receiptNo)->count());
    }

    public function test_switching_to_business_preserves_issued_nutzungseinlage_beleg_numbers(): void
    {
        $token = $this->tokenFor();
        $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-EB', 50))->assertCreated()->json('asset');
        $assetId = (int) $asset['id'];

        // #384: ein Anlagegut entsteht ohne Nummer. Hier simuliert eine
        // Bestandszeile den schon ausgestellten Beleg, der geschützt bleibt.
        $legacy = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)
            ->orderBy('year')->firstOrFail();
        $legacy->forceFill([
            'nutzungseinlage_beleg_no' => 'EB-'.$assetId.'-2026',
            'nutzungseinlage_beleg_created_at' => now()->subDay(),
        ])->save();

        $documented = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)
            ->whereNotNull('nutzungseinlage_beleg_no')
            ->orderBy('year')
            ->firstOrFail();
        $before = $documented->toArray();

        // Offene Jahre ohne ausgestellten Beleg der Nutzungseinlage werden beim Wechsel neu
        // geplant; der gespeicherte Scope entscheidet über die Planart (D-131).
        EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)
            ->where('id', '!=', $documented->id)
            ->update(['nutzungseinlage_beleg_no' => null, 'nutzungseinlage_beleg_created_at' => null]);

        $response = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$assetId.'/switch-directory',
            ['reason' => 'Das Gut wird ab jetzt betrieblich genutzt.'],
        );
        $response->assertOk()->assertJsonPath('asset.scope', 'business');

        $this->assertSame($before, EaAssetYear::findOrFail($before['id'])->toArray());
        $this->assertSame((string) $before['nutzungseinlage_beleg_no'], (string) EaAssetYear::findOrFail($before['id'])->nutzungseinlage_beleg_no);

        // #384: der Beleg entsteht erst in der Abschlussvorbereitung.
        $this->assertSame(0, EaAssetDocument::forCurrentBrand()->where('ea_asset_id', $assetId)->count());
        $switchYear = (int) EaAssetDirectorySwitch::forCurrentBrand()->firstOrFail()->switched_at->format('Y');
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => $switchYear])
            ->assertOk()->assertJsonPath('prepared.wechsel', 1);
        $this->assertGreaterThan(0, EaAssetDocument::forCurrentBrand()->where('ea_asset_id', $assetId)->count());

        $replanned = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)
            ->whereNull('nutzungseinlage_beleg_no')->orderBy('year')->get();
        $this->assertGreaterThan(0, $replanned->count());
        foreach ($replanned as $year) {
            $this->assertSame('business', $year->scope);
            $this->assertNull($year->nutzungseinlage_beleg_cents);
        }
        $years = EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)->orderBy('year')->get();
        $this->assertCount(3, $years);
        $this->assertSame(1, (int) $years->last()->book_value_cents);
    }

    public function test_a_share_change_between_precheck_and_lock_is_rejected_with_409(): void
    {
        $token = $this->tokenFor();
        $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-RACE', 50, ['scope' => 'business']))->assertCreated()->json('asset');
        $assetId = (int) $asset['id'];

        // Der effektive Anteil wird erst unter dem Lock autoritativ gelesen:
        // eine parallele 50 → 55-Änderung darf den Wechsel nicht passieren
        // lassen. Der zweite `retrieved`-Treffer ist der gelockte Lesevorgang.
        $retrievals = 0;
        $listener = static function (EaAsset $model) use (&$retrievals): void {
            if ($model->name !== 'SHIFT-RACE') {
                return;
            }
            $retrievals++;
            if ($retrievals === 2) {
                $model->forceFill(['business_share' => 55])->save();
                $model->business_share = 55;
            }
        };
        EaAsset::retrieved($listener);

        try {
            $response = $this->withHeaders($this->bearer($token))->postJson(
                '/api/management/ea/assets/'.$assetId.'/switch-directory',
                ['reason' => 'Der Verzeichniswechsel soll trotz zwischenzeitlicher Anteilsänderung scheitern.'],
            );
        } finally {
            EaAsset::getEventDispatcher()->forget('eloquent.retrieved: '.EaAsset::class, $listener);
        }

        $response->assertStatus(409);
        $this->assertStringContainsString('zwischenzeitlich geändert', (string) $response->json('error'));
        $this->assertSame('business', (string) EaAsset::findOrFail($assetId)->scope);
        $this->assertSame(0, EaDocument::forCurrentBrand()->where('receipt_no', 'like', 'WECHSEL-%')->count());
        $this->assertSame(0, EaAssetDirectorySwitch::forCurrentBrand()->count());
    }

    public function test_group_members_are_rejected_but_signature_only_months_allow_the_switch(): void
    {
        $token = $this->tokenFor();
        $group = EaAssetGroup::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Halb-private Gruppe',
            'business_share' => 50,
        ]);
        $member = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-GROUP', 50))->assertCreated()->json('asset');
        EaAsset::findOrFail($member['id'])->forceFill(['ea_asset_group_id' => $group->id])->save();

        $groupSwitch = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$member['id'].'/switch-directory',
            ['reason' => 'Die Gruppe soll ins betriebliche Verzeichnis wechseln.'],
        );
        $groupSwitch->assertUnprocessable();
        $this->assertStringContainsString('Gruppenanteil', (string) $groupSwitch->json('error'));

        $standalone = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-LOCKED', 50, ['scope' => 'business']))->assertCreated()->json('asset');
        EaSignature::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 1,
            'provider' => 'TestSign',
            'status' => 'signed',
        ]);

        // D-136: die harte 422-Schreibsperre entfällt. Ein Scope-Wechsel ist
        // kein reiner Anteilswechsel, bleibt aber zulässig; ohne gespeicherte
        // Monats-PDF gibt es auch keinen Dirty-Eintrag.
        $switched = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$standalone['id'].'/switch-directory',
            ['reason' => 'Die Zuordnung soll zum neuen Jahr korrigiert werden.'],
        );
        $switched->assertOk();
        $this->assertSame('nutzungseinlage', (string) $switched->json('asset.scope'));
        // #384: noch kein Beleg — nur der Wechsel-Datensatz.
        $this->assertSame(0, EaDocument::forCurrentBrand()->where('receipt_no', 'like', 'WECHSEL-%')->count());
        $this->assertSame(1, EaAssetDirectorySwitch::forCurrentBrand()->count());
        $this->assertSame(0, EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->count());
    }

    public function test_the_reason_is_mandatory_and_must_have_ten_characters(): void
    {
        $token = $this->tokenFor();
        $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-REASON', 50))->assertCreated()->json('asset');

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset['id'].'/switch-directory', [],
        )->assertUnprocessable()->assertJsonValidationErrors('reason');

        $short = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset['id'].'/switch-directory',
            ['reason' => 'zu kurz'],
        );
        $short->assertUnprocessable();
        $this->assertSame('Die Begründung muss mindestens 10 Zeichen lang sein.', $short->json('errors.reason.0'));
    }

    /** #392-F2: der Verzeichniswechsel markiert den Kaufmonat als dirty. */
    public function test_switch_directory_marks_the_purchase_month_dirty(): void
    {
        $token = $this->tokenFor();
        $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-DIRTY', 50, ['scope' => 'business']))->assertCreated()->json('asset');

        $this->signedMonthlyPdf(2026, 1);
        $report = EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 1,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$asset['id'].'/switch-directory',
            ['reason' => 'Die Zuordnung soll zum neuen Jahr korrigiert werden.'],
        )->assertOk();

        $this->assertSame('open', (string) $report->fresh()->status);
        $dirtied = EaAuditLog::forCurrentBrand()->where('action', 'month_dirtied')->firstOrFail();
        $this->assertContains(['year' => 2026, 'month' => 1], $dirtied->payload['affected_months']);
    }

    /**
     * @param  array<string, mixed>  $extra
     * @return array<string, mixed>
     */
    private function payload(string $name, int $share, array $extra = []): array
    {
        return array_merge([
            'name' => $name,
            'invoice_no' => 'ANG-'.$name,
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 240000,
            'useful_life_years' => 3,
            'business_share' => $share,
            'method' => 'linear',
        ], $extra);
    }
}
