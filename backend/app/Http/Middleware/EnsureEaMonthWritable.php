<?php

declare(strict_types=1);

namespace App\Http\Middleware;

use App\Ea\Support\EaAssetPositionKey;
use App\Models\EaAsset;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAssetGroupYear;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Models\EaInvoicePreparation;
use App\Models\EaTravelTrip;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaMonthDirtyService;
use Carbon\Carbon;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;
use Throwable;

/**
 * EAR · zentrale Monatsauflösung für steuerlich relevante EA-Schreibzugriffe
 * (D-136, Issue #321; früher D-97/#94 als harte 422-Sperre).
 *
 * Der Guard sitzt auf der Management-Gruppe in `routes/api.php` und greift
 * ausschließlich für mutierende Requests unter `/api/management/ea/*`. Er löst
 * den Zielmonat auf — aus `year`/`month` des Requests oder brand-scoped aus der
 * Ressourcen-ID — und markiert nach einem erfolgreichen Request (>= 200, < 300)
 * die betroffenen Monate über {@see EaMonthDirtyService} als dirty. Ein
 * fehlgeschlagener Schreibversuch oder ein idempotentes Replay ohne Status-
 * änderung hinterlässt keine Verunreinigung.
 *
 * Für Anlagegüter und Gruppen werden alle berührten Monate markiert: der
 * Anschaffungsmonat, eine vorhandene automatische Entnahme und gebuchte
 * AfA-Buchungen (Anlagegut) bzw. die Gruppen-Entnahme und die Monate der
 * Mitglieder (Gruppe). Eine Ausscheidung (#348) markiert den Stichtagsmonat,
 * weil dort Erlös und Restbuchwert entstehen; die Rücknahme denselben Monat.
 * Ein Replay ohne Änderung markiert nichts.
 *
 * Bewusst ausgenommen bleiben Endpunkte ohne Monatsbezug oder mit eigenem
 * Nachweis-/Sperrpfad (siehe `EXEMPT_ROUTES`), darunter die Rechnungskorrektur,
 * die ihren Replay selbst prüft und selbst markiert.
 */
final class EnsureEaMonthWritable
{
    private const WRITE_METHODS = ['POST', 'PUT', 'PATCH', 'DELETE'];

    /**
     * Endpunkte ohne Monatsbezug oder mit eigener, härterer Grenze.
     *
     * @var list<string>
     */
    private const EXEMPT_ROUTES = [
        // Monatsverwaltung: der Abschluss ist selbst die Grenze.
        'api.management.ea.month.close',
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
        // D-136: Anteils- und Gruppenänderungen markieren selbst mit der
        // fachlichen Monatszuordnung aus ihrem Audit-Payload (Nutzungseinlage
        // Dezember, Betriebsgut Januar des Folgejahres) statt der Kauf-/Entnahme-
        // monate des Guard. Der Schreibvorgang bleibt erlaubt.
        'api.management.ea.assets.update',
        'api.management.ea.asset-groups.update',
        // OCR liefert nur beratende Hinweise und ändert den Beleg nicht.
        'api.management.ea.documents.ocr',
        // #384: die Abschlussvorbereitung trägt ihre eigene Sperrlogik
        // (409 nur mit anstehender Arbeit, sonst 200 mit Null-Zählern) und
        // darf einen abgeschlossenen Monat nicht als dirty markieren —
        // sonst wäre der Dezember nach dem No-Op-200 wieder offen.
        'api.management.ea.closing-preparation.store',
        // #392-F5: der CSV-Import markiert die Monate der tatsächlich
        // erstellten Zeilen selbst (das Per-Row-Datum überschreibt den
        // Request-Monat, den der Guard nicht kennt).
        'api.management.ea.entries.import',
        // #392-F8: Eröffnungsbilanz-Salden und die Intake-Klassifizierung
        // buchen nichts in einem Monat.
        'api.management.ea.settings.payment-opening-balances.update',
        'api.management.ea.documents.intake.classify',
        // #392-F6: die Rechnungsvorbereitung ist ein Vormerkposten ohne
        // Buchung — erst `mark-paid` bucht (eigener Case unten).
        'api.management.ea.invoice-preparations.store',
    ];

    public function __construct(private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService) {}

