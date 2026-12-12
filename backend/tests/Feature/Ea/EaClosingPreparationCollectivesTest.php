<?php

declare(strict_types=1);

namespace Tests\Feature\Ea;

use App\Models\EaAsset;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaMonthlyReport;
use App\Models\EaNumberSequence;
use App\Services\Ea\EaClosingPreparationService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Ercsctt\FileEncryption\Facades\FileEncrypter;
use Illuminate\Support\Facades\Storage;
use Illuminate\Testing\TestResponse;
use Tests\Support\UsesIsolatedTempDirectory;
use Throwable;
use ZipArchive;

/**
 * #466 (Owner-Entscheidung „Ersetzen“): die Abschlussvorbereitung erzeugt je
 * Jahr höchstens zwei Sammelbelege (`NES-…` Nutzungseinlagen, `AFS-…`
 * Abschreibungen) statt Einzel-PDFs je Gut. Die `NE-`-Nummern je Jahreszeile
 * bleiben Zeilen-Referenz; die On-Demand-Einzel-PDF aus der Kartendetail-
 * ansicht bleibt ohne persistierte Dokumentzeile bestehen.
 */
final class EaClosingPreparationCollectivesTest extends EaBookkeepingTestCase
{
    use UsesIsolatedTempDirectory;

    private const URL = '/api/management/ea/closing-preparation';

    /** @var list<string> */
    private array $zipPaths = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->setUpIsolatedTempDirectory();

