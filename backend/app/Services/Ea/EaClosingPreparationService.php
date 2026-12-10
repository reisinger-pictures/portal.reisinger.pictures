<?php

declare(strict_types=1);

namespace App\Services\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Reference\ReferenceTables;
use App\Models\EaAsset;
use App\Models\EaAssetDirectorySwitch;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Support\BoundFileEncryption;
use App\Support\BrandRegistry;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;
use InvalidArgumentException;
use Throwable;

/**
 * EAR · Abschlussvorbereitung (#384): die einzige Stelle, die Belegnummern
 * vergibt und die betriebliche AfA am 31.12. bucht.
 *
 * Der Aufruf ist ein expliziter POST vor dem PDF-Download und idempotent: nur
 * leere Nummernfelder werden gefüllt, vorhandene Nummern bleiben byte-identisch
 * und verbrauchen keinen Zähler. Alle Serien sind brand-scoped über die Zeile.
 *
 * Sperr-Verhalten (#384-Fixes): Ein gesperrter Zielmonat bricht die
 * Vorbereitung nur ab, wenn ein Allokator des jeweiligen Aufruf-Umfangs noch
 * Arbeit hätte (rein lesende Pending-Prüfung je Serie); ohne anstehende
 * Arbeit ist der Aufruf ein No-Op mit Null-Zählern, damit Jahres- und
 * Anlagen-PDFs nach der Signatur weiter ladbar bleiben. Ist der Dezember
 * gesperrt, ein Aufruf mit Monat≠12 aber offen, werden die den Dezember
 * berührenden Serien (`ne`, `ne_group`, `neä`) übersprungen statt zu
 * schreiben; `neä` vergibt dann nur {@see prepareForCorrection()}. In
 * diesem Fall laufen `ang`/`r` weiter, ihre `receipt_no`-Backfills auf
 * Buchungen lassen den gesperrten Dezember aber byte-identisch aus
 * (#384-NEW-2).
 *
 * #384-NEW-4: Folge dessen schreibt die Vorbereitung in **keinen**
 * gesperrten Monat — auch nicht jahresweit in einen abgeschlossenen
 * Nicht-Zielmonat. `ia`/`wechsel` überspringen Kandidaten gesperrter
 * Monate in jedem Modus, die `ang`/`r`-Backfills lassen Buchungen
 * gesperrter Monate byte-identisch, und die Pending-Prüfung spiegelt
 * dieselbe Auslassung. Die Nummern an den Stammzeilen selbst
 * (`invoice_no`/`invoice_number`) sind kein Monatsschreibzugriff und
 * bleiben davon unberührt.
 */
final class EaClosingPreparationService
{
    public function __construct(
        private readonly EaNutzungseinlageBelegService $belege = new EaNutzungseinlageBelegService,
        private readonly EaAssetGroupService $groups = new EaAssetGroupService,
        private readonly EaNutzungseinlageBookingService $buchungen = new EaNutzungseinlageBookingService,
        private readonly EaMonthLockService $locks = new EaMonthLockService,
        private readonly EaNumberSequenceService $sequences = new EaNumberSequenceService,
        private readonly EaPdfService $pdf = new EaPdfService,
        private readonly BoundFileEncryption $encryption = new BoundFileEncryption,
        private readonly ?EaKindService $kinds = null,
    ) {}

    /**
     * @return array{ang: int, ne: int, ne_group: int, ia: int, wechsel: int, nea: int, r: int, afa: int}
     */
    public function prepare(int $year, ?int $month = null): array
    {
        EaYear::assertBookable($year);

        if ($month !== null && ($month < 1 || $month > 12)) {
            throw new InvalidArgumentException('Der Monat muss zwischen 1 und 12 liegen.');
        }

        $targetMonth = $month ?? 12;
        $reason = $this->locks->lockReason($year, $targetMonth);
        $decemberLocked = $targetMonth === 12
            ? $reason !== null
            : $this->locks->lockReason($year, 12) !== null;
        // #384-MEDIUM1: mit offenem Zielmonat≠12, aber gesperrtem Dezember
        // laufen die dezembernahen Serien nicht (sie schrieben in
        // Dezember-Zeilen/-Buchungen); der Rest der Vorbereitung läuft.
        $skipDecemberSeries = $month !== null && $month !== 12 && $decemberLocked;

        if ($reason !== null) {
            // HIGH: kein Abbruch ohne anstehende Arbeit im Aufruf-Umfang —
            // sonst wären Jahres-/Anlagen-PDFs nach der Signatur nicht mehr
            // ladbar, obwohl nichts mehr zu vergeben ist.
            $includeAfa = $month === null || $month === 12;
            if (! $this->hasPendingWork($year, $month, ! $skipDecemberSeries, $includeAfa)) {
                return $this->zeroCounters();
            }

            throw new InvalidArgumentException(sprintf(
                'Der %s Monat %d-%02d ist gesperrt; die Abschlussvorbereitung schreibt nichts.',
                $reason === 'closed' ? 'abgeschlossene' : 'signierte',
                $year,
                $targetMonth,
            ));
        }

        // Reihenfolge nach Spec §1: `ang` → `ne` (Einzelgüter) → `ne`
        // (private Gruppen) → `ia` → `wechsel` → `neä` → `r` → AfA-Dezember.
        $prepared = [
            'ang' => $this->prepareAng($year),
            'ne' => $skipDecemberSeries ? 0 : $this->prepareNutzungseinlagen($year),
            'ne_group' => $skipDecemberSeries ? 0 : $this->prepareNutzungseinlagenGruppen($year),
            'ia' => $this->prepareInterneAusgaben($year, $month),
            'wechsel' => $this->prepareVerzeichniswechsel($year, $month),
            'nea' => $skipDecemberSeries ? 0 : $this->buchungen->allocateAmendments($year),
            'r' => $this->prepareRechnungen($year),
            'afa' => 0,
        ];

        // #393-HIGH2: revisitable Backfills. Die `ang`/`r`-Vergabe oben
        // schreibt die Nummer nur in offene Buchungsmonate; eine Buchung in
        // einem damals gesperrten Monat bliebe sonst für immer ohne Nummer,
        // weil die Kandidatenfilter nur unnummerierte Stammzeilen sehen.
        // Dieser Pass zieht die bereits vergebene Stammnummer auf
        // nummernlose Buchungen nach, sobald deren Monat offen ist — ohne
        // Zähler zu verbrauchen (die Nummer wurde bei der Vergabe schon
        // gezählt und auditiert).
        $this->backfillEntnahmeReceiptNos($year);
        $this->backfillInvoiceReceiptNos($year);

        // Die betriebliche AfA gehört immer am 31.12.; ohne Monat oder mit
        // Dezember als Zielmonat ist sie Teil der Vorbereitung.
        if ($month === null || $month === 12) {
            $prepared['afa'] = $this->prepareBetrieblicheAfa($year);
        }

        return $prepared;
    }

