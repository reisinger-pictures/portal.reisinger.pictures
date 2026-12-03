<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaMonthLockService;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * EAR · serverseitiger Schreibschutz für abgeschlossene und signierte Monate
 * (Owner-Entscheidung D-97, Issue #94).
 *
 * Der Guard sitzt auf der Management-Gruppe in `routes/api.php` und greift
 * ausschließlich für mutierende Requests unter `/api/management/ea/*`. Er löst
 * den Zielmonat auf — aus `year`/`month` des Requests oder brand-scoped aus der
 * Ressourcen-ID — und antwortet mit 422, sobald der Monat abgeschlossen oder
 * signiert ist. Damit sind Buchungen, Belege, Stunden, Wareneingänge,
 * Anlagen und Gruppenänderungen zentral gesperrt; die fachlichen Prüfungen in
 * `EaAssetController` und `EaDocumentController` bleiben unverändert erhalten
 * und decken zusätzlich die Fälle ab, die der Guard nicht auflösen kann.
 *
 * Bewusst nicht gesperrt:
 *  - Monatsverwaltung (`close`, `reopen`, `month/create*`, `months*`),
 *  - Signatur-Erfassung (`signatures`, `signatures/sign-all`) und die
 *    signierte Fassung (`documents/{id}/signed`, `documents/monthly-signed`) —
 *    sie sind der Nachweis,
 *  - Berichtigungs-PDFs (`documents/corrections`) — der Weg, einen Monat zu
 *    korrigieren statt ihn zu verändern,
 *  - reine Berechnungen (`vat/calc`, `travel/calc`, `est/calc`), Einstellungen,
 *    Kinds, Referenzwerte, OCR-Hinweise (ändert nichts am Beleg) und die
 *    Rechnungskorrektur, deren Sperre der `EaInvoiceCorrectionService` bereits
 *    selbst prüft (inklusive des idempotenten Replays).
 *
 * Für Anlagegüter und Gruppen werden alle berührten Monate geprüft: der
 * Anschaffungsmonat, eine vorhandene automatische Entnahme und gebuchte
 * AfA-Buchungen (Anlagegut) bzw. die Gruppen-Entnahme und die Monate der
 * Mitglieder (Gruppe).
 */
final class EnsureEaMonthWritable
{
    private const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

    private const MESSAGE = 'Der Monat %02d/%d ist abgeschlossen oder signiert; Buchungen, Belege, Stunden, Wareneingänge und Anlagen dieses Monats sind gesperrt.';

    /**
     * Endpunkte ohne Monatsbezug oder mit eigener, härterer Grenze.
     *
     * @var list<string>
     */
    private const EXEMPT_ROUTES = [
        // Monatsverwaltung: Schließen und Wiederöffnen sind selbst die Grenze.
        'api.management.ea.month.close',
        'api.management.ea.month.reopen',
        'api.management.ea.month.store',
        'api.management.ea.month.create-year',
        'api.management.ea.months.store',
        'api.management.ea.months.year',
        // Signatur ist der Nachweis und bleibt auch in geschlossenen Monaten.
        'api.management.ea.signatures.store',
        'api.management.ea.signatures.sign-all',
        'api.management.ea.documents.signed',
        // #311: der Upload der signierten Monatsfassung ist der Nachweis selbst.
        'api.management.ea.documents.monthly-signed',
        // Berichtigung ist der Weg, einen abgeschlossenen Monat zu korrigieren.
        'api.management.ea.documents.corrections',
        // Die Rechnungskorrektur prüft die Sperre selbst (EaInvoiceCorrectionService).
        'api.management.ea.entries.invoice-corrections',
        // Einstellungen, Kinds und Berechnungen ohne Buchungsbezug.
        'api.management.ea.settings.update',
        'api.management.ea.kinds.update',
        'api.management.ea.vat.calc',
        'api.management.ea.travel.calc',
        'api.management.ea.est.calc',
        // #113: die Anteils-Vorschau ist reine Berechnung und schreibt nichts.
        'api.management.ea.assets.share-simulation',
        // OCR liefert nur beratende Hinweise und ändert den Beleg nicht.
        'api.management.ea.documents.ocr',
    ];

    public function __construct(private readonly EaMonthLockService $lock) {}

    public function handle(Request $request, Closure $next): Response
    {
        if (! $this->appliesTo($request)) {
            return $next($request);
        }

        $name = (string) $request->route()?->getName();

        if (in_array($name, self::EXEMPT_ROUTES, true)) {
            return $next($request);
        }

        foreach ($this->targetMonths($request, $name) as [$year, $month]) {
            $reason = $this->lock->lockReason($year, $month);

            if ($reason === null) {
                continue;
            }

            $message = sprintf(self::MESSAGE, $month, $year);

            return response()->json([
                'message' => $message,
                'error' => $message,
                'locked' => $reason,
                'year' => $year,
                'month' => $month,
            ], 422);
        }

        return $next($request);
    }

    private function appliesTo(Request $request): bool
    {
        return in_array($request->getMethod(), self::WRITE_METHODS, true)
            && $request->is('api/management/ea', 'api/management/ea/*');
    }

    /**
     * @return list<array{0: int, 1: int}>
     */
    private function targetMonths(Request $request, string $name): array
    {
        $targets = [];

        switch ($name) {
            case 'api.management.ea.entries.update':
            case 'api.management.ea.entries.destroy':
                $entry = $this->findForCurrentBrand(EaEntry::class, $request->route()?->parameter('id'));
                if ($entry instanceof EaEntry) {
                    $this->add($targets, (int) $entry->year, $entry->month);
                }
                break;

            case 'api.management.ea.documents.destroy':
            case 'api.management.ea.documents.positions.store':
            case 'api.management.ea.documents.group':
                $this->addDocumentTarget($targets, $request->route()?->parameter('id'));
                break;

            case 'api.management.ea.documents.positions.destroy':
                $position = $this->findForCurrentBrand(EaAssetDocument::class, $request->route()?->parameter('positionId'));
                if ($position instanceof EaAssetDocument) {
                    $this->addDocumentTarget($targets, $position->ea_document_id);
                }
                break;

            case 'api.management.ea.assets.update':
            case 'api.management.ea.assets.destroy':
            case 'api.management.ea.assets.switch':
            case 'api.management.ea.assets.documents.attach':
            case 'api.management.ea.assets.documents.detach':
                $this->addAssetTarget($targets, $request->route()?->parameter('id'));
                break;

            case 'api.management.ea.assets.book-depreciation':
                // Die AfA-Buchung landet immer am 31.12. des Zieljahres.
                $year = $request->input('year');
                if (is_numeric($year)) {
                    $this->add($targets, (int) $year, 12);
                }
                break;

            case 'api.management.ea.asset-groups.store':
                // `sync()` bucht die Gruppen-Entnahme im Anlagemonat = jetzt.
                $this->add($targets, (int) now()->format('Y'), (int) now()->format('n'));
                break;

            case 'api.management.ea.asset-groups.update':
            case 'api.management.ea.asset-groups.destroy':
                $this->addGroupTarget($targets, $request->route()?->parameter('id'));
                break;

            case 'api.management.ea.asset-groups.assign':
                $this->addGroupTarget($targets, $request->route()?->parameter('id'));
                $this->addAssetTarget($targets, $request->input('asset_id'));
                break;

            case 'api.management.ea.asset-groups.unassign':
                $this->addGroupTarget($targets, $request->route()?->parameter('id'));
                $this->addAssetTarget($targets, $request->route()?->parameter('assetId'));
                break;

            case 'api.management.ea.invoice-preparations.mark-paid':
                // Erst die Zahlung erzeugt eine Einnahme; sie wird im Monat des
                // Zahlungsdatums gebucht. Ein bereits bezahlter Vormerkposten
                // ist ein idempotentes Replay ohne Buchung und bleibt erlaubt.
                $preparation = $this->findForCurrentBrand(EaInvoicePreparation::class, $request->route()?->parameter('id'));

                if ($preparation instanceof EaInvoicePreparation && $preparation->paid_at === null) {
                    $paidDate = $request->input('paid_date');

                    if (is_string($paidDate)
                        && preg_match('/^(\d{4})-(\d{2})-\d{2}$/', $paidDate, $matches) === 1) {
                        $this->add($targets, (int) $matches[1], (int) $matches[2]);
                    }
                }
                break;

            case 'api.management.ea.travel.destroy':
            case 'api.management.ea.travel.document.update':
                // #305: das Setzen, Ersetzen und Entfernen der Belegdatei ändert
                // die Reise; der Zielmonat kommt aus der Reise, nicht aus dem
                // Body (dort steht nur `document_id`).
                $trip = $this->findForCurrentBrand(EaTravelTrip::class, $request->route()?->parameter('id'));
                if ($trip instanceof EaTravelTrip) {
                    $this->add($targets, (int) $trip->year, $trip->month);
                }
                break;

            case 'api.management.ea.hours.store':
                // D-116: Stunden senden kein Jahr/Monat mehr; der Zielmonat
                // folgt dem Datum, genau wie ihn der Controller ableitet.
                $date = $request->input('date');

                if (is_string($date)
                    && preg_match('/^(\d{4})-(\d{2})-\d{2}$/', $date, $matches) === 1) {
                    $this->add($targets, (int) $matches[1], (int) $matches[2]);
                }
                break;
        }

        // Jahr/Monat aus dem Body bzw. Query: Buchungen, Belege, Stunden,
        // Wareneingang, Reisen, Interne Ausgaben und die Rechnungsvorbereitung.
        $this->add($targets, $request->input('year'), $request->input('month'));

        return $this->unique($targets);
    }

    /**
     * @param  list<array{0: int, 1: int}>  $targets
     */
    private function addDocumentTarget(array &$targets, mixed $documentId): void
    {
        $document = $this->findForCurrentBrand(EaDocument::class, $documentId);

        if ($document instanceof EaDocument) {
            $this->add($targets, (int) $document->year, $document->month);
        }
    }

    /**
     * @param  list<array{0: int, 1: int}>  $targets
     */
    private function addAssetTarget(array &$targets, mixed $assetId): void
    {
        $asset = $this->findForCurrentBrand(EaAsset::class, $assetId);

        if ($asset instanceof EaAsset) {
            foreach ($this->monthsOfAsset($asset) as [$year, $month]) {
                $this->add($targets, $year, $month);
            }
        }
    }

    /**
     * @param  list<array{0: int, 1: int}>  $targets
     */
    private function addGroupTarget(array &$targets, mixed $groupId): void
    {
        $group = $this->findForCurrentBrand(EaAssetGroup::class, $groupId);

        if (! $group instanceof EaAssetGroup) {
            return;
        }

        // Die Gruppen-Entnahme trägt die Belegnummer GR-<id>; ohne Buchung
        // gilt der Anlagemonat der Gruppe als Zielmonat des `sync()`.
        $entries = EaEntry::forCurrentBrand()
            ->where('receipt_no', EaAssetGroupService::RECEIPT_PREFIX.$group->id)
            ->get(['year', 'month']);

        if ($entries->isEmpty()) {
            $this->add($targets, (int) ($group->created_at?->format('Y') ?? now()->format('Y')), (int) ($group->created_at?->format('n') ?? now()->format('n')));
        }

        foreach ($entries as $entry) {
            $this->add($targets, (int) $entry->year, $entry->month);
        }

        // Eine Mitgliedschaftsänderung schreibt die Entnahmen der Mitglieder um.
        foreach ($group->assets()->get() as $member) {
            foreach ($this->monthsOfAsset($member) as [$year, $month]) {
                $this->add($targets, $year, $month);
            }
        }
    }

    /**
     * Alle Monate, in die ein Anlagegut schreibt.
     *
     * @return list<array{0: int, 1: int}>
     */
    private function monthsOfAsset(EaAsset $asset): array
    {
        $months = [];

        if ($asset->purchase_date !== null) {
            $months[] = [(int) $asset->purchase_date->format('Y'), (int) $asset->purchase_date->format('n')];
        }

        // Automatische Entnahme: gleiche Belegnummer, Art „Entnahme“.
        if ($asset->invoice_no !== null && $asset->invoice_no !== '') {
            $entries = EaEntry::forCurrentBrand()
                ->where('receipt_no', $asset->invoice_no)
                ->where('kind_type', EaEntnahmeService::KIND)
                ->get(['year', 'month']);

            foreach ($entries as $entry) {
                $months[] = [(int) $entry->year, (int) $entry->month];
            }
        }

        // Gebuchte AfA-Zeilen (Monat 12 des Buchungsjahres).
        $entryIds = $asset->years()->whereNotNull('ea_entry_id')->pluck('ea_entry_id')->all();

        if ($entryIds !== []) {
            $entries = EaEntry::forCurrentBrand()->whereIn('id', $entryIds)->get(['year', 'month']);

            foreach ($entries as $entry) {
                $months[] = [(int) $entry->year, (int) $entry->month];
            }
        }

        return $months;
    }

    /**
     * @param  list<array{0: int, 1: int}>  $targets
     */
    private function add(array &$targets, mixed $year, mixed $month): void
    {
        if (! is_numeric($year) || ! is_numeric($month)) {
            return;
        }

        $year = (int) $year;
        $month = (int) $month;

        if ($year < 1 || $month < 1 || $month > 12) {
            return;
        }

        $targets[] = [$year, $month];
    }

    /**
     * @template T of \Illuminate\Database\Eloquent\Model
     *
     * @param  class-string<T>  $model
     * @return T|null
     */
    private function findForCurrentBrand(string $model, mixed $id): mixed
    {
        if (! is_numeric($id)) {
            return null;
        }

        return $model::query()->forCurrentBrand()->find((int) $id);
    }

    /**
     * @param  list<array{0: int, 1: int}>  $targets
     * @return list<array{0: int, 1: int}>
     */
    private function unique(array $targets): array
    {
        $keys = [];

        foreach ($targets as [$year, $month]) {
            $keys[$year.'-'.$month] = [$year, $month];
        }

        return array_values($keys);
    }
}