        Storage::fake('local');
        config([
            'file-encryption.key' => 'base64:'.base64_encode(str_repeat('X', 32)),
        ]);
        app()->forgetInstance('file.encrypter');
        FileEncrypter::clearResolvedInstances();
    }

    protected function tearDown(): void
    {
        foreach ($this->zipPaths as $path) {
            if (is_file($path)) {
                @unlink($path);
            }
        }
        $this->tearDownIsolatedTempDirectory();
        parent::tearDown();
    }

    public function test_preparation_creates_the_ne_collective_with_all_rows_and_the_sum(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Privat-Gut', 30);
        $memberA = $this->createAsset($token, 'Gruppenmitglied A', 30);
        $memberB = $this->createAsset($token, 'Gruppenmitglied B', 30);
        $groupId = $this->createGroup($token, 30);
        $this->assign($token, $groupId, $memberA);
        $this->assign($token, $groupId, $memberB);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 1)
            ->assertJsonPath('prepared.afa_sammel', 0);

        $singleRow = $this->planRow($asset);
        $groupRow = EaAssetGroupYear::forCurrentBrand()
            ->where('ea_asset_group_id', $groupId)->where('year', 2026)->firstOrFail();
        $this->assertSame('NE-2026-001', $singleRow->nutzungseinlage_beleg_no);
        $this->assertSame('NE-2026-002', $groupRow->nutzungseinlage_beleg_no);

        $document = EaDocument::forCurrentBrand()
            ->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $expectedSum = (int) $singleRow->nutzungseinlage_beleg_cents
            + (int) $groupRow->nutzungseinlage_beleg_cents;
        $this->assertSame(2026, (int) $document->year);
        $this->assertSame(12, (int) $document->month);
        $this->assertSame('Sammelbeleg-Nutzungseinlagen-2026.pdf', $document->original_name);
        $this->assertSame('ea/'.BrandRegistry::currentId().'/sammelbeleg/NES-2026-001.pdf', $document->storage_path);
        $this->assertSame($expectedSum, (int) $document->total_cents);
        $this->assertSame('uploaded', $document->status);

        $bytes = $this->decrypt($document);
        $this->assertSame(hash('sha256', $bytes), $document->sha256);
        $text = $this->pdfText($bytes);
        $this->assertStringContainsString('Sammelbeleg der Nutzungseinlagen', $text);
        $this->assertStringContainsString('NES-2026-001', $text);
        $this->assertStringContainsString('Privat-Gut', $text);
        $this->assertStringContainsString('NE-2026-001', $text);
        $this->assertStringContainsString('NE-2026-002', $text);
        $this->assertStringContainsString($this->euro((int) $singleRow->theoretical_depreciation_cents), $text);
        $this->assertStringContainsString($this->euro((int) $singleRow->nutzungseinlage_beleg_cents), $text);
        $this->assertStringContainsString($this->euro($expectedSum), $text);
        $this->assertStringContainsString('nicht gebucht', $text);

        // Genau ein Sammelbeleg der Nutzungseinlagen — keine Einzel-Dokumente.
        $this->assertSame(1, EaDocument::forCurrentBrand()
            ->where('receipt_no', 'like', 'NES-2026-%')->count());
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'nes')->value('current_value'));
    }

    public function test_preparation_creates_the_afa_collective_from_the_booked_entries_without_double_counting(): void
    {
        $token = $this->tokenFor();
        $business = $this->createAsset($token, 'Betriebsgut', 100, 'business');
        $asset = $this->createAsset($token, 'Privat-Gut', 30);
        $member = $this->createAsset($token, 'Gruppenmitglied', 30);
        $groupId = $this->createGroup($token, 30);
        $this->assign($token, $groupId, $member);

        // Die Nutzungseinlagen-Buchungen entstehen vor der Vorbereitung
        // (expliziter Buchungsweg); die betriebliche AfA bucht erst die
        // Vorbereitung.
        $bookings = app(EaNutzungseinlageBookingService::class);
        $bookings->bookAsset($asset->refresh(), 2026);
        $bookings->bookGroup(
            EaAssetGroup::forCurrentBrand()->findOrFail($groupId),
            2026,
        );

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.afa_sammel', 1);

        $businessEntry = EaEntry::forCurrentBrand()
            ->where('receipt_no', 'AV-'.$business->id.'-2026')->firstOrFail();
        $neRow = $this->planRow($asset);
        $neEntry = EaEntry::forCurrentBrand()->findOrFail((int) $neRow->ea_entry_id);
        $groupRow = EaAssetGroupYear::forCurrentBrand()
            ->where('ea_asset_group_id', $groupId)->where('year', 2026)->firstOrFail();
        $groupEntry = EaEntry::forCurrentBrand()->findOrFail((int) $groupRow->ea_entry_id);
        $this->assertSame('NE-2026-001', $neEntry->receipt_no);
        $this->assertSame('NE-2026-002', $groupEntry->receipt_no);

        // Summe exakt aus den drei Buchungen — die `business_use_cents` der
        // Nutzungseinlagen-Zeile darf nicht ein zweites Mal zählen.
        $expectedTotal = (int) $businessEntry->amount_cents
            + (int) $neEntry->amount_cents + (int) $groupEntry->amount_cents;
        $expectedNeSubtotal = (int) $neEntry->amount_cents + (int) $groupEntry->amount_cents;

        $document = EaDocument::forCurrentBrand()
            ->where('receipt_no', 'AFS-2026-001')->firstOrFail();
        $this->assertSame('Sammelbeleg-Abschreibungen-2026.pdf', $document->original_name);
        $this->assertSame($expectedTotal, (int) $document->total_cents);

        $text = $this->pdfText($this->decrypt($document));
        $this->assertStringContainsString('Sammelbeleg der Abschreibungen', $text);
        $this->assertStringContainsString('Betriebsgut', $text);
        $this->assertStringContainsString('AV-'.$business->id.'-2026', $text);
        $this->assertStringContainsString('NE-2026-001', $text);
        $this->assertStringContainsString('NE-2026-002', $text);
        $this->assertStringContainsString($this->euro((int) $businessEntry->amount_cents), $text);
        $this->assertStringContainsString($this->euro($expectedNeSubtotal), $text);
        $this->assertStringContainsString($this->euro($expectedTotal), $text);
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'afs')->value('current_value'));
    }

    public function test_no_collectives_are_created_without_qualifying_rows_or_bookings(): void
    {
        $token = $this->tokenFor();
        $this->createAsset($token, 'Rein-privat', 0);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 0)
            ->assertJsonPath('prepared.afa_sammel', 0);

        $this->assertSame(0, EaDocument::forCurrentBrand()
            ->where('receipt_no', 'like', 'NES-2026-%')->count());
        $this->assertSame(0, EaDocument::forCurrentBrand()
            ->where('receipt_no', 'like', 'AFS-2026-%')->count());
        $this->assertSame(0, EaNumberSequence::whereIn('circle', ['nes', 'afs'])->count());
    }

    public function test_a_rerun_of_the_preparation_does_not_duplicate_the_collectives(): void
    {
        $token = $this->tokenFor();
        $this->createAsset($token, 'Privat-Gut', 30);
        $this->createAsset($token, 'Betriebsgut', 100, 'business');

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 1)
            ->assertJsonPath('prepared.afa_sammel', 1);

        $neDoc = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $afaDoc = EaDocument::forCurrentBrand()->where('receipt_no', 'AFS-2026-001')->firstOrFail();

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 0)
            ->assertJsonPath('prepared.afa_sammel', 0);

        $this->assertSame(1, EaDocument::forCurrentBrand()
            ->where('original_name', 'Sammelbeleg-Nutzungseinlagen-2026.pdf')->count());
        $this->assertSame(1, EaDocument::forCurrentBrand()
            ->where('original_name', 'Sammelbeleg-Abschreibungen-2026.pdf')->count());
        $this->assertSame($neDoc->fresh()->sha256, $neDoc->sha256);
        $this->assertSame($afaDoc->fresh()->sha256, $afaDoc->sha256);
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'nes')->value('current_value'));
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'afs')->value('current_value'));
    }

    public function test_the_december_zip_contains_the_collectives_instead_of_per_asset_singles(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Privat-Gut', 30);
        $this->createAsset($token, 'Betriebsgut', 100, 'business');
        app(EaNutzungseinlageBookingService::class)->bookAsset($asset->refresh(), 2026);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])->assertOk();

        // Die On-Demand-Einzel-PDF aus der Kartendetailansicht bleibt ein
        // reiner Download und landet nicht als Dokument im ZIP.
        $this->withHeaders($this->bearer($token))->get(
            '/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=12&description='
            .urlencode('Jahresabschluss '.$asset->name).'&amount_cents=10000',
        )->assertOk()->assertHeader('Content-Type', 'application/pdf');

        $response = $this->withHeaders($this->bearer($token))
            ->get('/api/management/ea/export/month?year=2026&month=12&scope=all')
            ->assertOk()
            ->assertHeader('Content-Type', 'application/zip');
        $zip = $this->zipFrom($response);
        $names = $this->zipNames($zip);

        // #466-Redo (LOW): exakter Bestand — Monatsbericht plus die beiden
        // Sammelbelege, nichts sonst (keine Einzel-PDF je Gut).
        $this->assertCount(3, $names);
        $sortedNames = $names;
        sort($sortedNames);
        $this->assertSame([
            'Belege/AFS-2026-001-Sammelbeleg-Abschreibungen-2026.pdf',
            'Belege/NES-2026-001-Sammelbeleg-Nutzungseinlagen-2026.pdf',
            'Monatsbericht-2026-12.pdf',
        ], $sortedNames);
        $this->assertSame(
            [],
            array_values(array_filter($names, static fn (string $name): bool => preg_match('#^Belege/NE-\d{4}-\d{3}-#', $name) === 1)),
            'Keine persistierte Einzel-PDF je Gut im Dezember-ZIP.',
        );

        // Die ZIP-Einträge sind byte-identisch die entschlüsselten
        // Sammelbeleg-Dateien der Dokumentzeilen.
        $neDocument = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $afaDocument = EaDocument::forCurrentBrand()->where('receipt_no', 'AFS-2026-001')->firstOrFail();
        $neBytes = $this->decrypt($neDocument);
        $afaBytes = $this->decrypt($afaDocument);
        $this->assertSame($neBytes, $zip->getFromName('Belege/NES-2026-001-Sammelbeleg-Nutzungseinlagen-2026.pdf'));
        $this->assertSame($afaBytes, $zip->getFromName('Belege/AFS-2026-001-Sammelbeleg-Abschreibungen-2026.pdf'));
        $this->assertSame(strlen($neBytes), $zip->statName('Belege/NES-2026-001-Sammelbeleg-Nutzungseinlagen-2026.pdf')['size']);
        $this->assertSame(strlen($afaBytes), $zip->statName('Belege/AFS-2026-001-Sammelbeleg-Abschreibungen-2026.pdf')['size']);
        $zip->close();
    }

    /**
     * #466-Redo (Arch F2): ein später hinzugekommenes Gut mit NE-Zeile und ein
     * später gebuchter AfA-Fall müssen in einem zweiten Vorbereitungslauf in
     * die bereits erzeugten Sammelbelege aufgenommen werden (in-place unter
     * gleicher Nummer, solange der Dezember offen ist) — sonst wären die
     * Sammelbelege beim Dezember-Abschluss unvollständig und der Fehler
     * weder von der Signatur-Sperre noch von der Vollständigkeitsprüfung
     * sichtbar.
     */
    public function test_later_rows_enter_the_collectives_in_a_later_preparation_while_december_is_open(): void
    {
        $token = $this->tokenFor();
        $first = $this->createAsset($token, 'Erstes Privat-Gut', 30);
        $businessFirst = $this->createAsset($token, 'Erstes Betriebsgut', 100, 'business');

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 1)
            ->assertJsonPath('prepared.afa_sammel', 1);

        $neDocument = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $afaDocument = EaDocument::forCurrentBrand()->where('receipt_no', 'AFS-2026-001')->firstOrFail();
        $firstText = $this->pdfText($this->decrypt($neDocument));
        $this->assertStringContainsString('Erstes Privat-Gut', $firstText);
        $this->assertStringNotContainsString('Zweites Privat-Gut', $firstText);
        $neShaBefore = $neDocument->sha256;
        $afaShaBefore = $afaDocument->sha256;

        // Spätere Güter desselben Jahrs: NE-Zeile wird erst im zweiten Lauf
        // nummeriert, die NE-Buchung entsteht über den Buchungsweg, die
        // zweite betriebliche AfA bucht erst der zweite Lauf.
        $second = $this->createAsset($token, 'Zweites Privat-Gut', 30);
        $businessSecond = $this->createAsset($token, 'Zweites Betriebsgut', 100, 'business');
        app(EaNutzungseinlageBookingService::class)->bookAsset($second->refresh(), 2026);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne', 1)
            // Regenerierung vergibt keine neue Nummer (Arch F2, Design B).
            ->assertJsonPath('prepared.ne_sammel', 0)
            ->assertJsonPath('prepared.afa_sammel', 0);

        $neDocument->refresh();
        $afaDocument->refresh();
        $this->assertSame('NE-2026-002', $this->planRow($second)->nutzungseinlage_beleg_no);
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'nes')->value('current_value'));
        $this->assertSame(1, (int) EaNumberSequence::where('circle', 'afs')->value('current_value'));
        $this->assertNotSame($neShaBefore, $neDocument->sha256);
        $this->assertNotSame($afaShaBefore, $afaDocument->sha256);

        $secondText = $this->pdfText($this->decrypt($neDocument));
        $this->assertStringContainsString('Zweites Privat-Gut', $secondText);
        $this->assertStringContainsString('NE-2026-002', $secondText);
        // Das Wort „gebucht“ (das ·-Trennzeichen kodiert dompdf einbyte-fach).
        $this->assertStringContainsString('gebucht', $secondText);

        $afaText = $this->pdfText($this->decrypt($afaDocument));
        $this->assertStringContainsString('Zweites Betriebsgut', $afaText);
        $this->assertStringContainsString('AV-'.$businessSecond->id.'-2026', $afaText);
        $expectedAfaTotal = (int) EaEntry::forCurrentBrand()
            ->where('receipt_no', 'AV-'.$businessFirst->id.'-2026')->value('amount_cents')
            + (int) EaEntry::forCurrentBrand()
                ->where('receipt_no', 'AV-'.$businessSecond->id.'-2026')->value('amount_cents')
            + (int) EaEntry::forCurrentBrand()->findOrFail($this->planRow($second)->ea_entry_id)->amount_cents;
        $this->assertSame($expectedAfaTotal, (int) $afaDocument->total_cents);

        // Je eine auditierte Regenerierung je Sammelbeleg.
        $this->assertSame(1, EaAuditLog::where('action', 'collective_document_regenerated')
            ->where('subject_id', $neDocument->id)->count());
        $this->assertSame(1, EaAuditLog::where('action', 'collective_document_regenerated')
            ->where('subject_id', $afaDocument->id)->count());

        // Unveränderter dritter Lauf: No-Op — gleiche Bytes, kein neues Audit,
        // kein Zähler.
        $neShaAfterSecond = $neDocument->sha256;
        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 0)
            ->assertJsonPath('prepared.afa_sammel', 0);
        $this->assertSame($neShaAfterSecond, $neDocument->fresh()->sha256);
        $this->assertSame(2, EaAuditLog::where('action', 'collective_document_regenerated')->count());

        // Nach der Dezember-Sperre ist der Sammelbeleg unveränderlich: die
        // Vorbereitung antwortet 409 (ANG-Arbeit des dritten Guts) und
        // schreibt nichts.
        $this->createAsset($token, 'Drittes Privat-Gut', 30);
        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);
        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026, 'month' => 12])
            ->assertStatus(409);
        $this->assertSame($neShaAfterSecond, $neDocument->fresh()->sha256);
        $this->assertStringNotContainsString(
            'Drittes Privat-Gut',
            $this->pdfText($this->decrypt($neDocument->fresh())),
        );
    }

    /**
     * #466-Redo 3 (Arch N2): schlägt eine Regenerierung fehl, weil die
     * vorhandene Datei nicht mehr lesbar ist (frühere Bytes korrupt), darf
     * der Fehlerpfad die vorbestehende Sammelbeleg-Datei nicht löschen —
     * die DB-Transaktion rollt zurück, die Datei bleibt stehen und die
     * Dokumentzeile zeigt unverändert auf sie.
     */
    public function test_a_failed_regeneration_never_deletes_the_preexisting_collective_file(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Erstes Privat-Gut', 30);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])->assertOk();
        $document = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $rowBefore = $document->toArray();
        $storagePath = (string) $document->storage_path;

        // Vorhandene Datei unlesbar machen (kein gültiger Envelope mehr).
        Storage::disk('local')->put($storagePath, 'garbage-kein-envelope');

        // Erzwinge eine Divergenz, damit der nächste Lauf regenerieren will.
        $this->createAsset($token, 'Zweites Privat-Gut', 30);

        $thrown = null;
        try {
            app(EaClosingPreparationService::class)->prepare(2026);
        } catch (Throwable $exception) {
            $thrown = $exception;
        }

        $this->assertNotNull($thrown, 'Die Regenerierung muss an der unlesbaren Datei scheitern.');
        $this->assertTrue(
            Storage::disk('local')->exists($storagePath),
            'Die vorbestehende Sammelbeleg-Datei darf im Fehlerpfad nicht gelöscht werden.',
        );
        $this->assertSame('garbage-kein-envelope', Storage::disk('local')->get($storagePath));
        $fresh = $document->fresh();
        $this->assertNotNull($fresh);
        $this->assertSame($rowBefore['sha256'], $fresh->sha256);
        $this->assertSame($rowBefore['size_bytes'], $fresh->size_bytes);
        $this->assertSame($rowBefore['total_cents'], $fresh->total_cents);
        $this->assertSame(0, EaAuditLog::where('action', 'collective_document_regenerated')
            ->where('subject_id', $document->id)->count());
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
    }

    /**
     * #466-Redo 3 (General LOW-1): wird die qualifizierende Menge leer (z. B.
     * einziges NE-Gut auf 0 % gestellt — der Anteils-Sync ist dort ein No-Op),
     * bleibt der zuletzt gültige Sammelbeleg unverändert bestehen; es
     * entsteht kein Leerbeleg und Buchungen/Nummern bleiben unberührt.
     */
    public function test_an_empty_qualifying_set_keeps_the_last_valid_collective_unchanged(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Einziges Privat-Gut', 30);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 1);
        $document = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $rowBefore = $document->toArray();
        $bytesBefore = $this->decrypt($document);

        $asset->forceFill(['business_share' => 0])->save();
        app(EaNutzungseinlageBookingService::class)->syncAfterShareChange($asset->refresh(), 2026);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 0);

        $fresh = $document->fresh();
        $this->assertNotNull($fresh);
        $this->assertSame($rowBefore['sha256'], $fresh->sha256);
        $this->assertSame($rowBefore['total_cents'], $fresh->total_cents);
        $this->assertSame($bytesBefore, $this->decrypt($fresh));
        $this->assertSame(1, EaDocument::forCurrentBrand()
            ->where('receipt_no', 'like', 'NES-2026-%')->count());
        // Buchung/Nummer der Zeile bleiben unberührt (Präsentation-only).
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $this->assertSame(0, EaAuditLog::where('action', 'collective_document_regenerated')->count());
    }

    public function test_a_preexisting_single_document_remains_listed_and_downloadable(): void
    {
        $token = $this->tokenFor();

        // Altbestand vor #466: eine bereits nummerierte Einzel-Dokumentzeile.
        $old = EaDocument::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'receipt_no' => 'ALT-2026-001',
            'original_name' => 'Eigenbeleg-2026-12.pdf',
            'storage_path' => 'ea/test/alt-einzelbeleg.pdf',
            'mime_type' => 'application/pdf',
            'size_bytes' => 18,
            'sha256' => hash('sha256', '%PDF-1.4 altbestand'),
            'status' => 'uploaded',
        ]);
        app(BoundFileEncryption::class)->store(
            (string) $old->storage_path,
            '%PDF-1.4 altbestand',
            BrandRegistry::currentId(),
            (string) $old->id,
        );

        $this->createAsset($token, 'Privat-Gut', 30);
        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])->assertOk();

        $list = $this->withHeaders($this->bearer($token))
            ->getJson('/api/management/ea/documents?year=2026')->assertOk();
        $ids = array_column($list->json('documents') ?? [], 'id');
        $this->assertContains($old->id, $ids);
        $this->assertContains(
            EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail()->id,
            $ids,
        );

        $download = $this->withHeaders($this->bearer($token))
            ->get("/api/management/ea/documents/{$old->id}/download")->assertOk();
        $this->assertSame('%PDF-1.4 altbestand', $download->streamedContent());
    }

    public function test_the_on_demand_single_pdf_creates_no_document_row(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Privat-Gut', 30);
        $before = EaDocument::forCurrentBrand()->count();

        $response = $this->withHeaders($this->bearer($token))->get(
            '/api/management/ea/pdf/nutzungseinlage_beleg?year=2026&month=12&description='
            .urlencode('Beleg der Nutzungseinlage '.$asset->name).'&amount_cents=10000',
        )->assertOk()->assertHeader('Content-Type', 'application/pdf');

        $this->assertStringStartsWith('%PDF', (string) $response->getContent());
        $this->assertSame($before, EaDocument::forCurrentBrand()->count());
    }

    public function test_an_amendment_after_the_collective_references_the_original_beleg_row(): void
    {
        $token = $this->tokenFor();
        $asset = $this->createAsset($token, 'Änderungsgut', 30);
        $bookings = app(EaNutzungseinlageBookingService::class);
        $bookings->syncAfterShareChange($asset->refresh(), 2026);

        $this->withHeaders($this->bearer($token))->postJson(self::URL, ['year' => 2026])
            ->assertOk()
            ->assertJsonPath('prepared.ne_sammel', 1);
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
        $collective = EaDocument::forCurrentBrand()->where('receipt_no', 'NES-2026-001')->firstOrFail();
        $shaBefore = $collective->sha256;

        EaMonthlyReport::create([
            'brand' => BrandRegistry::currentId(),
            'year' => 2026,
            'month' => 12,
            'status' => 'closed',
            'closed_at' => now(),
        ]);

        $asset->forceFill(['business_share' => 40])->save();
        $bookings->syncAfterShareChange($asset->refresh(), 2026);

        $amendment = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.'%')
            ->firstOrFail();
        $this->assertStringContainsString('NE-2026-001', (string) $amendment->note);

        // Die NEÄ-Nummer vergibt weiterhin nur der Berichtigungs-Haken; der
        // Sammelbeleg und die Ursprungszeile bleiben unverändert.
        $this->assertSame(1, app(EaClosingPreparationService::class)->prepareForCorrection(2026));
        $this->assertSame('NEÄ-2026-001', $amendment->fresh()->receipt_no);
        $this->assertSame($shaBefore, $collective->fresh()->sha256);
        $this->assertSame('NE-2026-001', $this->planRow($asset)->nutzungseinlage_beleg_no);
    }

    private function decrypt(EaDocument $document): string
    {
        return app(BoundFileEncryption::class)->read(
            (string) $document->storage_path,
            BrandRegistry::currentId(),
            (string) $document->id,
        );
    }

    /**
     * Betragsziffern der Euro-Anzeige — Spiegel des Zahlenkerns von
     * `EaPdfService::euro()`. Das €-Zeichen selbst kodiert dompdf in der
     * eingebetteten Schrift als Escape; die Bestandstests prüfen deshalb
     * ebenfalls nur die Ziffernfolge.
     */
    private function euro(int $cents): string
    {
        $negative = $cents < 0;
        $absolute = abs($cents);
        $value = number_format(intdiv($absolute, 100), 0, ',', '.')
            .','.str_pad((string) ($absolute % 100), 2, '0', STR_PAD_LEFT);

        return ($negative ? '-' : '').$value;
    }

    /**
     * dompdf komprimiert die Seitenströme mit FlateDecode; die Textinhalte
     * liegen nach dem Inflate als Klartext vor.
     */
    private function pdfText(string $bytes): string
    {
        $text = $bytes;
        preg_match_all('/stream\r?\n(.*?)\r?\nendstream/s', $bytes, $matches, PREG_OFFSET_CAPTURE);

        foreach ($matches[1] ?? [] as [$stream, $offset]) {
            $dictionary = substr($bytes, max(0, $offset - 200), 200);

            if (preg_match('/\/Length\s+(\d+)/', $dictionary, $length) === 1) {
                $stream = substr($bytes, $offset, (int) $length[1]);
            }

            $decoded = @gzuncompress($stream);

            if ($decoded !== false) {
                $text .= $decoded;
            }
        }

        return $text;
    }

    private function zipFrom(TestResponse $response): ZipArchive
    {
        $path = $this->isolatedTempPath('ea-collectives-'.bin2hex(random_bytes(6)).'.zip');
        $directory = dirname($path);
        if (! is_dir($directory)) {
            mkdir($directory, 0755, true);
        }
        file_put_contents($path, $response->streamedContent());
        $this->zipPaths[] = $path;

        $zip = new ZipArchive;
        $this->assertTrue($zip->open($path) === true, 'Das Export-ZIP ist korrupt.');

        return $zip;
    }

    /** @return list<string> */
    private function zipNames(ZipArchive $zip): array
    {
        $names = [];
        for ($index = 0; $index < $zip->numFiles; $index++) {
            $name = $zip->getNameIndex($index);
            if ($name !== false) {
                $names[] = $name;
            }
        }

        return $names;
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
}