    /**
     * #384-B2: Vorbereitung der Berichtigungs-PDF. Die Berichtigung
     * behandelt gerade den signierten Zielmonat, den der Sperr-Guard von
     * {@see prepare()} zu Recht ablehnt — deshalb vergibt diese Methode
     * ausschließlich die fehlenden `NEÄ`-Änderungsnummern des Jahrs.
     * Kein Aufruf in GET-PDF-Endpunkten.
     */
    public function prepareForCorrection(int $year): int
    {
        return $this->buchungen->allocateAmendments($year);
    }

    /** #384-NEW-4: gesperrte Monate (abgeschlossen oder signiert) schreibt prepare() nie. */
    private function isMonthLocked(int $year, int $month): bool
    {
        return $this->locks->lockReason($year, $month) !== null;
    }

    /** @return array{ang: int, ne: int, ne_group: int, ia: int, wechsel: int, nea: int, r: int, afa: int} */
    private function zeroCounters(): array
    {
        return [
            'ang' => 0, 'ne' => 0, 'ne_group' => 0, 'ia' => 0,
            'wechsel' => 0, 'nea' => 0, 'r' => 0, 'afa' => 0,
        ];
    }

    /**
     * Rein lesende Pending-Prüfung je Serie für den Sperr-Fall: dieselben
     * Filter wie die Allokatoren (inkl. Berechtigungs-Guards wie der
     * 0-%-Regel), nur als `exists`/Listenprüfung ohne Schreibzugriff und
     * ohne Zählerverbrauch. `$month` begrenzt `ia`/`wechsel` wie im
     * jeweiligen Allokator; `null` meint das ganze Jahr.
     */
    private function hasPendingWork(int $year, ?int $month, bool $includeDecemberSeries, bool $includeAfa): bool
    {
        if ($this->pendingAng($year) || $this->pendingRechnungen($year)
            || $this->pendingInterneAusgaben($year, $month)
            || $this->pendingVerzeichniswechsel($year, $month)) {
            return true;
        }

        if ($includeDecemberSeries
            && ($this->pendingNutzungseinlagen($year)
                || $this->pendingNutzungseinlagenGruppen($year)
                || $this->pendingAmendments($year))) {
            return true;
        }

        return $includeAfa && $this->pendingBetrieblicheAfa($year);
    }

    private function pendingAng(int $year): bool
    {
        return EaAsset::forCurrentBrand()
            ->whereYear('purchase_date', '<=', $year)
            ->where(static function ($query): void {
                $query->whereNull('invoice_no')->orWhere('invoice_no', '');
            })
            ->exists();
    }