    public function handle(Request $request, Closure $next): Response
    {
        if (! $this->appliesTo($request)) {
            return $next($request);
        }

        $name = (string) $request->route()?->getName();

        if (in_array($name, self::EXEMPT_ROUTES, true)) {
            return $next($request);
        }

        $targets = $this->targetMonths($request, $name);
        $response = $next($request);

        if ($response->getStatusCode() < 200 || $response->getStatusCode() >= 300) {
            return $response;
        }

        [$subjectType, $subjectId] = $this->subject($request, $name, $response);

        foreach ($targets as [$year, $month]) {
            $this->dirty->markDirty(
                $year,
                $month,
                $name,
                $subjectType,
                $subjectId,
                $targets,
            );
        }

        return $response;
    }

    /**
     * Fachlicher Auslöser des Audit-Eintrags. Nur für die Diagnose; ein
     * unbekannter Endpunkt bleibt mit `null` zulässig.
     *
     * @return array{0: ?string, 1: ?int}
     */
    private function subject(Request $request, string $name, Response $response): array
    {
        $types = [
            'entries' => 'ea_entry',
            'documents' => 'ea_document',
            'hours' => 'ea_hour',
            'warehouse' => 'ea_warehouse_entry',
            'travel' => 'ea_travel_trip',
            'assets' => 'ea_asset',
            'asset-groups' => 'ea_asset_group',
            'invoice-preparations' => 'ea_invoice_preparation',
        ];

        $subjectType = null;
        foreach ($types as $prefix => $type) {
            if (str_starts_with($name, 'api.management.ea.'.$prefix.'.')) {
                $subjectType = $type;
                break;
            }
        }

        foreach (['id', 'documentId', 'positionId', 'assetId'] as $parameter) {
            $value = $request->route()?->parameter($parameter);
            if (is_numeric($value)) {
                return [$subjectType, (int) $value];
            }
        }

        // Create-Pfade haben noch keine Ressourcen-ID im Route; der
        // auslösende Datensatz steht in der erfolgreichen JSON-Antwort.
        $content = $response->getContent();
        $body = is_string($content) ? json_decode($content, true) : null;

        if (is_array($body)) {
            foreach (['entry', 'document', 'asset', 'group', 'trip', 'hour', 'warehouse', 'preparation'] as $key) {
                $record = $body[$key] ?? null;
                if (is_array($record) && is_numeric($record['id'] ?? null)) {
                    return [$subjectType, (int) $record['id']];
                }
            }
        }

        return [$subjectType, null];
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

            case 'api.management.ea.documents.group-batch':
                // #397 (n→n): jeder gewählte Beleg trägt seinen Monat als Ziel (D-136).
                foreach ((array) $request->input('document_ids', []) as $documentId) {
                    $this->addDocumentTarget($targets, $documentId);
                }
                break;

            case 'api.management.ea.documents.positions.destroy':
                $position = $this->findForCurrentBrand(EaAssetDocument::class, $request->route()?->parameter('positionId'));
                if ($position instanceof EaAssetDocument) {
                    $this->addDocumentTarget($targets, $position->ea_document_id);
                }
                break;

            case 'api.management.ea.assets.store':
                // Das Anlegen bucht die Entnahme im Kaufmonat; eine
                // betriebliche Gruppe bucht im Monat ihrer Anlage.
                $purchaseDate = $request->input('purchase_date');
                if (is_string($purchaseDate)
                    && preg_match('/^(\d{4})-(\d{2})-\d{2}/', $purchaseDate, $matches) === 1) {
                    $this->add($targets, (int) $matches[1], (int) $matches[2]);
                }
                $this->addGroupTarget($targets, $request->input('ea_asset_group_id'));
                break;

            case 'api.management.ea.assets.update':
            case 'api.management.ea.assets.destroy':
            case 'api.management.ea.assets.switch':
            case 'api.management.ea.assets.documents.attach':
            case 'api.management.ea.assets.documents.detach':
                $this->addAssetTarget($targets, $request->route()?->parameter('id'));
                break;

            case 'api.management.ea.assets.switch-directory':
                // #392-F2: der Verzeichniswechsel schreibt die Entnahme im
                // Kaufmonat um — dieselben Zielmonate wie der Linear-Wechsel
                // (`addAssetTarget`). Die rein lesende Zielauflösung läuft
                // ohne Modell-Events, damit ein `retrieved`-Listener (der
                // die Konkurrenz-Änderung zwischen Vorprüfung und Sperre
                // simuliert) erst im Handler auslöst, nicht im Guard.
                EaAsset::withoutEvents(function () use (&$targets, $request): void {
                    $this->addAssetTarget($targets, $request->route()?->parameter('id'));
                });
                break;

            case 'api.management.ea.assets.book-depreciation':
                // Die AfA-Buchung landet immer am 31.12. des Zieljahres.
                // #392-F6: ein idempotentes Replay (die Jahreszeile trägt
                // bereits die Buchung) schreibt nichts und markiert nichts —
                // Pre-State-Guard wie bei `mark-paid`/`dispose`.
                $year = $request->input('year');
                if (is_numeric($year)) {
                    $asset = $this->findForCurrentBrand(EaAsset::class, $request->route()?->parameter('id'));
                    $alreadyBooked = false;

                    if ($asset instanceof EaAsset) {
                        if ($asset->isNutzungseinlage() && $asset->ea_asset_group_id !== null) {
                            $groupYear = EaAssetGroupYear::forCurrentBrand()
                                ->where('ea_asset_group_id', (int) $asset->ea_asset_group_id)
                                ->where('year', (int) $year)
                                ->first();
                            $alreadyBooked = $groupYear !== null && $groupYear->ea_entry_id !== null;
                        } else {
                            $plan = $asset->years()->where('year', (int) $year)->first();
                            $alreadyBooked = $plan !== null && $plan->ea_entry_id !== null;
                        }
                    }

                    if (! $alreadyBooked) {
                        $this->add($targets, (int) $year, 12);
                    }
                }
                break;

            case 'api.management.ea.assets.carry-over':
                // #392-F7: der Jahreswechsel schreibt Jahreszeilen und
                // synchronisiert jede Gruppe des Brands; deren Buchungen
                // landen im Dezember des Zieljahrs.
                $year = $request->input('year');
                if (is_numeric($year)) {
                    $this->add($targets, (int) $year, 12);
                }
                foreach (EaAssetGroup::forCurrentBrand()->get() as $group) {
                    $this->addGroupTarget($targets, $group->id);
                }
                break;

            case 'api.management.ea.assets.dispose':
                // #348: Erlös und Restbuchwert werden am Stichtag gebucht; der
                // Stichtag steht im Body, nicht als `year`/`month`. Ein Replay
                // (bereits ausgeschieden) schreibt nichts und markeriert nichts.
                $disposed = $this->findForCurrentBrand(EaAsset::class, $request->route()?->parameter('id'));
                if ($disposed instanceof EaAsset && $disposed->disposed_on === null) {
                    $this->addDateTarget($targets, $request->input('disposed_on'));
                }
                break;

            case 'api.management.ea.assets.dispose.undo':
                // Die Rücknahme entfernt die Buchungen desselben Stichtags und
                // ist nur zulässig, solange dieser Monat weder geschlossen noch
                // signiert ist (`assertUndoable()`); ein verwerfbarer Nachweis
                // kann dort also nicht existieren. Der Monat wird trotzdem
                // aufgelöst, damit ein späterer Reopen-Pfad nicht stillschweigend
                // an einem Nachweis vorbeischreibt.
                $undoAsset = $this->findForCurrentBrand(EaAsset::class, $request->route()?->parameter('id'));
                if ($undoAsset instanceof EaAsset && $undoAsset->disposed_on !== null) {
                    $this->addDateTarget($targets, $undoAsset->disposed_on->toDateString());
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

        // Automatische Entnahme (Art „Entnahme“): über ihren stabilen
        // `external_id`, Altzeilen über die Belegnummer des Guts (#384).
        $entries = EaEntnahmeService::entriesForAsset($asset, EaAssetPositionKey::forAsset($asset))
            ->get(['year', 'month']);

        foreach ($entries as $entry) {
            $months[] = [(int) $entry->year, (int) $entry->month];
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
     * Der Request akzeptiert `disposed_on` als beliebiges `date`-Format; der
     * Guard darf deshalb nicht nur ISO erkennen, sonst bucht ein deutsch
     * notierter Stichtag den Monat, ohne ihn zu markieren.
     *
     * @param  list<array{0: int, 1: int}>  $targets
     */
    private function addDateTarget(array &$targets, mixed $value): void
    {
        if (! is_string($value) || $value === '') {
            return;
        }

        if (preg_match('/^(\d{4})-(\d{2})-\d{2}/', $value, $matches) === 1) {
            $this->add($targets, (int) $matches[1], (int) $matches[2]);

            return;
        }

        try {
            $date = Carbon::parse($value);
        } catch (Throwable) {
            return;
        }

        $this->add($targets, (int) $date->format('Y'), (int) $date->format('n'));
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
