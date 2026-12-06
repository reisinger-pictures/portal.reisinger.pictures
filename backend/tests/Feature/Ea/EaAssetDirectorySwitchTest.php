<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaSignature;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\Storage;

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

    public function test_a_conflicting_scope_outside_50_is_rejected_by_store_and_update(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-WRONG-1', 25, ['scope' => 'business']))
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

        $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-WRONG-2', 55, ['scope' => 'nutzungseinlage']))
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

        $asset = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets',
            $this->payload('SHIFT-KEEP', 25))->assertCreated()->json('asset');

        $this->withHeaders($this->bearer($token))->putJson('/api/management/ea/assets/'.$asset['id'],
            $this->payload('SHIFT-KEEP', 25, ['scope' => 'business']))
            ->assertUnprocessable()
            ->assertJsonPath('error', 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.');

        $this->assertSame('nutzungseinlage', EaAsset::findOrFail($asset['id'])->scope);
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

        $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$assetId.'/book-depreciation', ['year' => 2026],
        )->assertCreated();

        $bookedBefore = EaAssetYear::forCurrentBrand()->findOrFail(
            EaAssetYear::forCurrentBrand()->where('ea_asset_id', $assetId)->where('status', 'booked')->firstOrFail()->id,
        )->toArray();
        $afaBefore = EaEntry::forCurrentBrand()->where('kind_type', 'AfA')->count();

        $response = $this->withHeaders($this->bearer($token))->postJson(
            '/api/management/ea/assets/'.$assetId.'/switch-directory',
            ['reason' => 'Der Betrieb wird im laufenden Jahr privat genutzt.'],
        );
        $response->assertOk()
            ->assertJsonPath('asset.scope', 'nutzungseinlage');

        $receiptNo = (string) $response->json('document.receipt_no');
        $this->assertMatchesRegularExpression('/^WECHSEL-2026-\d{3}$/', $receiptNo);
        $this->assertStringStartsWith('Verzeichniswechsel-Beleg-2026-', (string) $response->json('document.original_name'));
        $this->assertStringEndsWith('.pdf', (string) $response->json('document.original_name'));

        $document = EaDocument::forCurrentBrand()->findOrFail((int) $response->json('document.id'));
        $this->assertSame($receiptNo, $document->receipt_no);
        $this->assertTrue(Storage::disk(BoundFileEncryption::DISK)->exists(
            sprintf('ea/%s/verzeichniswechsel/%s.pdf', BrandRegistry::currentId(), $receiptNo),
        ));
        $this->assertSame(1, EaAssetDocument::forCurrentBrand()
            ->where('ea_asset_id', $assetId)
            ->where('ea_document_id', $document->id)
            ->count());

        $audit = EaAuditLog::forCurrentBrand()
            ->where('action', 'verzeichniswechsel_beleg_created')
            ->where('subject_id', $assetId)
            ->firstOrFail();
        $this->assertSame('business', $audit->payload['old_scope']);
        $this->assertSame('nutzungseinlage', $audit->payload['new_scope']);
        $this->assertSame(50, (int) $audit->payload['business_share']);
        $this->assertSame('Der Betrieb wird im laufenden Jahr privat genutzt.', $audit->payload['reason']);
        $this->assertSame($document->id, (int) $audit->payload['document_id']);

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
        $this->assertSame(1, EaDocument::forCurrentBrand()->where('receipt_no', 'like', 'WECHSEL-%')->count());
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