    private function pendingNutzungseinlagen(int $year): bool
    {
        $rows = EaAssetYear::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('nutzungseinlage_beleg_no')->orWhere('nutzungseinlage_beleg_no', '');
            })
            ->get();

        foreach ($rows as $row) {
            $asset = EaAsset::forCurrentBrand()->find($row->ea_asset_id);
            if ($asset instanceof EaAsset && $asset->isNutzungseinlage()
                && $asset->ea_asset_group_id === null && $asset->effectiveBusinessShare() > 0
                && (int) ($row->usage_percent ?? 100 - (int) $row->private_use_percent) > 0) {
                return true;
            }
        }

        return false;
    }

    private function pendingNutzungseinlagenGruppen(int $year): bool
    {
        $rows = EaAssetGroupYear::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('nutzungseinlage_beleg_no')->orWhere('nutzungseinlage_beleg_no', '');
            })
            ->get();

        foreach ($rows as $row) {
            $group = EaAssetGroup::forCurrentBrand()->find($row->ea_asset_group_id);
            if ($group instanceof EaAssetGroup && (int) $group->business_share > 0
                && (int) ($row->usage_percent ?? 0) > 0) {
                return true;
            }
        }

        return false;
    }

    private function pendingInterneAusgaben(int $year, ?int $month): bool
    {
        $entries = EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            ->where('category', 'Interne Ausgabe')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->get();

        foreach ($entries as $entry) {
            // #384-NEW-4: ein Rückstand in einem gesperrten Monat kann von
            // der Vorbereitung nie gearbeitet werden — sonst 409 für immer.
            if ($this->isMonthLocked($year, (int) $entry->month)) {
                continue;
            }

            $brand = BrandRegistry::normalizeId($entry->brand) ?? BrandRegistry::currentId();
            $path = sprintf('ea/%s/eigenbeleg/ia-%d.pdf', $brand, (int) $entry->id);
            $document = EaDocument::forCurrentBrand()->where('storage_path', $path)->first();

            // Spiegelt den Allokator (#384-NEW-3): ein Beleg mit bereits
            // gesetzter Nummer ist keine anstehende Arbeit mehr.
            if ($document instanceof EaDocument
                && ($document->receipt_no === null || $document->receipt_no === '')) {
                return true;
            }
        }

        return false;
    }

    private function pendingVerzeichniswechsel(int $year, ?int $month): bool
    {
        $switches = EaAssetDirectorySwitch::forCurrentBrand()
            ->whereNull('ea_document_id')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->whereYear('switched_at', $year)
            ->when($month !== null, static fn ($query) => $query->whereMonth('switched_at', $month))
            ->get();

        foreach ($switches as $switch) {
            // #384-NEW-4: Spiegel des Allokators — ein Wechsel in einem
            // gesperrten Monat ist keine anstehende Arbeit.
            if (! $this->isMonthLocked(
                (int) $switch->switched_at->format('Y'),
                (int) $switch->switched_at->format('n'),
            )) {
                return true;
            }
        }

        return false;
    }

    private function pendingAmendments(int $year): bool
    {
        $entries = EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->where('external_id', 'like', EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.'%')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->get();

        foreach ($entries as $entry) {
            $parts = explode(':', (string) $entry->external_id);
            $assetId = isset($parts[1]) && ctype_digit($parts[1]) ? (int) $parts[1] : null;
            $asset = $assetId === null ? null : EaAsset::forCurrentBrand()->find($assetId);

            // Spiegelt den 0-%-Guard von `allocateAmendments`.
            if (! ($asset instanceof EaAsset && $asset->effectiveBusinessShare() === 0)) {
                return true;
            }
        }

        return false;
    }

    private function pendingRechnungen(int $year): bool
    {
        return EaInvoicePreparation::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('invoice_number')->orWhere('invoice_number', '');
            })
            ->exists();
    }

    private function pendingBetrieblicheAfa(int $year): bool
    {
        // #396: auch gruppierte Betriebsgüter buchen ihre AfA hier — der
        // manuelle Endpunkt lehnt sie ab; ihr Einzelplan trägt den Betrag.
        $assets = EaAsset::forCurrentBrand()
            ->where('scope', 'business')
            ->get();

        foreach ($assets as $asset) {
            $plan = $asset->years()->where('year', $year)->first();
            if ($plan instanceof EaAssetYear && $plan->ea_entry_id === null
                && (int) $plan->business_use_cents > 0) {
                return true;
            }
        }

        return false;
    }

    /**
     * #384/§3.8: die 31.12.-Buchung eines betrieblichen Anlageguts. Die
     * Beträge stammen unverändert aus `business_use_cents` der Jahreszeile.
     * Idempotent über `ea_asset_years.ea_entry_id`.
     *
     * @return array{entry: EaEntry|null, already_booked: bool}
     */
    public function allocateBusinessDepreciation(EaAsset $asset, int $year): array
    {
        EaYear::assertBookable($year);

        // Die Sperre prüft prepare() vor allen Schreibzugriffen. Der direkte
        // Buchungs-Endpunkt lehnt betriebliche Güter seit #396 ab (#396,
        // Option (b): 422 mit Verweis auf die Abschlussvorbereitung) — dieser
        // Allokator läuft nur noch über die Vorbereitung.
        $plan = $asset->years()->where('year', $year)->firstOrFail();

        return DB::transaction(function () use ($asset, $plan, $year): array {
            $locked = EaAssetYear::forCurrentBrand()
                ->whereKey($plan->getKey())
                ->lockForUpdate()
                ->firstOrFail();

            if ($locked->ea_entry_id !== null) {
                return [
                    'entry' => EaEntry::forCurrentBrand()->findOrFail($locked->ea_entry_id),
                    'already_booked' => true,
                ];
            }

            $cents = (int) $locked->business_use_cents;
            if ($cents <= 0) {
                return ['entry' => null, 'already_booked' => false];
            }

            $number = 'AV-'.$asset->id.'-'.$year;
            $entry = EaEntry::create([
                'brand' => $asset->brand,
                'year' => $year,
                'month' => 12,
                'day' => 31,
                'direction' => 'expense',
                'kind_type' => 'AfA',
                // D-107: Systembuchung mit festem Namen, keine Anlagenkategorie.
                'category' => 'AfA',
                'description' => 'Jahresabschluss '.$asset->name,
                'e1a_code' => $this->categoryCode((string) $asset->category),
                'business_share' => 100,
                'amount_cents' => $cents,
                'business_amount_cents' => $cents,
                'receipt_no' => $number,
                'note' => 'Automatische AfA-Buchung aus dem Anlagegut '.$asset->name,
            ]);

            $locked->forceFill([
                'ea_entry_id' => $entry->id,
                'booked_at' => now(),
                'status' => 'booked',
            ])->save();

            EaAuditLog::create([
                'brand' => BrandRegistry::currentId(),
                'user_id' => auth('api')->id(),
                'action' => 'booked_depreciation',
                'subject_type' => 'ea_asset',
                'subject_id' => $asset->id,
                'payload' => [
                    'cost_cents' => $asset->cost_cents,
                    'method' => $asset->method,
                    'business_share' => $asset->business_share,
                    'year' => $year,
                    'entry_id' => $entry->id,
                ],
            ]);
            $this->auditNumber('afa', $year, $number, 'ea_asset', (int) $asset->id);

            return ['entry' => $entry, 'already_booked' => false];
        });
    }

    private function prepareNutzungseinlagen(int $year): int
    {
        $count = 0;
        $rows = EaAssetYear::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('nutzungseinlage_beleg_no')->orWhere('nutzungseinlage_beleg_no', '');
            })
            ->orderBy('id')
            ->get();

        foreach ($rows as $row) {
            $asset = EaAsset::forCurrentBrand()->find($row->ea_asset_id);
            if (! $asset instanceof EaAsset || ! $asset->isNutzungseinlage()
                || $asset->ea_asset_group_id !== null || $asset->effectiveBusinessShare() <= 0
                || (int) ($row->usage_percent ?? 100 - (int) $row->private_use_percent) <= 0) {
                continue;
            }

            $number = $this->belege->allocateForYear($asset, $row);
            if ($number === null) {
                continue;
            }

            $this->assignEntryReceiptNo($row->ea_entry_id === null ? null : (int) $row->ea_entry_id, $number);
            $this->auditNumber('ne', $year, $number, 'ea_asset', (int) $asset->id);
            $count++;
        }

        return $count;
    }

    private function prepareNutzungseinlagenGruppen(int $year): int
    {
        $count = 0;
        $rows = EaAssetGroupYear::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('nutzungseinlage_beleg_no')->orWhere('nutzungseinlage_beleg_no', '');
            })
            ->orderBy('id')
            ->get();

        foreach ($rows as $row) {
            $group = EaAssetGroup::forCurrentBrand()->find($row->ea_asset_group_id);
            if (! $group instanceof EaAssetGroup || (int) $group->business_share <= 0
                || (int) ($row->usage_percent ?? 0) <= 0) {
                continue;
            }

            $number = $this->groups->allocateForYear($group, $row);
            if ($number === null) {
                continue;
            }

            $this->assignEntryReceiptNo($row->ea_entry_id === null ? null : (int) $row->ea_entry_id, $number);
            $this->auditNumber('ne', $year, $number, 'ea_asset_group', (int) $group->id);
            $count++;
        }

        return $count;
    }

    /**
     * #384/§3.6: `ANG-<Kaufjahr>-<NNNN>` für Güter ohne Nummer mit
     * Kaufjahr ≤ Vorbereitungsjahr. Auch Vorjahre vor dem ersten
     * Buchungsjahr (z. B. Kauf 2025, heute angelegt) werden so nachträglich
     * nummeriert — die Serie ist das Kaufjahr, der Floor je Kaufjahr wie
     * bisher. Vorhandene Nummern bleiben byte-identisch; der Zähler wird
     * vorher per `raiseTo` auf den höchsten Bestand angehoben, damit die
     * Vergabe nie eine belegte Nummer wiederholt. Die Entnahme-Buchung
     * erhält dieselbe Nummer an `receipt_no` nachgezogen (ihr `external_id`
     * ist stabil und bleibt unverändert).
     *
     * Jahrbasis: Die `ANG`-Jahreszahl und der Sequenzkreis sind das
     * **Kaufjahr** des Guts (Gruppierung oben, Catch-up für
     * Kaufjahr ≤ Vorbereitungsjahr). Die Beleg-Füllung unten richtet sich
     * dagegen nach dem **Vorbereitungsjahr** (`$year`): `ea_documents.year`
     * ist das Buchungsjahr des Belegs aus dem Upload, und die Nummer wird
     * in der Abschlussvorbereitung genau dieses Buchungsjahrs festgelegt
     * (Owner-Entscheidung 2026-12-10).
     *
     * Beleg-Nachzug (Owner-Entscheidung 2026-12-10): Ein mit dem Gut
     * erstellter, über die Pivot `ea_asset_documents` verknüpfter Beleg
     * wird nummerlos hochgeladen. Hat das Gut nach diesem Pass eine
     * `ANG`-Nummer — frisch hier vergeben oder aus dem Bestand —, erhalten
     * seine mit dem Gut verknüpften Belege des Vorbereitungsjahrs mit noch
     * leerer `receipt_no` genau diese Nummer: die Belegnummer folgt der
     * Gutnummer, nie einer Lieferanten- oder Dateinummer. Der Nachzug
     * läuft zweistufig wie die Buchungs-Nachzüge (#393-HIGH2): atomar in der
     * Vergabe-Transaktion für frische Nummern und als revisitable Pass
     * ({@see self::backfillAssetDocumentReceiptNos()}) für Bestandsnummern —
     * ein später zu einem längst nummerierten Gut hochgeladener nummerloser
     * Beleg erhält seine Nummer damit beim nächsten Lauf des
     * Buchungsjahrs, ohne dass ein Zähler verbraucht wird. Nur `null`-
     * Nummern werden gefüllt (idempotent, Bestand bleibt byte-identisch),
     * nur brand-scoped; `ea_asset_years`-Nummern und die Gutnummer selbst
     * werden davon nicht berührt. Der Pass hat keinen Scope-Filter und
     * umfasst daher auch Nutzungseinlage-Güter — ihre `ANG`-Nummer entsteht
     * in genau diesem Pass (die separate `NE`-Serie bleibt unberührt). Ein
     * eigener Audit-Eintrag je Beleg entsteht nicht: die `ANG`-Vergabe
     * auditiert bereits je Gut (`receipt_number_assigned`), ein Muster für
     * Beleg-Metadatenänderungen existiert daneben nicht.
     *
     * Sperre: Die Monats-Sperre wird für diese Füllung bewusst **nicht**
     * geprüft. Sie gilt für Buchungen — ein gesperrter Monat wird nie als
     * Buchung (`ea_entries`) geschrieben (die Entnahme-Füllung oben hält
     * das weiter ein). Das Füllen der eigenen Nummer des Belegs ist kein
     * Buchungsschreibzugriff; der Sperr-Guard von {@see prepare()} für den
     * Zielmonat bleibt davon unberührt.
     */
    private function prepareAng(int $year): int
    {
        $brand = BrandRegistry::currentId();
        $assets = EaAsset::forCurrentBrand()
            ->whereYear('purchase_date', '<=', $year)
            ->where(static function ($query): void {
                $query->whereNull('invoice_no')->orWhere('invoice_no', '');
            })
            ->orderBy('id')
            ->get();

        $purchaseYearOf = static fn (EaAsset $asset): int => (int) substr((string) $asset->purchase_date, 0, 4);
        $count = 0;

        foreach ($assets->groupBy($purchaseYearOf) as $purchaseYearKey => $yearAssets) {
            $purchaseYear = (int) $purchaseYearKey;
            $prefix = 'ANG-'.$purchaseYear.'-';
            $existing = EaAsset::forCurrentBrand()
                ->where('invoice_no', 'like', $prefix.'%')
                ->pluck('invoice_no');
            $this->raiseToExistingFloor($brand, 'ang', $purchaseYear, $prefix, $existing);

            foreach ($yearAssets as $asset) {
                $number = DB::transaction(function () use ($asset, $brand, $purchaseYear, $year): ?string {
                    $locked = EaAsset::forCurrentBrand()
                        ->whereKey($asset->getKey())
                        ->lockForUpdate()
                        ->firstOrFail();

                    if ($locked->invoice_no !== null && $locked->invoice_no !== '') {
                        return null;
                    }

                    $value = $this->sequences->next($brand, 'ang', $purchaseYear);
                    $receiptNo = 'ANG-'.$purchaseYear.'-'.EaNumberSequenceService::format($value, 4);
                    $locked->forceFill(['invoice_no' => $receiptNo])->save();

                    // #384-NEW-2/NEW-4: die Entnahme-Buchung erhält die
                    // Nummer nur in einem offenen Monat — Buchungen
                    // gesperrter Monate bleiben byte-identisch; die Nummer
                    // am Gut selbst wird trotzdem vergeben.
                    $entnahmeEntries = EaEntry::forCurrentBrand()
                        ->where('external_id', 'like', EaEntnahmeService::EXTERNAL_PREFIX.$locked->id.':%')
                        ->where(static function ($query): void {
                            $query->whereNull('receipt_no')->orWhere('receipt_no', '');
                        })
                        ->get();

                    foreach ($entnahmeEntries as $entnahmeEntry) {
                        if ($this->isMonthLocked((int) $entnahmeEntry->year, (int) $entnahmeEntry->month)) {
                            continue;
                        }

                        $entnahmeEntry->forceFill(['receipt_no' => $receiptNo])->save();
                    }

                    // Owner-Entscheidung 2026-12-10: nummerlose, mit dem Gut
                    // verknüpfte Belege des Vorbereitungsjahrs erhalten die
                    // frisch vergebene Gutnummer — atomar mit der Vergabe;
                    // Bestandsnummern deckt der revisitable Pass unten ab.
                    // Bewusst ohne Monats-Sperre (s. Docblock).
                    $this->fillAssetDocumentReceiptNos($locked, $receiptNo, $year);

                    return $receiptNo;
                });

                if ($number === null) {
                    continue;
                }

                $this->auditNumber('ang', $purchaseYear, $number, 'ea_asset', (int) $asset->id);
                $count++;
            }
        }

        // Revisitable Nachzug für Güter, die ihre Nummer bereits hatten
        // (s. Docblock): läuft auch ohne frische Vergabe in diesem Lauf.
        $this->backfillAssetDocumentReceiptNos($year);

        return $count;
    }

    /**
     * Revisitable Beleg-Nachzug (Owner-Entscheidung 2026-12-10, Spiegel der
     * Buchungs-Nachzüge #393-HIGH2): Jedes Gut mit `ANG`-Nummer — frisch in
     * diesem Lauf vergeben oder aus dem Bestand — füllt seine nummerlosen
     * verknüpften Belege des Vorbereitungsjahrs. Ein später hochgeladener
     * nummerloser Beleg eines längst nummerierten Guts erhält seine Nummer
     * damit beim nächsten Lauf; der Pass verbraucht keinen Zähler und
     * schreibt weder `ea_assets.invoice_no` noch Jahreszeilen.
     */
    private function backfillAssetDocumentReceiptNos(int $year): void
    {
        $assets = EaAsset::forCurrentBrand()
            ->whereYear('purchase_date', '<=', $year)
            ->whereNotNull('invoice_no')
            ->where('invoice_no', '!=', '')
            ->orderBy('id')
            ->get();

        foreach ($assets as $asset) {
            $this->fillAssetDocumentReceiptNos($asset, (string) $asset->invoice_no, $year);
        }
    }

    /**
     * Füllt nur leere `receipt_no` der mit dem Gut verknüpften Belege des
     * Jahrs (s. Docblock von {@see self::prepareAng()}).
     */
    private function fillAssetDocumentReceiptNos(EaAsset $asset, string $number, int $year): void
    {
        EaDocument::forCurrentBrand()
            ->where('year', $year)
            ->whereHas('assetDocuments', static function ($query) use ($asset): void {
                $query->where('brand', BrandRegistry::currentId())
                    ->where('ea_asset_id', $asset->id);
            })
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->update(['receipt_no' => $number]);
    }

    /**
     * #384/§3.4: `IA-<Jahr>-<NNN>` für interne Ausgaben des Buchungsmonats
     * (ohne Monat: des ganzen Jahrs). Die Buchung entstand ohne Nummer,
     * ihr Beleg unter `ea/<brand>/eigenbeleg/ia-<entryId>.pdf`; die
     * Vorbereitung setzt beide `receipt_no`, verschiebt die verschlüsselte
     * Datei auf den nummernbasierten Bestandspfad und auditiert. Der
     * Chiffre-Kontext (`BoundFileEncryption`) hängt an Brand + Dokument-ID
     * im Envelope, nicht am Pfad — das Verschieben ist deshalb sicher.
     * Eine Buchung ohne auffindbaren Beleg bleibt ohne Nummer.
     */
    private function prepareInterneAusgaben(int $year, ?int $month): int
    {
        $entries = EaEntry::forCurrentBrand()
            ->where('year', $year)
            ->when($month !== null, static fn ($query) => $query->where('month', $month))
            // Feste Systemkategorie des internen Ausgabepfads
            // (EaInterneAusgabeController::CATEGORY).
            ->where('category', 'Interne Ausgabe')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->orderBy('id')
            ->get();

        $count = 0;
        foreach ($entries as $entry) {
            // #384-NEW-4: in keinem Modus in einen gesperrten Monat
            // schreiben — jahresweit ebenso wenig wie im Zielmonat-Modus.
            if ($this->isMonthLocked($year, (int) $entry->month)) {
                continue;
            }

            $brand = BrandRegistry::normalizeId($entry->brand) ?? BrandRegistry::currentId();
            $oldPath = sprintf('ea/%s/eigenbeleg/ia-%d.pdf', $brand, (int) $entry->id);
            $document = EaDocument::forCurrentBrand()
                ->where('storage_path', $oldPath)
                ->first();

            if (! $document instanceof EaDocument) {
                continue;
            }

            $newPath = null;
            $moved = false;
            try {
                $number = DB::transaction(function () use ($entry, $document, $brand, $year, $oldPath, &$newPath, &$moved): ?string {
                    $lockedEntry = EaEntry::forCurrentBrand()
                        ->whereKey($entry->getKey())
                        ->lockForUpdate()
                        ->firstOrFail();
                    $lockedDocument = EaDocument::forCurrentBrand()
                        ->whereKey($document->getKey())
                        ->lockForUpdate()
                        ->firstOrFail();

                    if (($lockedEntry->receipt_no !== null && $lockedEntry->receipt_no !== '')
                        || ($lockedDocument->receipt_no !== null && $lockedDocument->receipt_no !== '')) {
                        return null;
                    }

                    $value = $this->sequences->next($brand, 'ia', $year);
                    $receiptNo = sprintf('IA-%d-%s', $year, EaNumberSequenceService::format($value));
                    $newPath = sprintf('ea/%s/eigenbeleg/%s.pdf', $brand, $receiptNo);

                    $disk = Storage::disk(BoundFileEncryption::DISK);
                    $disk->makeDirectory(dirname($newPath));
                    $disk->move($oldPath, $newPath);
                    $moved = true;

                    $lockedEntry->forceFill(['receipt_no' => $receiptNo])->save();
                    $lockedDocument->forceFill([
                        'receipt_no' => $receiptNo,
                        'storage_path' => $newPath,
                    ])->save();

                    return $receiptNo;
                });
            } catch (Throwable $exception) {
                // Die Datenbank ist zurückgerollt; eine bereits verschobene
                // Datei gehört an den alten Pfad zurück, nicht in den Müll.
                if ($moved && $newPath !== null) {
                    $this->moveFileBack($newPath, $oldPath);
                } else {
                    $this->discardFile($newPath);
                }

                throw $exception;
            }

            if ($number === null) {
                continue;
            }

            $this->auditNumber('ia', $year, $number, 'ea_entry', (int) $entry->id);
            $count++;
        }

        return $count;
    }

    /**
     * #384/§3.5: je Wechsel-Datensatz ohne Beleg erzeugt die Vorbereitung
     * Nummer `WECHSEL-<Jahr>-<NNN>` (Jahr/Monat aus `switched_at`), PDF,
     * verschlüsselte Datei, Dokumentzeile, `ea_asset_documents` und Audit —
     * ausschließlich aus dem gespeicherten Datensatz.
     */
    private function prepareVerzeichniswechsel(int $year, ?int $month): int
    {
        $switches = EaAssetDirectorySwitch::forCurrentBrand()
            ->whereNull('ea_document_id')
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->whereYear('switched_at', $year)
            ->when($month !== null, static fn ($query) => $query->whereMonth('switched_at', $month))
            ->orderBy('id')
            ->get();

        $count = 0;
        foreach ($switches as $switch) {
            $asset = $switch->asset;
            if (! $asset instanceof EaAsset) {
                continue;
            }

            $brand = BrandRegistry::normalizeId($switch->brand) ?? BrandRegistry::currentId();
            $switchYear = (int) $switch->switched_at->format('Y');
            $switchMonth = (int) $switch->switched_at->format('n');

            // #384-NEW-4: der Beleg eines Wechsels in einem gesperrten
            // Monat entsteht nicht still nachträglich — der Datensatz
            // bleibt dokumentlos stehen.
            if ($this->isMonthLocked($switchYear, $switchMonth)) {
                continue;
            }

            $storagePath = null;

            try {
                $number = DB::transaction(function () use (
                    $switch, $asset, $brand, $switchYear, $switchMonth, &$storagePath,
                ): ?string {
                    $locked = EaAssetDirectorySwitch::forCurrentBrand()
                        ->whereKey($switch->getKey())
                        ->lockForUpdate()
                        ->firstOrFail();

                    if ($locked->ea_document_id !== null
                        || ($locked->receipt_no !== null && $locked->receipt_no !== '')) {
                        return null;
                    }

                    $value = $this->sequences->next($brand, 'wechsel', $switchYear);
                    $receiptNo = sprintf('WECHSEL-%d-%s', $switchYear, EaNumberSequenceService::format($value));
                    $pdfBytes = $this->pdf->verzeichniswechselBeleg([
                        // Gespeicherter Namens-Snapshot des Wechsels (#384-Fix);
                        // Fallback nur für Altzeilen ohne Snapshot.
                        'name' => (string) (($locked->name !== null && $locked->name !== '') ? $locked->name : $asset->name),
                        'old_scope' => $this->scopeLabel((string) $locked->old_scope),
                        'new_scope' => $this->scopeLabel((string) $locked->new_scope),
                        'business_share' => (int) $locked->business_share,
                        'reason' => (string) $locked->reason,
                        'receipt_no' => $receiptNo,
                    ]);
                    $storagePath = sprintf('ea/%s/verzeichniswechsel/%s.pdf', $brand, $receiptNo);

                    $document = EaDocument::create([
                        'brand' => $brand,
                        'year' => $switchYear,
                        'month' => $switchMonth,
                        'receipt_no' => $receiptNo,
                        'original_name' => sprintf('Verzeichniswechsel-Beleg-%d-%02d.pdf', $switchYear, $switchMonth),
                        'storage_path' => $storagePath,
                        'mime_type' => 'application/pdf',
                        'size_bytes' => strlen($pdfBytes),
                        'sha256' => hash('sha256', $pdfBytes),
                        'status' => 'uploaded',
                    ]);
                    $this->encryption->store($storagePath, $pdfBytes, $brand, (string) $document->id);

                    EaAssetDocument::firstOrCreate([
                        'brand' => $brand,
                        'ea_asset_id' => $asset->id,
                        'ea_document_id' => $document->id,
                    ]);

                    $locked->forceFill([
                        'ea_document_id' => $document->id,
                        'receipt_no' => $receiptNo,
                    ])->save();

                    return $receiptNo;
                });
            } catch (Throwable $exception) {
                $this->discardFile($storagePath);

                throw $exception;
            }

            if ($number === null) {
                continue;
            }

            $this->auditNumber('wechsel', $switchYear, $number, 'ea_asset', (int) $asset->id);
            $count++;
        }

        return $count;
    }

    /**
     * #384/§3.7: `R-<Jahr>-<NNN>` für Vorbereitungen des Jahrs ohne Nummer,
     * mit dem Floor aus dem Bestand (inkl. gelöschter Zeilen, deren Nummer
     * den Unique-Index bis zum Purge hält). Bereits bezahlte Vorbereitungen
     * mit vorhandener Nummer/`external_id` bleiben byte-identisch; bei
     * neueren Buchungen wird `receipt_no` auf die vergebene Nummer
     * nachgezogen.
     */
    private function prepareRechnungen(int $year): int
    {
        $brand = BrandRegistry::currentId();
        $preparations = EaInvoicePreparation::forCurrentBrand()
            ->where('year', $year)
            ->where(static function ($query): void {
                $query->whereNull('invoice_number')->orWhere('invoice_number', '');
            })
            ->orderBy('id')
            ->get();

        if ($preparations->isEmpty()) {
            return 0;
        }

        $prefix = 'R-'.$year.'-';
        $existing = EaInvoicePreparation::withTrashed()
            ->where('brand', $brand)
            ->where('invoice_number', 'like', $prefix.'%')
            ->pluck('invoice_number');
        $this->raiseToExistingFloor($brand, 'r', $year, $prefix, $existing);

        $count = 0;
        foreach ($preparations as $preparation) {
            $number = DB::transaction(function () use ($preparation, $brand, $year): ?string {
                $locked = EaInvoicePreparation::forCurrentBrand()
                    ->whereKey($preparation->getKey())
                    ->lockForUpdate()
                    ->firstOrFail();

                if ($locked->invoice_number !== null && $locked->invoice_number !== '') {
                    return null;
                }

                $value = $this->sequences->next($brand, 'r', $year);
                $receiptNo = 'R-'.$year.'-'.EaNumberSequenceService::format($value);
                $locked->forceFill(['invoice_number' => $receiptNo])->save();

                // #384-NEW-2/NEW-4: die bezahlte Buchung erhält die Nummer
                // nur in einem offenen Monat — Buchungen gesperrter Monate
                // bleiben byte-identisch; die Nummer an der Vorbereitung
                // selbst wird trotzdem vergeben.
                $paidEntries = EaEntry::query()
                    ->where('brand', $brand)
                    ->where('external_id', EaInvoicePreparationService::externalIdFor($locked))
                    ->where(static function ($query): void {
                        $query->whereNull('receipt_no')->orWhere('receipt_no', '');
                    })
                    ->get();

                foreach ($paidEntries as $paidEntry) {
                    if ($this->isMonthLocked((int) $paidEntry->year, (int) $paidEntry->month)) {
                        continue;
                    }

                    $paidEntry->forceFill(['receipt_no' => $receiptNo])->save();
                }

                return $receiptNo;
            });

            if ($number === null) {
                continue;
            }

            $this->auditNumber('r', $year, $number, 'ea_invoice_preparation', (int) $preparation->id);
            $count++;
        }

        return $count;
    }

    /**
     * #393-HIGH2: Entnahme-Buchungen (`entnahme:<assetId>:%`) ohne Nummer
     * erhalten die `ANG`-Nummer ihres Guts nachträglich, sobald der
     * Buchungsmonat offen ist. Spiegelt exakt den Backfill in
     * {@see self::prepareAng()}; gesperrte Monate bleiben unberührt.
     */
    private function backfillEntnahmeReceiptNos(int $year): void
    {
        $assets = EaAsset::forCurrentBrand()
            ->whereYear('purchase_date', '<=', $year)
            ->whereNotNull('invoice_no')
            ->where('invoice_no', '!=', '')
            ->orderBy('id')
            ->get();

        foreach ($assets as $asset) {
            $entries = EaEntry::forCurrentBrand()
                ->where('external_id', 'like', EaEntnahmeService::EXTERNAL_PREFIX.$asset->id.':%')
                ->where(static function ($query): void {
                    $query->whereNull('receipt_no')->orWhere('receipt_no', '');
                })
                ->get();

            foreach ($entries as $entry) {
                if ($this->isMonthLocked((int) $entry->year, (int) $entry->month)) {
                    continue;
                }

                $entry->forceFill(['receipt_no' => (string) $asset->invoice_no])->save();
            }
        }
    }

    /**
     * #393-HIGH2: bezahlte Rechnungsbuchungen (`invoice-preparation:<id>`)
     * ohne Nummer erhalten die `invoice_number` ihrer Vorbereitung
     * nachträglich, sobald der Buchungsmonat offen ist. Spiegelt exakt den
     * Backfill in {@see self::prepareRechnungen()}.
     */
    private function backfillInvoiceReceiptNos(int $year): void
    {
        $preparations = EaInvoicePreparation::forCurrentBrand()
            ->where('year', $year)
            ->whereNotNull('invoice_number')
            ->where('invoice_number', '!=', '')
            ->orderBy('id')
            ->get();

        foreach ($preparations as $preparation) {
            $entries = EaEntry::query()
                ->where('brand', BrandRegistry::normalizeId($preparation->brand) ?? BrandRegistry::currentId())
                ->where('external_id', EaInvoicePreparationService::externalIdFor($preparation))
                ->where(static function ($query): void {
                    $query->whereNull('receipt_no')->orWhere('receipt_no', '');
                })
                ->get();

            foreach ($entries as $entry) {
                if ($this->isMonthLocked((int) $entry->year, (int) $entry->month)) {
                    continue;
                }

                $entry->forceFill(['receipt_no' => (string) $preparation->invoice_number])->save();
            }
        }
    }

    /** #393/F3: ob für das Jahr noch eine betriebliche AfA ungebucht ist (Signatur-Gate, Monat 12). */
    public function hasPendingBusinessDepreciation(int $year): bool
    {
        return $this->pendingBetrieblicheAfa($year);
    }

    /**
     * Zähler auf die höchste vorhandene Nummer desselben Kreises anheben,
     * ohne eine Nummer zu verbrauchen (`raiseTo` senkt nie ab).
     *
     * @param  iterable<mixed>  $numbers
     */
    private function raiseToExistingFloor(string $brand, string $circle, int $year, string $prefix, iterable $numbers): void
    {
        $floor = 0;
        foreach ($numbers as $number) {
            $suffix = is_string($number) ? $number : '';
            if (! str_starts_with($suffix, $prefix)) {
                continue;
            }

            $digits = substr($suffix, strlen($prefix));
            if ($digits === '' || ! ctype_digit($digits) || strlen($digits) > 9) {
                continue;
            }

            $floor = max($floor, (int) $digits);
        }

        if ($floor > 0) {
            $this->sequences->raiseTo($brand, $circle, $year, $floor);
        }
    }

    /** Deutsche Verzeichnisbezeichnung für den Wechsel-Beleg. */
    private function scopeLabel(string $scope): string
    {
        return $scope === 'business' ? 'Anlagenverzeichnis (betrieblich)' : 'Nutzungseinlagen (privat)';
    }

    /** Eine verschobene Datei nach einem Datenbank-Rollback zurücklegen. */
    private function moveFileBack(string $newPath, string $oldPath): void
    {
        try {
            $disk = Storage::disk(BoundFileEncryption::DISK);
            if ($disk->exists($newPath) && ! $disk->exists($oldPath)) {
                $disk->move($newPath, $oldPath);
            }
        } catch (Throwable) {
            // Der ursprüngliche Fehler bleibt maßgeblich.
        }
    }

    /** Best-effort-Rückbau einer Datei nach einer fehlgeschlagenen Vorbereitung. */
    private function discardFile(?string $storagePath): void
    {
        if ($storagePath === null) {
            return;
        }

        try {
            $disk = Storage::disk(BoundFileEncryption::DISK);
            if ($disk->exists($storagePath)) {
                $disk->delete($storagePath);
            }
        } catch (Throwable) {
            // Der ursprüngliche Fehler bleibt maßgeblich.
        }
    }

    private function prepareBetrieblicheAfa(int $year): int
    {
        $count = 0;
        // #396: Spiegel zu pendingBetrieblicheAfa — gruppierte Betriebsgüter
        // eingeschlossen, sonst entfiele ihre AfA-Buchung ersatzlos.
        $assets = EaAsset::forCurrentBrand()
            ->where('scope', 'business')
            ->orderBy('id')
            ->get();

        foreach ($assets as $asset) {
            $plan = $asset->years()->where('year', $year)->first();
            if (! $plan instanceof EaAssetYear || $plan->ea_entry_id !== null
                || (int) $plan->business_use_cents <= 0) {
                continue;
            }

            $result = $this->allocateBusinessDepreciation($asset, $year);
            if ($result['entry'] instanceof EaEntry && ! $result['already_booked']) {
                $count++;
            }
        }

        return $count;
    }

    private function assignEntryReceiptNo(?int $entryId, string $number): void
    {
        if ($entryId === null) {
            return;
        }

        EaEntry::forCurrentBrand()
            ->whereKey($entryId)
            ->where(static function ($query): void {
                $query->whereNull('receipt_no')->orWhere('receipt_no', '');
            })
            ->update(['receipt_no' => $number]);
    }

    private function auditNumber(string $circle, int $year, string $number, string $subjectType, int $subjectId): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'receipt_number_assigned',
            'subject_type' => $subjectType,
            'subject_id' => $subjectId,
            'payload' => [
                'circle' => $circle,
                'year' => $year,
                'number' => $number,
                'receipt_no' => $number,
            ],
        ]);
    }

    /** KZ-Code wie im Anlagegut-Buchungspfad (D-111/D-113). */
    private function categoryCode(string $category): ?string
    {
        $needle = mb_strtolower(trim($category));
        $candidates = [];

        foreach ([
            ($this->kinds ?? app(EaKindService::class))->lists()['expense'],
            ReferenceTables::load()->expenseKinds(),
        ] as $kinds) {
            foreach ($kinds as $kind) {
                if (mb_strtolower(trim((string) ($kind['type'] ?? ''))) === $needle) {
                    $candidates[] = (string) ($kind['e1a'] ?? '');
                }
            }
        }

        $candidates[] = $category;

        foreach ($candidates as $candidate) {
            if (preg_match('/^E1B\s*(\d{4})/iu', $candidate, $matches) === 1) {
                return 'E1B '.$matches[1];
            }

            if (preg_match('/\A\d+/', $candidate, $matches) === 1) {
                return $matches[0];
            }
        }

        return null;
    }
}
