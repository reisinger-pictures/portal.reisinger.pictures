<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Enums\Brand;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaKindService;
use App\Support\BrandRegistry;
use App\Values\BrandConfig;

/**
 * #211/#384: `invoice_no` ist die schreibgeschützte Belegnummer
 * `ANG-<Jahr>-<NNNN>`; das Gut entsteht ohne Nummer, die
 * Abschlussvorbereitung vergibt sie im Kaufjahr. Die Lieferanten-Rechnungsnummer
 * liegt in `supplier_invoice_no`. Bestandsnummern werden nicht umgeschrieben.
 */
class EaAssetInvoiceNumberTest extends EaBookkeepingTestCase
{
    /**
     * @param  array<string, mixed>  $overrides
     * @return array<string, mixed>
     */
    private function createViaApi(string $token, array $overrides = []): array
    {
        $response = $this->withHeaders($this->bearer($token))->postJson('/api/management/ea/assets', array_merge([
            'name' => 'Testgut',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 200000,
            'useful_life_years' => 10,
            'business_share' => 100,
            'method' => 'linear',
        ], $overrides));

        $response->assertCreated();

        return $response->json('asset');
    }

    public function test_closing_preparation_assigns_consecutive_ang_numbers_to_new_assets(): void
    {
        $token = $this->tokenFor();

        $first = $this->createViaApi($token, [
            'name' => 'Erstes Gut',
            'supplier_invoice_no' => 'LIEF-4711',
        ]);
        $second = $this->createViaApi($token, ['name' => 'Zweites Gut']);

        // #384: beim Anlegen gibt es noch keine Nummer und keinen Zähler.
        $this->assertNull($first['invoice_no']);
        $this->assertSame('LIEF-4711', $first['supplier_invoice_no']);
        $this->assertNull($second['invoice_no']);
        $this->assertNull($second['supplier_invoice_no']);
        $this->assertSame(0, EaNumberSequence::count());

        $prepared = $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026]);
        $prepared->assertOk()->assertJsonPath('prepared.ang', 2);

        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($first['id'])->invoice_no);
        $this->assertSame('ANG-2026-0002', EaAsset::findOrFail($second['id'])->invoice_no);

        // Zweite Vorbereitung: idempotent, kein Zählerverbrauch.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 0);
        $this->assertSame(2, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2026)->value('current_value'));
    }

    public function test_the_number_uses_the_purchase_year_and_is_isolated_per_brand(): void
    {
        // «Aktuelles Buchungsjahr» ist 2026; das Zweitjahr 2027 braucht die
        // eingefrorene Zeit im Folgejahr.
        $this->travelTo('2027-06-15 10:00:00');
        $token = $this->tokenFor();

        // Zweites, buchbares Kaufjahr (2025-Käufe holt die Vorbereitung des
        // Folgejahrs nach — eigener Test unten).
        $older = $this->createViaApi($token, [
            'name' => 'Altjahr',
            'purchase_date' => '2027-03-10',
        ]);
        $current = $this->createViaApi($token);

        $this->assertNull($older['invoice_no']);
        $this->assertNull($current['invoice_no']);

        // Ein anderer Brand beginnt im selben Jahr bei 1; der Kreis `ang`
        // teilt sich weder mit `eb`/`r` noch mit anderen Marken.
        $foreign = app(EaAssetCreationService::class)->create([
            'brand' => self::OTHER_BRAND,
            'name' => 'Fremdmarke',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-02-15',
            'cost_cents' => 100000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ], null);

        $this->assertNull($foreign->invoice_no);
        $this->assertSame(0, EaNumberSequence::count());

        // Aufsteigend vorbereiten: 2026 nummeriert nur das 2026er Gut; die
        // 2027er Vorbereitung würde umgekehrt auch 2026er Nachzügler holen.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 1);
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2027])
            ->assertOk()->assertJsonPath('prepared.ang', 1);

        $this->assertSame('ANG-2027-0001', EaAsset::findOrFail($older['id'])->invoice_no);
        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($current['id'])->invoice_no);

        BrandRegistry::set(new BrandConfig(self::OTHER_BRAND, 'SRP', 'rp', 'SRP', null, null));
        try {
            app(EaClosingPreparationService::class)->prepare(2026);
        } finally {
            BrandRegistry::set(Brand::B2B);
        }

        $this->assertSame('ANG-2026-0001', $foreign->fresh()->invoice_no);
        // #466: neben den drei `ang`-Zeilen erzeugen die jahresweiten
        // Vorbereitungen je Brand/Jahr einen eigenen `afs`-Zähler (Sammel-
        // beleg der Abschreibungen) — gezählt wird der `ang`-Bestand, um den
        // dieser Test geht.
        $this->assertSame(3, EaNumberSequence::where('circle', 'ang')->count());
        foreach ([
            [BrandRegistry::currentId(), 2027],
            [BrandRegistry::currentId(), 2026],
            [self::OTHER_BRAND, 2026],
        ] as [$brand, $year]) {
            $this->assertSame(1, EaNumberSequence::where('brand', $brand)
                ->where('circle', 'ang')->where('year', $year)->count());
        }
    }

    /**
     * #384-MEDIUM2: ein heute angelegtes Gut mit Kaufdatum vor dem ersten
     * Buchungsjahr bleibt nicht nummerlos — die Vorbereitung des Folgejahrs
     * nummeriert es in seiner Kaufjahr-Serie nach.
     */
    public function test_a_purchase_before_the_booking_years_is_numbered_by_the_next_preparation(): void
    {
        $token = $this->tokenFor();

        $asset = $this->createViaApi($token, [
            'name' => 'Vorjahr-Gut',
            'purchase_date' => '2025-03-10',
        ]);
        $this->assertNull($asset['invoice_no']);
        $this->assertSame(0, EaNumberSequence::count());

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 1);

        $this->assertSame('ANG-2025-0001', EaAsset::findOrFail($asset['id'])->invoice_no);
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2025)->value('current_value'));

        // Zweite Vorbereitung: idempotent, kein Zählerverbrauch.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 0);
        $this->assertSame('ANG-2025-0001', EaAsset::findOrFail($asset['id'])->invoice_no);
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2025)->value('current_value'));
    }

    public function test_a_number_supplied_at_creation_is_discarded_and_assigned_at_preparation(): void
    {
        $token = $this->tokenFor();

        $legacy = $this->createViaApi($token, ['name' => 'Altbestand', 'invoice_no' => 'RF 16mm']);
        $next = $this->createViaApi($token, ['name' => 'Neues Gut']);

        // #384: ein mitgelieferter Wert erzeugt keine Nummer beim Anlegen.
        $this->assertNull($legacy['invoice_no']);
        $this->assertNull(EaAsset::findOrFail($legacy['id'])->invoice_no);
        $this->assertSame(0, EaNumberSequence::count());

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 2);

        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($legacy['id'])->invoice_no);
        $this->assertSame('ANG-2026-0002', EaAsset::findOrFail($next['id'])->invoice_no);
    }

    public function test_an_existing_ang_number_raises_the_counter_and_grows_past_four_digits(): void
    {
        $token = $this->tokenFor();

        // Bestand (vor #384 angelegt): Nummer bleibt byte-identisch und hebt
        // den Zähler über `raiseTo`, statt selbst eine neue zu erhalten.
        $existing = EaAsset::create([
            'brand' => BrandRegistry::currentId(),
            'name' => 'Import',
            'invoice_no' => 'ANG-2026-9999',
            'supplier' => 'Lieferant',
            'purchase_date' => '2026-01-15',
            'cost_cents' => 100000,
            'useful_life_years' => 5,
            'business_share' => 100,
            'scope' => 'business',
            'method' => 'linear',
        ]);
        $next = $this->createViaApi($token, ['name' => 'Danach']);
        $this->assertNull($next['invoice_no']);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 1);

        $this->assertSame('ANG-2026-9999', $existing->fresh()->invoice_no);
        $this->assertSame('ANG-2026-10000', EaAsset::findOrFail($next['id'])->invoice_no);
        $this->assertSame(10000, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2026)->value('current_value'));

        // Zweite Vorbereitung senkt den Zähler nie ab und vergibt nichts neu.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 0);
        $this->assertSame(10000, (int) EaNumberSequence::where('circle', 'ang')
            ->where('year', 2026)->value('current_value'));
    }

    public function test_an_update_cannot_change_the_assigned_number_but_saves_the_supplier_number(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createViaApi($token);

        // Mit Monat≠Dezember: `ang` wird vergeben, die Dezember-AfA aber
        // noch nicht gebucht — ein Update bleibt so zulässig.
        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026, 'month' => 1])
            ->assertOk()->assertJsonPath('prepared.ang', 1)->assertJsonPath('prepared.afa', 0);

        $response = $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/assets/'.$asset['id'], [
                'name' => 'Korrigiert',
                'invoice_no' => 'GEAENDERT',
                'supplier_invoice_no' => 'RE-2026-77',
                'supplier' => 'Lieferant',
                'purchase_date' => '2026-01-15',
                'cost_cents' => 200000,
                'useful_life_years' => 10,
                'business_share' => 100,
                'method' => 'linear',
            ])->assertOk();

        $this->assertSame('ANG-2026-0001', $response->json('asset.invoice_no'));
        $this->assertSame('RE-2026-77', $response->json('asset.supplier_invoice_no'));
        $this->assertSame('ANG-2026-0001', EaAsset::findOrFail($asset['id'])->invoice_no);
    }

    public function test_a_split_asset_gets_an_ang_number_and_keeps_the_document_and_its_withdrawal(): void
    {
        $token = $this->tokenFor();
        $document = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'receipt_no' => 'LIEF-SPLIT-1',
            'original_name' => 'LIEF-SPLIT-1.pdf',
            'storage_path' => 'ea/'.BrandRegistry::currentId().'/LIEF-SPLIT-1.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 10,
            'sha256' => hash('sha256', 'LIEF-SPLIT-1'),
            'total_cents' => 200000,
            'status' => 'uploaded',
        ]);

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/documents/'.$document->id.'/positions', [
                'positions' => [[
                    'name' => 'Gut A',
                    'label' => 'A Position',
                    'amount_cents' => 200000,
                    'business_share' => 70,
                    'useful_life_years' => 5,
                    'method' => 'linear',
                ]],
            ])->assertCreated();

        $asset = EaAsset::forCurrentBrand()->firstOrFail();
        // #384: das Split-Gut entsteht ohne Nummer; Entnahme ohne `receipt_no`.
        $this->assertNull($asset->invoice_no);
        $this->assertSame('LIEF-SPLIT-1', $asset->supplier_invoice_no);
        $this->assertSame([$document->id], EaAssetDocument::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)->pluck('ea_document_id')->map('intval')->all());

        $entry = EaEntry::forCurrentBrand()->where('kind_type', EaEntnahmeService::KIND)->firstOrFail();
        $this->assertNull($entry->receipt_no);
        $this->assertTrue(str_starts_with((string) $entry->external_id, 'entnahme:'.$asset->id.':'));
        $this->assertSame(
            (int) $entry->id,
            app(EaEntnahmeService::class)->status($asset)['entry_id'],
        );

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/closing-preparation', ['year' => 2026])
            ->assertOk()->assertJsonPath('prepared.ang', 1);

        $this->assertSame('ANG-2026-0001', $asset->fresh()->invoice_no);
        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
        $this->assertSame(
            (int) $entry->id,
            app(EaEntnahmeService::class)->status($asset->fresh())['entry_id'],
        );
    }

    public function test_an_ang_prefix_is_rejected_as_a_manual_entry_receipt_number(): void
    {
        $token = $this->tokenFor();

        $this->withHeaders($this->bearer($token))
            ->postJson('/api/management/ea/entries', [
                'year' => 2026,
                'month' => 5,
                'day' => 15,
                'direction' => 'expense',
                'kind_type' => 'Bürobedarf',
                'description' => 'Reservierter Kreis',
                'business_share' => 100,
                'amount_cents' => 1000,
                'receipt_no' => 'ang-2026-0001',
            ])->assertUnprocessable()
            ->assertJsonPath('errors.receipt_no.0', 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.');

        $this->assertSame(0, EaEntry::forCurrentBrand()->count());
    }

    /**
     * @return array<string, mixed>
     */
    private function entnahmePayload(string $receiptNo): array
    {
        return [
            'year' => 2026,
            'month' => 5,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: Gut',
            'business_share' => 100,
            'amount_cents' => 72000,
            'receipt_no' => $receiptNo,
        ];
    }

    private function storedEntnahme(): EaEntry
    {
        // Die automatische Entnahme trägt die ANG-Nummer des Guts; der
        // Bearbeiten-Dialog muss sie unverändert zurücksenden dürfen.
        app(EaKindService::class)->save([
            'expense' => [],
            'income' => [['type' => 'Entnahme', 'e1a' => '9040', 'share_percent' => null]],
        ]);

        return EaEntry::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 5,
            'day' => 15,
            'direction' => 'income',
            'kind_type' => 'Entnahme',
            'category' => 'Entnahme',
            'description' => 'Entnahme bei Anschaffung: Gut',
            'e1a_code' => '9040',
            'business_share' => 100,
            'amount_cents' => 72000,
            'business_amount_cents' => 72000,
            'receipt_no' => 'ANG-2026-0001',
        ]);
    }

    public function test_an_unchanged_ang_receipt_number_can_be_saved_on_an_entnahme(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntnahme();

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entnahmePayload('ANG-2026-0001'))
            ->assertOk()
            ->assertJsonPath('entry.receipt_no', 'ANG-2026-0001');

        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
    }

    public function test_changing_an_entnahme_receipt_number_to_another_ang_number_is_still_rejected(): void
    {
        $token = $this->tokenFor();
        $entry = $this->storedEntnahme();

        $this->withHeaders($this->bearer($token))
            ->putJson('/api/management/ea/entries/'.$entry->id, $this->entnahmePayload('ang-2026-0002'))
            ->assertUnprocessable()
            ->assertJsonPath('errors.receipt_no.0', 'Die Belegnummer darf nicht mit dem reservierten Präfix "ANG-" beginnen. ANG-Nummern werden ausschließlich für Anlagegüter vergeben.');

        $this->assertSame('ANG-2026-0001', $entry->fresh()->receipt_no);
    }
}
