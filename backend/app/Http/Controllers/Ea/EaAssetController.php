<?php

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\AssetPlausibility;
use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Domain\EaAssetCarryOver;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\DegressiveRules;
use App\Ea\Reference\EaYear;
use App\Ea\Reference\KzCatalogue;
use App\Ea\Reference\ReferenceTables;
use App\Ea\Support\EaAssetPositionKey;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetDirectorySwitch;
use App\Models\EaAssetDocument;
use App\Models\EaAssetGroup;
use App\Models\EaAssetYear;
use App\Models\EaAuditLog;
use App\Models\EaDocument;
use App\Models\EaEntry;
use App\Services\Ea\EaAssetCreationService;
use App\Services\Ea\EaAssetDisposalService;
use App\Services\Ea\EaAssetGroupService;
use App\Services\Ea\EaDisposalLockedException;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaKindService;
use App\Services\Ea\EaMonthDirtyService;
use App\Services\Ea\EaMonthLockService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Support\BrandRegistry;
use Carbon\Carbon;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * EAR · Anlagegüter und AfA (EUE-049 … EUE-061, DEG-001 … DEG-015).
 *
 * Der Jahresplan wird serverseitig aus dem gepinnten Regelkatalog berechnet
 * und als `ea_asset_years` festgehalten. Ein Wechsel zur linearen AfA ist
 * einmalig, nur ab dem zweiten Jahr und nur mit Begründung zulässig.
 */
class EaAssetController extends Controller
{
    /** #84: gebuchte Jahre sind final; eine Korrektur ist dann unzulässig. */
    private const BOOKED_ASSET_MESSAGE = 'Ein Anlagegut mit gebuchtem Jahr darf nicht geändert werden. Gebuchte AfA-Jahre bleiben unverändert.';

    private const DISPOSED_ASSET_SHARE_CHANGE_MESSAGE = 'Bei einem ausgeschiedenen Anlagegut kann nur der Betriebsanteil allein geändert werden.';

    /** #398/#442: ein ausgeschiedenes Gut erhält keine (weiteren) Belege — auch per API. */
    private const DISPOSED_ASSET_DOCUMENT_MESSAGE = 'Dieses Gut ist ausgeschieden; der Beleg wurde nicht hochgeladen.';

    /** #84: ein gebuchtes AfA-Jahr hängt an einer Buchung und darf nicht verwaisen. */
    private const BOOKED_ASSET_DELETE_MESSAGE = 'Ein Anlagegut mit gebuchtem AfA-Jahr kann nicht gelöscht werden. Gebuchte Jahre bleiben unverändert.';

    /** D-131/#289: der Verzeichniswechsel ist bewusst der einzige Wechselpfad. */
    private const SCOPE_CHANGE_MESSAGE = 'Eine Änderung, die das Anlagegut in das andere Verzeichnis stellen würde, ist über „Bearbeiten" nicht zulässig. Nutzen Sie „Verzeichnis wechseln" mit einem Verzeichniswechsel-Beleg und einer Begründung.';

    private const SCOPE_CONFLICT_MESSAGE = 'Der angegebene Verzeichniswert passt nicht zum Betriebsanteil. Der Verzeichniswert wird aus dem Betriebsanteil abgeleitet.';

    private const SWITCH_GROUP_MESSAGE = 'Ein Gruppenmitglied kann das Verzeichnis nicht einzeln wechseln; der Gruppenanteil ist maßgeblich.';

    private const SWITCH_SHARE_MESSAGE = 'Ein Verzeichniswechsel ist nur bei einem effektiven Betriebsanteil von genau 50 % zulässig.';

    private const SWITCH_CONCURRENT_MESSAGE = 'Das Verzeichnis dieses Anlageguts wurde zwischenzeitlich geändert. Bitte laden Sie die Ansicht neu und prüfen Sie den aktuellen Verzeichniswert.';

    private const SWITCH_REASON_MESSAGES = [
        'reason.required' => 'Bitte eine Begründung für den Verzeichniswechsel angeben.',
        'reason.string' => 'Die Begründung muss ein Text sein.',
        'reason.min' => 'Die Begründung muss mindestens 10 Zeichen lang sein.',
        'reason.max' => 'Die Begründung darf höchstens 2000 Zeichen lang sein.',
    ];

    public function __construct(
        private readonly EaNutzungseinlageBookingService $nutzungseinlageBookingService,
        private readonly EaEntnahmeService $entnahmeService,
        private readonly EaAssetGroupService $groupService,
        private readonly EaAssetCreationService $creationService,
        private readonly EaAssetDisposalService $disposalService,
        private readonly EaKindService $kindService,
        private readonly EaMonthLockService $monthLocks,
        private readonly EaMonthDirtyService $dirty = new EaMonthDirtyService,
    ) {}

    public function index(Request $request): JsonResponse
    {
        $data = $request->validate([
            'nutzungseinlage' => 'nullable|boolean',
            'scope' => 'nullable|in:business,nutzungseinlage',
        ]);

        $query = EaAsset::forCurrentBrand()->with(['years', 'assetDocuments']);

        if (($data['nutzungseinlage'] ?? false) === true || ($data['nutzungseinlage'] ?? null) === '1') {
            $query->where('is_nutzungseinlage', true);
        }

        if (isset($data['scope'])) {
            $query->where('scope', $data['scope']);
        }

        $assets = $query->orderBy('name')->get();

        return response()->json([
            'assets' => $assets->map(fn (EaAsset $asset): array => $this->serialize($asset))->values(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $data = $this->validateAsset($request);
        $data['brand'] = BrandRegistry::currentId();
        // D-131/#289: der Client übermittelt `scope` nur bei genau 50 %;
        // jeder andere Anteil wird serverseitig aus dem ganze-Prozent-Anteil
        // abgeleitet. Portal #57: in einer Gruppe überschreibt der Gruppenanteil
        // den des Guts (D-89: eine Gruppe bleibt bei 50 % eine Nutzungseinlage).
        $groupId = isset($data['ea_asset_group_id']) ? (int) $data['ea_asset_group_id'] : null;
        $group = $groupId === null ? null : EaAssetGroup::forCurrentBrand()->findOrFail($groupId);
        // D-89 fail closed: auch das Anlegen eines Guts in eine Gruppe ändert
        // deren Mitgliedschaft und ist bei gebuchten Jahren unzulässig.
        if ($group !== null && $this->groupService->hasBookedYear($group)) {
            return response()->json(['error' => EaAssetGroupService::BOOKED_GROUP_MESSAGE], 422);
        }
        $effectiveShare = $group === null ? (int) $data['business_share'] : (int) $group->business_share;
        $requestedScope = isset($data['scope']) ? (string) $data['scope'] : null;
        $scope = $this->deriveScope($effectiveShare, $requestedScope, $group !== null);
        // #443: ein explizit mitgesendeter, vom abgeleiteten Wert abweichender
        // Verzeichniswert ist eine 422 — ohne Angabe wird abgeleitet.
        if ($requestedScope !== null && $requestedScope !== $scope) {
            return response()->json(['error' => self::SCOPE_CONFLICT_MESSAGE], 422);
        }
        $data['scope'] = $scope;
        $data['is_nutzungseinlage'] = $scope === 'nutzungseinlage';

        // Portal #59: derselbe Anlagepfad wie beim Beleg-Split (AfA-Plan,
        // Entnahme, Belege der Nutzungseinlage, Gruppenbuchung) — nur eine Regelquelle.
        $asset = $this->creationService->create($data, $group);

        $this->audit('created', $asset);

        return response()->json(['asset' => $this->serialize($asset->refresh())], 201);
    }

    /**
     * #84: Korrektur eines noch nicht gebuchten Anlageguts.
     *
     * `scope` folgt wie beim Anlegen dem effektiven Betriebsanteil (D-85,
     * Portal #57). Gebuchte Jahre sind final: der Endpunkt lehnt die Änderung
     * fail closed ab, bevor irgendetwas geschrieben wird. Der offene Plan wird
     * aus den korrigierten Attributen neu geschrieben; seine Jahreszeilen und
     * die daran hängenden Belege der Nutzungseinlage werden nur erzeugt, nie stillschweigend
     * verdoppelt (die alten Zeilen werden vorher entfernt).
     */
    public function update(Request $request, int $id): JsonResponse
    {
        // Marken-Isolation vor jeder Validierung: ein fremdes Gut bleibt 404,
        // unabhängig vom Payload (kein Daten-Orakel).
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);

        $data = $this->validateAsset($request, $asset);
        $previousShare = (int) $asset->business_share;
        $isDisposed = $asset->disposed_on !== null || $asset->status === 'disposed';
        $shareChanged = (int) $data['business_share'] !== $previousShare;

        // DEG-013/014: der Wechsel zur linearen AfA ist dauerhaft — es gibt
        // keinen Schreibpfad zurück auf degressiv. Ein rein lineares Gut ohne
        // vollzogenen Wechsel darf dagegen weiterhin umgestellt werden.
        $alreadySwitched = $asset->switched_to_linear_at !== null
            || ($asset->method === DepreciationCalculator::METHOD_DEGRESSIVE
                && $asset->years()->where('method', DepreciationCalculator::METHOD_LINEAR)->exists());

        // Portal #57: wie beim Anlegen bestimmt die Gruppe den effektiven
        // Anteil; ohne Angabe bleibt die bestehende Zuordnung erhalten.
        $groupId = array_key_exists('ea_asset_group_id', $data)
            ? ($data['ea_asset_group_id'] === null ? null : (int) $data['ea_asset_group_id'])
            : ($asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id);
        if ($isDisposed && $shareChanged && $groupId !== null) {
            return response()->json(['error' => self::DISPOSED_ASSET_SHARE_CHANGE_MESSAGE], 422);
        }
        $group = $groupId === null ? null : EaAssetGroup::forCurrentBrand()->findOrFail($groupId);
        $effectiveShare = $group === null ? (int) $data['business_share'] : (int) $group->business_share;
        $requestedScope = isset($data['scope']) ? (string) $data['scope'] : null;
        $scope = $this->deriveScope($effectiveShare, $requestedScope, $group !== null);

        // Portal #57: die Vorwerte bestimmen, welche Buchungen der
        // Aufräumschritt findet und welche Gruppe neu gerechnet werden muss.
        $previousGroupId = $asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id;
        $previousCostCents = (int) $asset->cost_cents;
        $previousUsefulLife = (int) $asset->useful_life_years;
        $previousPurchaseDate = $asset->purchase_date?->toDateString();
        $previousKind = $asset->asset_kind ?? EaAsset::KIND_MOVABLE;
        $previousBuildingRate = $asset->building_rate_per_10000 === null ? null : (int) $asset->building_rate_per_10000;
        $previousEffectiveShare = $asset->effectiveBusinessShare();
        $previousScope = $asset->resolvedScope();

        // #438: eine reine Namensänderung (Gruppenmitgliedschaft und alle
        // übrigen Felder unverändert) darf auch ein Mitglied einer gebuchten
        // Gruppe speichern — der Name ist immer editierbar. Jede andere
        // Änderung an einem Mitglied einer gebuchten Gruppe bleibt unten
        // mit der D-89-Meldung gesperrt.
        $pureNameChange = $this->isPureNameChange(
            $asset,
            $data,
            $groupId,
            $scope,
            $previousShare,
            $previousCostCents,
            $previousUsefulLife,
            $previousPurchaseDate,
            $previousKind,
            $previousBuildingRate,
        );
        $groupIsBooked = $group !== null && $this->groupService->hasBookedYear($group);

        // D-89 fail closed: eine Gruppe mit gebuchtem Jahr ist gesperrt.
        if ($groupIsBooked && ! $pureNameChange) {
            return response()->json(['error' => EaAssetGroupService::BOOKED_GROUP_MESSAGE], 422);
        }
        // D-89: auch das Verlassen einer gebuchten Gruppe ist eine
        // Mitgliedschaftsänderung und gesperrt — sonst könnte ein
        // ungebuchtes Mitglied die gebuchte Gruppe über den Asset-PUT
        // verlassen (Quellgruppe ungeprüft). Reine Namens-/Anteilsänderungen
        // ändern die Mitgliedschaft nicht und bleiben unberührt.
        if ($groupId !== $previousGroupId && $previousGroupId !== null) {
            $previousGroup = EaAssetGroup::forCurrentBrand()->find($previousGroupId);
            if ($previousGroup !== null && $this->groupService->hasBookedYear($previousGroup)) {
                return response()->json(['error' => EaAssetGroupService::BOOKED_GROUP_MESSAGE], 422);
            }
        }
        // D-131/#289: nur genau 50 % darf in beiden Verzeichnissen liegen. Ein
        // Anteil, der das Gut in das andere Verzeichnis stellen würde, ist im
        // Bearbeitungspfad immer ein Fehler — der Wechsel braucht seinen eigenen
        // Pfad mit Verzeichniswechsel-Beleg und Begründung. Gruppenmitglieder
        // folgen dem Gruppenanteil und können nie einzeln wechseln.
        if ($requestedScope !== null && $requestedScope !== $scope) {
            if ($isDisposed && $shareChanged) {
                return response()->json(['error' => self::DISPOSED_ASSET_SHARE_CHANGE_MESSAGE], 422);
            }

            return response()->json(['error' => self::SCOPE_CONFLICT_MESSAGE], 422);
        }
        // D-131/#289: eine Altzeile ohne Scope wird einmal normalisiert und
        // überall konsistent verglichen.
        if ($scope !== $asset->resolvedScope()) {
            if ($isDisposed && $shareChanged) {
                return response()->json(['error' => self::DISPOSED_ASSET_SHARE_CHANGE_MESSAGE], 422);
            }

            return response()->json(['error' => self::SCOPE_CHANGE_MESSAGE], 422);
        }
        $data['scope'] = $scope;
        $data['is_nutzungseinlage'] = $scope === 'nutzungseinlage';

        $calculator = new DepreciationCalculator(new RuleValues);
        $purchaseDate = Carbon::parse($data['purchase_date']);
        $month = (int) $purchaseDate->format('n');

        $changeYear = (int) now()->format('Y');
        $changeMonth = (int) now()->format('n');

        // D-136: eine reine Anteilsänderung innerhalb desselben Verzeichnisses
        // ist auch nach gebuchten Jahren zulässig; alle anderen Änderungen
        // bleiben fail closed gesperrt.
        $pureShareChange = $this->isPureShareChange(
            $asset,
            $data,
            $groupId,
            $scope,
            $previousShare,
            $previousCostCents,
            $previousUsefulLife,
            $previousPurchaseDate,
            $previousKind,
            $previousBuildingRate,
        );

        $disposalYear = $asset->disposed_on === null
            ? null
            : (int) Carbon::parse((string) $asset->disposed_on)->format('Y');
        // Only a share change on a disposed asset is restricted to a pure
        // share change with unchanged metadata; non-share edits keep the
        // normal update path.
        if ($isDisposed
            && $shareChanged
            && (! $pureShareChange
                || ! $this->hasUnchangedDisposedShareMetadata($asset, $data)
                || $groupId !== null
                || $disposalYear === null)) {
            return response()->json(['error' => self::DISPOSED_ASSET_SHARE_CHANGE_MESSAGE], 422);
        }

        // #438: der eigene Schreibpfad für die reine Namensänderung löscht
        // keine Planzeilen, schreibt keinen Plan neu und erzeugt keine
        // Buchung — damit bleibt auch ein ausgeschiedenes, gebuchtes Gut
        // (oder Mitglied einer gebuchten Gruppe) byte-identisch, statt über
        // den Normalpfad Jahre wieder entstehen zu lassen. Das Audit trägt
        // keine Anteilsänderung.
        if ($pureNameChange && ($isDisposed || $this->hasBookedYear($asset) || $groupIsBooked)) {
            DB::transaction(function () use ($asset, $data): void {
                $asset->fill($data)->save();
                $this->audit('updated', $asset, []);
            });

            return response()->json(['asset' => $this->serialize($asset->refresh())]);
        }

        if ($data['method'] === DepreciationCalculator::METHOD_DEGRESSIVE && $alreadySwitched) {
            return response()->json([
                'error' => 'Der Wechsel zur linearen AfA wurde bereits vollzogen. Ein Rückwechsel ist nicht möglich.',
            ], 422);
        }
        if ($data['method'] === DepreciationCalculator::METHOD_DEGRESSIVE) {
            $this->creationService->assertDegressiveAllowed($data, $calculator);
        }

        // #465 (Eintragejahr-Ausnahme von D-89): ein Einzelgut, dessen
        // sämtliche gebuchten Jahre im Jahr seiner Ersteintragung
        // (`created_at`) liegen, bleibt bis zum Abschluss des Dezember des
        // Eintragejahrs voll editierbar — die Buchung des Eintragejahrs wird
        // in-place umgeschrieben, statt das Gut zu sperren. Gruppen,
        // ausgeschiedene Güter und Güter mit Änderungsbelegen der
        // Nutzungseinlage bleiben gesperrt; der Verzeichniswechsel per PUT
        // (oben) und der Methodenwechsel (unten) gehören weiterhin nicht
        // hierher.
        $entryYear = $asset->created_at === null ? null : (int) $asset->created_at->format('Y');
        $bookedYearNumbers = $asset->bookedYears()
            ->pluck('year')
            ->map(static fn (mixed $year): int => (int) $year)
            ->all();
        $entryYearCandidate = $entryYear !== null
            && $bookedYearNumbers !== []
            && array_values(array_unique($bookedYearNumbers)) === [$entryYear]
            && $groupId === null
            && $asset->ea_asset_group_id === null
            && ! $isDisposed
            && ! $pureShareChange
            && ! $pureNameChange
            // #465 redo F5: ein Artenwechsel (z. B. degressiv-beweglich →
            // Gebäude) umgeht sonst das Methodenwechsel-Verbot; die
            // Wirtschaftsgutart bleibt unter der Ausnahme unverändert.
            && (string) ($data['asset_kind'] ?? $previousKind) === $previousKind
            && ! $this->nutzungseinlageBookingService->hasAmendments($asset, $entryYear);
        $entryYearException = false;
        if ($entryYearCandidate) {
            if ($this->monthLocks->lockReason($entryYear, 12) !== null) {
                return response()->json([
                    'error' => 'Der Dezember des Eintragejahrs ist abgeschlossen. Ein Anlagegut mit gebuchtem Eintragejahr kann nicht mehr geändert werden.',
                ], 422);
            }
            // #465: der Methodenwechsel ist nicht Teil der Ausnahme — die
            // einmalige Umstellung degressiv → linear läuft ausschließlich
            // über `switchToLinear`, der Rückwechsel bleibt oben gesperrt.
            $methodChanged = (string) ($data['asset_kind'] ?? $previousKind) === EaAsset::KIND_MOVABLE
                && ((string) $data['method'] !== (string) $asset->method
                    || (int) ($data['degressive_rate'] ?? 0) !== (int) ($asset->degressive_rate ?? 0));
            if ($methodChanged) {
                return response()->json([
                    'error' => 'Ein Wechsel der Abschreibungsmethode ist bei einem Anlagegut mit gebuchtem Eintragejahr nicht zulässig.',
                ], 422);
            }
            $entryYearException = true;
        }

        if ($this->hasBookedYear($asset) && ! $pureShareChange && ! $pureNameChange && ! $entryYearException) {
            return response()->json(['error' => self::BOOKED_ASSET_MESSAGE], 422);
        }

        // Der Audit-Satz wird VOR dem Löschen offener Zeilen und vor dem
        // Überschreiben des Anteils berechnet (D-136/Berichtigungs-PDF).
        $auditExtra = $this->shareChangePayload(
            $asset,
            $previousShare,
            $previousEffectiveShare,
            $previousScope,
            $effectiveShare,
            $scope,
            $changeYear,
            $changeMonth,
            $isDisposed && $shareChanged ? $disposalYear : null,
        );

        DB::transaction(function () use (
            $asset, $data, $calculator, $month, $previousGroupId, $previousCostCents, $previousShare,
            $previousUsefulLife, $previousPurchaseDate, $previousKind, $previousBuildingRate,
            $pureShareChange, $auditExtra, $effectiveShare, $previousEffectiveShare, $groupId,
            $isDisposed, $shareChanged, $disposalYear, $entryYearException, $entryYear,
        ): void {
            // A disposed asset must keep its shortened final year and removed
            // following years. Recalculate existing, unbooked rows in place.
            if ($isDisposed && $shareChanged) {
                $asset->fill($data)->save();
                $share = (int) $asset->business_share;
                $years = $asset->years()
                    ->where('year', '<=', $disposalYear)
                    ->whereNull('ea_entry_id')
                    ->where('status', '!=', 'booked')
                    ->get();

                foreach ($years as $year) {
                    $depreciationCents = (int) $year->depreciation_cents;
                    $privateUseCents = Share::apply($depreciationCents, 100 - $share);
                    $updates = [
                        'private_use_percent' => 100 - $share,
                        'private_use_cents' => $privateUseCents,
                        'business_use_cents' => $depreciationCents - $privateUseCents,
                    ];

                    if ($asset->isNutzungseinlage()) {
                        $theoreticalCents = $year->theoretical_depreciation_cents === null
                            ? $depreciationCents
                            : (int) $year->theoretical_depreciation_cents;
                        $updates['usage_percent'] = $share;
                        $updates['nutzungseinlage_beleg_cents'] = Share::apply($theoreticalCents, $share);
                    }

                    $year->forceFill($updates)->save();
                }

                $this->syncAffectedGroups(
                    $asset,
                    $previousGroupId,
                    $previousCostCents,
                    $previousShare,
                    $previousUsefulLife,
                    $previousPurchaseDate,
                    $previousKind,
                    $previousBuildingRate,
                );
                $this->audit('updated', $asset, $auditExtra);

                return;
            }

            // Portal #59: zuerst mit den ALTEN Werten aufräumen — die Entnahme
            // wird über Belegnummer und Positionsschlüssel gefunden. Nach dem
            // Speichern einer neuen Belegnummer wäre die alte Buchung nicht
            // mehr auffindbar und bliebe als zweite Einnahme stehen.
            $warNutzungseinlage = $asset->isNutzungseinlage();

            // Bei gebuchten Jahren bleibt die vorhandene Entnahme (und damit
            // jede `ea_entries`-Zeile) byte-identisch; nur der offene Plan wird
            // neu geschrieben.
            if (! $pureShareChange) {
                // #465: im Eintragejahr-Pfad bleiben die Belegfelder erhalten —
                // der Snapshot unten stellt Identität und Buchung der
                // gebuchten Zeile auf der neu geplanten Zeile wieder her.
                $this->groupService->removeIndividualBookkeeping($asset, $warNutzungseinlage || $entryYearException);
            }

            $asset->fill($data)->save();

            $istNutzungseinlage = $asset->isNutzungseinlage();

            // Gebuchte Zeilen gibt es hier nicht (fail closed oben); trotzdem
            // werden nur offene Zeilen entfernt, damit kein Buchungsbezug
            // verloren gehen kann. #226: bei einer Nutzungseinlage bleibt die
            // Vergangenheit stehen; erst ab dem laufenden Buchungsjahr wird
            // der Plan mit der geänderten Jahres-AfA neu geschrieben.
            $openYears = $asset->years()
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked');
            if ($istNutzungseinlage && ! $entryYearException) {
                $openYears->where('year', '>=', EaYear::currentOrLast());
            }
            if ($entryYearException) {
                // #465: der Gesamtplan wird ab dem Anschaffungsjahr neu
                // geschrieben — auch die ungebuchten Retro-Zeilen vor dem
                // Eintragejahr. Die gebuchte Eintragejahr-Zeile wird über
                // ihren Snapshot (identische EaEntry, gleicher Beleg) auf
                // der neu geplanten Zeile wiederhergestellt.
                $openYears = $asset->years();
            }

            // #374/#377: ein bereits ausgestellter Beleg der Nutzungseinlage
            // behält seine Nummer und seinen Erstellungszeitpunkt. `writePlan()`
            // erzeugt die offenen Zeilen neu und `createForYear()` würde sonst
            // eine neue `NE-…`-Nummer vergeben. Nur die tatsächlich gelöschten
            // Nutzungseinlage-Zeilen mit Beleg werden erfasst; gebuchte Jahre
            // bleiben unangetastet. Bei einer Anteilsänderung trägt der
            // gespeicherte Betrag zusätzlich die Basis für den Änderungsbeleg
            // nach Abschluss — der offene Dezember wird davon unabhängig vom
            // Buchungsservice in-place auf den neuen Betrag gesetzt.
            $belegIdentities = [];
            if ($istNutzungseinlage) {
                $shareChangeSynced = $effectiveShare !== $previousEffectiveShare
                    && $groupId === null
                    && $asset->ea_asset_group_id === null
                    && $asset->disposed_on === null
                    && $asset->status !== 'disposed'
                    && $asset->asset_kind !== EaAsset::KIND_LAND;

                /** @var array<int, array{no: string|null, created_at: mixed, cents: int|null}> $belegIdentities */
                $belegIdentities = $openYears
                    ->get(['year', 'nutzungseinlage_beleg_no', 'nutzungseinlage_beleg_created_at', 'nutzungseinlage_beleg_cents'])
                    ->filter(static fn (EaAssetYear $row): bool => $row->nutzungseinlage_beleg_created_at !== null)
                    ->mapWithKeys(static fn (EaAssetYear $row): array => [
                        (int) $row->year => [
                            'no' => $row->nutzungseinlage_beleg_no,
                            'created_at' => $row->nutzungseinlage_beleg_created_at,
                            // #383: bei genau 0 % ist die neue Zeile rein privat. Der
                            // alte Belegbetrag darf hier nicht zurückkommen, sonst
                            // stünde ein positiver Beleg ohne Buchungsgrund in der
                            // Zeile; der frische 0-Cent-Plan bleibt maßgeblich.
                            // #465: im Eintragejahr-Pfad trägt jede neu
                            // geplante Zeile bereits den neuen Belegbetrag —
                            // der alte Betrag wird nie als Änderungsbasis
                            // zurückgespielt.
                            'cents' => ! $entryYearException && $shareChangeSynced && $effectiveShare > 0
                                ? (int) $row->nutzungseinlage_beleg_cents
                                : null,
                        ],
                    ])
                    ->all();
            }

            // #465: Snapshot der gebuchten Eintragejahr-Zeile vor dem
            // Löschen — EaEntry-ID, Buchungszeitpunkt und Belegidentität
            // werden nach `writePlan()` auf der neu geplanten Zeile
            // wiederhergestellt; nur der Betrag folgt dem neuen Plan.
            $bookedEntrySnapshot = null;
            if ($entryYearException && $entryYear !== null) {
                $bookedRow = $asset->bookedYears()->where('year', $entryYear)->first();
                if ($bookedRow instanceof EaAssetYear) {
                    $bookedEntrySnapshot = [
                        'ea_entry_id' => $bookedRow->ea_entry_id === null ? null : (int) $bookedRow->ea_entry_id,
                        'booked_at' => $bookedRow->booked_at,
                        'beleg_no' => $bookedRow->nutzungseinlage_beleg_no,
                        'beleg_created_at' => $bookedRow->nutzungseinlage_beleg_created_at,
                        'carry_over_from_year' => $bookedRow->carry_over_from_year === null
                            ? null : (int) $bookedRow->carry_over_from_year,
                    ];
                }
            }

            $openYears->delete();

            $this->creationService->writePlan($asset, $calculator, $month);

            // Identität auf die neu angelegten Zeilen derselben Jahre
            // zurückspielen (gleiches Gut, gleiche Marke). Nur Nummer und
            // Erstellungszeitpunkt — und bei Anteilsänderung der dokumentierte
            // Ausgangsbetrag als Basis für einen NEÄ. Der neue Betrag entsteht
            // weiterhin aus dem Plan und `syncAfterShareChange()`.
            foreach ($belegIdentities as $year => $identity) {
                // #465 redo R2-M1: die Belegidentität wird auch bei genau
                // 0 % zurückgespielt — ein bereits ausgestellter Beleg
                // bleibt unverändert (#383); nur neue Belege entstehen
                // bei 0 % nicht.
                $recreated = $asset->years()->forCurrentBrand()->where('year', $year)->first();
                if (! $recreated instanceof EaAssetYear) {
                    continue;
                }

                $restore = [
                    'nutzungseinlage_beleg_no' => $identity['no'],
                    'nutzungseinlage_beleg_created_at' => $identity['created_at'],
                ];
                if ($identity['cents'] !== null) {
                    $restore['nutzungseinlage_beleg_cents'] = $identity['cents'];
                }
                $recreated->forceFill($restore)->save();
            }

            // #465: die gebuchte Eintragejahr-Zeile behält ihre EaEntry
            // (gleiche ID) mit dem umgeschriebenen Betrag des neuen Plans —
            // Nutzungseinlage: neuer Belegbetrag, Betrieb: neues
            // `business_use_cents`. Status, Buchungszeitpunkt, Herkunft und
            // Belegidentität kommen aus dem Snapshot; eine Zeile muss im
            // neuen Plan existieren, sonst rollt die Transaktion zurück.
            // Das Umschreiben der Buchung selbst läuft ausschließlich über
            // den Buchungsservice (`rewriteBookedEntry`, inkl. Audit mit
            // Vorher-Betrag); betrieblich folgt die `e1a_code` der neuen
            // Kategorie wie beim ursprünglichen Buchen. #465 redo R2-M1:
            // bei genau 0 % bleibt die Buchung unverändert (kein
            // Entry-Rewrite), die Belegidentität wird aber wie überall
            // wiederhergestellt — ein ausgestellter Beleg bleibt (#383).
            if ($entryYearException && $entryYear !== null) {
                $recreatedBooked = $asset->years()->where('year', $entryYear)->first();
                if ($bookedEntrySnapshot === null || ! $recreatedBooked instanceof EaAssetYear) {
                    abort(422, 'Die geänderten Stammdaten ergeben keine Abschreibungszeile im Eintragejahr. Die Buchung des Eintragejahrs kann nicht umgeschrieben werden.');
                }

                $restoreBooked = [
                    'status' => 'booked',
                    'ea_entry_id' => $bookedEntrySnapshot['ea_entry_id'],
                    'booked_at' => $bookedEntrySnapshot['booked_at'],
                    'carry_over_from_year' => $bookedEntrySnapshot['carry_over_from_year'],
                    'nutzungseinlage_beleg_no' => $bookedEntrySnapshot['beleg_no'],
                    'nutzungseinlage_beleg_created_at' => $bookedEntrySnapshot['beleg_created_at'],
                ];
                $recreatedBooked->forceFill($restoreBooked)->save();

                if ($effectiveShare > 0 && $bookedEntrySnapshot['ea_entry_id'] !== null) {
                    $bookedEntry = EaEntry::forCurrentBrand()->find((int) $bookedEntrySnapshot['ea_entry_id']);
                    if ($bookedEntry instanceof EaEntry) {
                        $entryCents = $asset->isNutzungseinlage()
                            ? (int) $recreatedBooked->nutzungseinlage_beleg_cents
                            : (int) $recreatedBooked->business_use_cents;
                        $this->nutzungseinlageBookingService->rewriteBookedEntry(
                            $asset,
                            $bookedEntry,
                            $entryYear,
                            $entryCents,
                            $entryCents,
                            $asset->isNutzungseinlage()
                                ? null
                                : $this->categoryCode((string) ($asset->category ?? '')),
                        );
                    }
                }
            }

            if (! $pureShareChange && $asset->ea_asset_group_id === null && $asset->scope === 'business') {
                // Der Positionsschlüssel hält die Entnahme je Belegposition
                // getrennt (Portal #59/D-90).
                $this->entnahmeService->createForAsset($asset, EaAssetPositionKey::forAsset($asset));
            }

            // Portal #57/#91: die Gruppen-Entnahme summiert die Kosten ihrer
            // Mitglieder. Ändert sich Mitgliedschaft, Kosten oder Anteil, muss
            // jede betroffene Gruppe neu gerechnet werden — sonst bliebe die
            // alte Summe (oder eine 0-Cent-Entnahme einer geleerten Gruppe)
            // stehen.
            $this->syncAffectedGroups(
                $asset,
                $previousGroupId,
                $previousCostCents,
                $previousShare,
                $previousUsefulLife,
                $previousPurchaseDate,
                $previousKind,
                $previousBuildingRate,
            );

            $this->audit('updated', $asset, $auditExtra);

            // #377: Beleg und 31.12.-Buchung folgen der Anteilsänderung im
            // selben Write. Ein Fehler hier rollt die Anteilsänderung zurück;
            // `markDirty()` läuft bewusst erst nach dem Commit. Vor dem Sync,
            // damit ein abgeschlossener Dezember noch als abgeschlossen
            // erkannt wird und einen Änderungsbeleg statt In-place auslöst.
            // #465 redo F8: unter der Eintragejahr-Ausnahme hat
            // `writePlan` den neuen Anteil bereits auf jede Zeile
            // angewendet — der Share-Sync wird für jeden Ausnahme-Edit
            // übersprungen (er wäre ein zweiter Rewrite und könnte eine
            // gekappte Schlusszeile entkappen oder das laufende Jahr
            // ein zweites Mal buchen).
            if ($effectiveShare !== $previousEffectiveShare
                && ! $entryYearException
                && $groupId === null
                && $asset->ea_asset_group_id === null
                && $asset->disposed_on === null
                && $asset->status !== 'disposed'
                && $asset->asset_kind !== EaAsset::KIND_LAND
                && $asset->isNutzungseinlage()) {
                $this->nutzungseinlageBookingService->syncAfterShareChange($asset, EaYear::currentOrLast());
            }
        });

        // D-136: der zentrale Guard lässt diesen Pfad aus — die fachliche
        // Monatszuordnung steht im Audit-Payload und nicht in den Kauf-/AfA-
        // Monaten des Guard. Erst nach dem erfolgreichen Write markieren.
        /** @var list<array{year: int, month: int}> $affectedMonths */
        $affectedMonths = $auditExtra['affected_months'];

        foreach ($affectedMonths as $affected) {
            $this->dirty->markDirty(
                (int) $affected['year'],
                (int) $affected['month'],
                'assets.update',
                'ea_asset',
                (int) $asset->id,
                $affectedMonths,
            );
        }

        return response()->json(['asset' => $this->serialize($asset->refresh())]);
    }

    /**
     * Portal #57/#59/#91: die Gruppenbuchung folgt der Mitgliedschaft und der
     * Kostensumme; die Belege der Nutzungseinlage der Gruppe folgen zusätzlich Nutzungsdauer
     * (Jahresbetrag) und Kaufdatum (erstes Jahr) jedes Mitglieds. Eine geänderte
     * Mitgliedschaft betrifft die alte und die neue Gruppe; ein reiner Namens-
     * oder Lieferanten-Edit lässt beide unberührt.
     */
    private function syncAffectedGroups(
        EaAsset $asset,
        ?int $previousGroupId,
        int $previousCostCents,
        int $previousShare,
        int $previousUsefulLife,
        ?string $previousPurchaseDate,
        string $previousKind,
        ?int $previousBuildingRate,
    ): void {
        $currentGroupId = $asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id;
        $currentKind = $asset->asset_kind ?? EaAsset::KIND_MOVABLE;
        $currentBuildingRate = $asset->building_rate_per_10000 === null ? null : (int) $asset->building_rate_per_10000;

        $relevantChange = $previousGroupId !== $currentGroupId
            || $previousCostCents !== (int) $asset->cost_cents
            || $previousShare !== (int) $asset->business_share
            || $previousUsefulLife !== (int) $asset->useful_life_years
            || $previousPurchaseDate !== $asset->purchase_date?->toDateString()
            // D-128: Wirtschaftsgutart und Gebäudesatz bestimmen den
            // Beleg der Nutzungseinlage der Gruppe ebenso wie Nutzungsdauer und Kaufdatum.
            || $previousKind !== $currentKind
            || $previousBuildingRate !== $currentBuildingRate;

        if (! $relevantChange) {
            return;
        }

        $groupIds = [];
        if ($previousGroupId !== null) {
            $groupIds[] = $previousGroupId;
        }
        if ($currentGroupId !== null && $currentGroupId !== $previousGroupId) {
            $groupIds[] = $currentGroupId;
        }

        foreach ($groupIds as $groupId) {
            $group = EaAssetGroup::forCurrentBrand()->find($groupId);
            if ($group !== null) {
                $this->groupService->sync($group);
            }
        }
    }

    private function hasBookedYear(EaAsset $asset): bool
    {
        // #465 redo F3: die eine Definition aus `EaAsset::bookedYears()`
        // (Status `booked` oder Buchungsverknüpfung) — auch eine nur per
        // `ea_entry_id` gebundene Zeile sperrt den Voll-Edit.
        return $asset->bookedYears()->exists();
    }

    /**
     * D-136: nur die reine Anteilsänderung innerhalb desselben Verzeichnisses
     * darf auch nach gebuchten Jahren noch geschrieben werden. Alles, was die
     * Berechnungsgrundlage oder die Abrechnungseinheit verändert, bleibt
     * gesperrt. Die Werte stammen aus dem validierten Request und den Vorwerten
     * des noch unveränderten Stamms.
     *
     * @param  array<string, mixed>  $data
     */
    private function isPureShareChange(
        EaAsset $asset,
        array $data,
        ?int $groupId,
        string $scope,
        int $previousShare,
        int $previousCostCents,
        int $previousUsefulLife,
        ?string $previousPurchaseDate,
        string $previousKind,
        ?int $previousBuildingRate,
    ): bool {
        $newKind = (string) ($data['asset_kind'] ?? $previousKind);
        $newBuildingRate = $data['building_rate_per_10000'] === null
            ? null
            : (int) $data['building_rate_per_10000'];

        return (int) $data['business_share'] !== $previousShare
            && (string) ($data['name'] ?? $asset->name) === (string) $asset->name
            && $groupId === ($asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id)
            && $scope === $asset->resolvedScope()
            && (int) $data['cost_cents'] === $previousCostCents
            && (int) ($data['useful_life_years'] ?? 0) === $previousUsefulLife
            && (string) $data['purchase_date'] === $previousPurchaseDate
            && $newKind === $previousKind
            && $newBuildingRate === $previousBuildingRate
            && (string) $data['method'] === (string) $asset->method
            && (int) ($data['degressive_rate'] ?? 0) === (int) ($asset->degressive_rate ?? 0);
    }

    /**
     * #438: eine reine Namensänderung darf auch ein Gut mit gebuchtem Jahr
     * (oder ein ausgeschiedenes Gut) speichern, ohne Plan oder Buchungen zu
     * berühren. Jede andere Änderung bleibt neben dem Namen unverändert.
     * Die Werte stammen aus dem validierten Request und den Vorwerten des
     * noch unveränderten Stamms.
     *
     * @param  array<string, mixed>  $data
     */
    private function isPureNameChange(
        EaAsset $asset,
        array $data,
        ?int $groupId,
        string $scope,
        int $previousShare,
        int $previousCostCents,
        int $previousUsefulLife,
        ?string $previousPurchaseDate,
        string $previousKind,
        ?int $previousBuildingRate,
    ): bool {
        $newKind = (string) ($data['asset_kind'] ?? $previousKind);
        $newBuildingRate = $data['building_rate_per_10000'] === null
            ? null
            : (int) $data['building_rate_per_10000'];

        return (string) ($data['name'] ?? '') !== (string) $asset->name
            && (int) $data['business_share'] === $previousShare
            && $groupId === ($asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id)
            && $scope === $asset->resolvedScope()
            && (int) $data['cost_cents'] === $previousCostCents
            && (int) ($data['useful_life_years'] ?? 0) === $previousUsefulLife
            && (string) $data['purchase_date'] === $previousPurchaseDate
            && $newKind === $previousKind
            && $newBuildingRate === $previousBuildingRate
            && (string) $data['method'] === (string) $asset->method
            && (int) ($data['degressive_rate'] ?? 0) === (int) ($asset->degressive_rate ?? 0)
            && $this->hasUnchangedPureNameMetadata($asset, $data);
    }

    /**
     * #438: alle beschreibenden Stammdaten neben dem Namen bleiben gleich.
     *
     * @param  array<string, mixed>  $data
     */
    private function hasUnchangedPureNameMetadata(EaAsset $asset, array $data): bool
    {
        $fields = [
            'supplier_invoice_no',
            'supplier',
            'category',
            'is_used',
            'is_immaterial',
            'immaterial_exception',
            'special_depreciation',
            'is_electric_vehicle',
            'notes',
        ];
        $booleanFields = [
            'is_used',
            'is_immaterial',
            'special_depreciation',
            'is_electric_vehicle',
        ];

        foreach ($fields as $field) {
            if (! array_key_exists($field, $data)) {
                continue;
            }

            $requested = in_array($field, $booleanFields, true)
                ? (bool) $data[$field]
                : $data[$field];
            if ($requested !== $asset->getAttribute($field)) {
                return false;
            }
        }

        return true;
    }

    /**
     * A disposed-asset share update must not smuggle in descriptive or
     * depreciation-eligibility edits alongside the share.
     *
     * @param  array<string, mixed>  $data
     */
    private function hasUnchangedDisposedShareMetadata(EaAsset $asset, array $data): bool
    {
        $fields = [
            'name',
            'supplier_invoice_no',
            'supplier',
            'category',
            'is_used',
            'is_immaterial',
            'immaterial_exception',
            'special_depreciation',
            'is_electric_vehicle',
            'notes',
        ];
        $booleanFields = [
            'is_used',
            'is_immaterial',
            'special_depreciation',
            'is_electric_vehicle',
        ];

        foreach ($fields as $field) {
            if (! array_key_exists($field, $data)) {
                continue;
            }

            $requested = in_array($field, $booleanFields, true)
                ? (bool) $data[$field]
                : $data[$field];
            if ($requested !== $asset->getAttribute($field)) {
                return false;
            }
        }

        return true;
    }

    /**
     * Audit-Zusatz für die Berichtigung (D-136). Alle Werte werden vor dem
     * Löschen offener Jahreszeilen und vor `fill()` berechnet. Gebuchte Zeilen
     * fließen nur in die Monatszuordnung ein, nicht in den Betragsdelta.
     *
     * @return array<string, mixed>
     */
    private function shareChangePayload(
        EaAsset $asset,
        int $previousShare,
        int $previousEffectiveShare,
        string $previousScope,
        int $effectiveShare,
        string $scope,
        int $changeYear,
        int $changeMonth,
        ?int $throughYear = null,
    ): array {
        $months = [];
        $bookingYearsQuery = $asset->years();
        if ($throughYear !== null) {
            $bookingYearsQuery->where('year', '<=', $throughYear);
        }
        $bookingYears = $bookingYearsQuery->pluck('year')
            ->map(static fn (mixed $year): int => (int) $year)
            ->all();

        foreach ($bookingYears as $year) {
            // D-133: die Nutzungseinlage bucht am 31.12.; die betriebliche
            // AfA eines Vorjahres bucht im Januar des Folgejahres.
            $months[] = $scope === 'nutzungseinlage' || $previousScope === 'nutzungseinlage'
                ? ['year' => $year, 'month' => 12]
                : ['year' => $year + 1, 'month' => 1];
        }

        // Eine unterjährige Änderung betrifft zusätzlich ihren eigenen Monat.
        $months[] = ['year' => $changeYear, 'month' => $changeMonth];

        // #384: die Entnahme hängt am stabilen `external_id`; Altzeilen
        // werden über die Belegnummer des Guts gefunden.
        $entnahme = EaEntnahmeService::entriesForAsset($asset, EaAssetPositionKey::forAsset($asset))->first();

        if ($entnahme instanceof EaEntry) {
            $months[] = ['year' => (int) $entnahme->year, 'month' => (int) $entnahme->month];
        }

        $unique = [];
        foreach ($months as $entry) {
            $unique[$entry['year'].'-'.$entry['month']] = $entry;
        }

        $deltaCents = 0;
        $openYearsQuery = $asset->years()
            ->whereNull('ea_entry_id')
            ->where('status', '!=', 'booked');
        if ($throughYear !== null) {
            $openYearsQuery->where('year', '<=', $throughYear);
        }
        $openYears = $openYearsQuery->get(['depreciation_cents', 'business_use_cents']);

        foreach ($openYears as $year) {
            $depreciationCents = (int) $year->depreciation_cents;
            $newBusinessCents = $depreciationCents - Share::apply($depreciationCents, 100 - $effectiveShare);
            $deltaCents += $newBusinessCents - (int) $year->business_use_cents;
        }

        return [
            'previous_business_share' => $previousShare,
            'previous_scope' => $previousScope,
            'previous_effective_share' => $previousEffectiveShare,
            'effective_share' => $effectiveShare,
            'scope' => $scope,
            'affected_months' => array_values($unique),
            'change_year' => $changeYear,
            'change_month' => $changeMonth,
            'receipt_no' => $asset->invoice_no,
            'amount_delta_cents' => $deltaCents,
            'description' => sprintf(
                'Betriebsanteil von %d %% auf %d %% geändert',
                $previousEffectiveShare,
                $effectiveShare,
            ),
        ];
    }

    public function plan(int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->with(['years', 'assetDocuments'])->findOrFail($id);

        return response()->json(['asset' => $this->serialize($asset)]);
    }

    /**
     * DEG-012: Vergleichsrechner linear vs. degressiv, auch ohne gespeichertes Anlagegut.
     */
    public function compare(Request $request): JsonResponse
    {
        $data = $request->validate([
            'cost_cents' => 'required|integer|min:1',
            'useful_life_years' => 'required|integer|min:2|max:99',
            'degressive_rate' => 'required|integer|min:100|max:3000',
            'acquisition_month' => 'required|integer|min:1|max:12',
            'business_share' => 'nullable|integer|min:0|max:100|multiple_of:5',
            'name' => 'nullable|string|max:190',
        ]);

        $calculator = new DepreciationCalculator(new RuleValues);
        $cost = (int) $data['cost_cents'];
        $life = (int) $data['useful_life_years'];
        $rate = (int) $data['degressive_rate'];
        $month = (int) $data['acquisition_month'];
        $share = (int) ($data['business_share'] ?? 100);

        $linear = $calculator->linearPlan($cost, $life, $month);
        $degressive = $calculator->degressivePlan($cost, $life, $rate, $month);
        $switchYear = $calculator->recommendedSwitchYear($cost, $life, $rate, $month);

        return response()->json([
            'linear' => $linear,
            'degressive' => $degressive,
            'first_year' => [
                'linear_cents' => $linear[0]['depreciation_cents'],
                'degressive_cents' => $degressive[0]['depreciation_cents'],
                'linear_business_cents' => $this->businessCents($linear[0]['depreciation_cents'], $share),
                'degressive_business_cents' => $this->businessCents($degressive[0]['depreciation_cents'], $share),
            ],
            'suggested_category' => $this->creationService->suggestedCategory((string) ($data['name'] ?? '')),
            'switch_recommended_year' => $switchYear,
            'switch_advantage_cents' => $calculator->switchAdvantageCents($cost, $life, $rate, $month),
        ]);
    }

    /**
     * DEG-009/DEG-014: einmaliger, begründeter Wechsel degressiv → linear.
     */
    public function switchToLinear(Request $request, int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);

        if ($asset->method !== DepreciationCalculator::METHOD_DEGRESSIVE) {
            return response()->json(['error' => 'Nur ein degressives Anlagegut kann zur linearen AfA wechseln.'], 422);
        }

        // DEG-013/014: nach dem Wechsel gibt es keinen Schreibpfad zurück auf
        // degressiv — weder über diesen Endpunkt noch über einen Methoden-Edit.
        if ($asset->switched_to_linear_at !== null
            || $asset->years()->where('method', DepreciationCalculator::METHOD_LINEAR)->exists()) {
            return response()->json(['error' => 'Der Wechsel zur linearen AfA wurde bereits vollzogen. Ein Rückwechsel ist nicht möglich.'], 422);
        }

        $data = $request->validate([
            'year' => 'required|integer|min:2',
            'reason' => 'required|string|min:5|max:1000',
        ]);

        $purchaseYear = (int) $asset->purchase_date->format('Y');
        $switchYear = (int) $data['year'];
        $relativeYear = $switchYear - $purchaseYear + 1;

        if ($relativeYear < 2 || $relativeYear > (int) $asset->useful_life_years) {
            return response()->json(['error' => 'Das Wechseljahr liegt außerhalb der Nutzungsdauer.'], 422);
        }

        // DEG-013/014: gebuchte Jahre sind final und werden nie umgeschrieben.
        $bookedYears = $asset->years()
            ->where(static function ($query): void {
                $query->whereNotNull('ea_entry_id')->orWhere('status', 'booked');
            })
            ->orderBy('year')
            ->get();
        $lastBookedIndex = $bookedYears->isEmpty()
            ? 0
            : max($bookedYears->map(fn (EaAssetYear $year): int => (int) $year->year - $purchaseYear + 1)->all());

        if ($relativeYear <= $lastBookedIndex) {
            return response()->json([
                'error' => 'Das Wechseljahr liegt in einem bereits gebuchten Jahr. Gebuchte AfA-Jahre bleiben unverändert.',
            ], 422);
        }

        $calculator = new DepreciationCalculator(new RuleValues);

        DB::transaction(function () use ($asset, $calculator, $relativeYear, $data, $bookedYears, $lastBookedIndex): void {
            if ($bookedYears->isEmpty()) {
                $asset->years()->delete();
                $this->creationService->writePlan($asset, $calculator, (int) $asset->purchase_date->format('n'), $relativeYear);
            } else {
                $lastBooked = $bookedYears->last();
                // #464: a Jul–Dec purchase switched after booked years spreads
                // the residual over the remaining CALENDAR years incl. stub.
                $totalCalendarYears = $calculator->degressiveCalendarYears(
                    (int) $asset->cost_cents,
                    (int) $asset->useful_life_years,
                    (int) $asset->degressive_rate,
                    (int) $asset->purchase_date->format('n'),
                );
                $remainingYears = $totalCalendarYears - $lastBookedIndex;
                $asset->years()->whereNull('ea_entry_id')->where('status', '!=', 'booked')->delete();
                $this->writeRemainingLinearPlan($asset, $calculator, (int) $lastBooked->book_value_cents, $remainingYears, $lastBookedIndex);
            }

            $asset->forceFill([
                'method' => DepreciationCalculator::METHOD_LINEAR,
                'switched_to_linear_at' => now(),
                'switch_reason' => $data['reason'],
            ])->save();

            $this->audit('switched_to_linear', $asset, ['switch_year' => $data['year'], 'reason' => $data['reason']]);
        });

        return response()->json(['asset' => $this->serialize($asset->refresh())]);
    }

    /**
     * D-131/#289: bewusst aufwendiger, ausdrücklicher Wechsel zwischen den
     * beiden Verzeichnissen. Nur ein Einzelgut mit genau 50 % effektivem
     * Betriebsanteil darf wechseln; eine Gruppe hat keinen eigenen Scope.
     *
     * Der Verzeichniswechsel-Beleg dokumentiert nur. Er erzeugt keine Journal-
     * buchung; die Buchungswirkung folgt ausschließlich aus dem Zielverzeichnis
     * (betrieblich: AfA und EUE-055-Entnahme, privat: fiktive AfA als Beleg der
     * Nutzungseinlage ohne Ausgabe). #384: dieser Endpunkt schreibt nur den
     * Wechsel-Datensatz (V104) — Beleg und Nummer entstehen in der
     * Abschlussvorbereitung. Gebuchte Jahre, vorhandene Belege und
     * vergebene Nummern bleiben byte-identisch; nur offene Jahre werden neu
     * geplant.
     */
    public function switchDirectory(Request $request, int $id): JsonResponse
    {
        // D-136 gilt für die reine Anteilsänderung in `update()`; dieser
        // Endpunkt ist definitionsgemäß ein Scope-Wechsel mit Beleg und
        // Begründung und nimmt keinen Anteil entgegen. Es gibt hier also keine
        // reine Anteilsänderung ohne Scope-Wechsel, die den gebuchten-Jahre-
        // Guard aufheben könnte — er bleibt für alle anderen Pfade unverändert.
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);

        $data = $request->validate([
            'reason' => ['required', 'string', 'min:10', 'max:2000'],
        ], self::SWITCH_REASON_MESSAGES);

        $reason = trim((string) $data['reason']);
        if (mb_strlen($reason) < 10) {
            return response()->json(['error' => self::SWITCH_REASON_MESSAGES['reason.min']], 422);
        }

        if ($asset->ea_asset_group_id !== null) {
            return response()->json(['error' => self::SWITCH_GROUP_MESSAGE], 422);
        }

        if ($asset->effectiveBusinessShare() !== 50) {
            return response()->json(['error' => self::SWITCH_SHARE_MESSAGE], 422);
        }

        // D-131/#289: Altzeilen ohne Scope einmal normalisieren. Das Ziel ist
        // immer das andere Verzeichnis; eine Gleichheit ist deshalb unreachable
        // und wird durch die Sperre in der Transaktion ersetzt.
        $oldScope = $asset->resolvedScope();
        $newScope = $oldScope === 'business' ? 'nutzungseinlage' : 'business';

        $brand = BrandRegistry::currentId();
        $calculator = new DepreciationCalculator(new RuleValues);

        // #384: der Wechsel schreibt nur den strukturellen Datensatz (V104);
        // Nummer, PDF und Beleg entstehen erst in der Abschlussvorbereitung
        // des Wechseljahrs. Die Transaktion sperrt den Stamm wie bisher,
        // damit zwei parallele Wechsel denselben Stamm nicht doppelt umstellen.
        $result = DB::transaction(function () use (
            $asset, $oldScope, $newScope, $reason, $brand, $calculator,
        ): array {
            $locked = EaAsset::forCurrentBrand()->whereKey($asset->id)->lockForUpdate()->firstOrFail();
            if ($locked->resolvedScope() !== $oldScope
                || $locked->effectiveBusinessShare() !== 50
                || $locked->ea_asset_group_id !== null) {
                return ['conflict' => true];
            }
            $asset = $locked;

            // Der Stamm ist hier bereits auf das Ziel umgestellt; die alte
            // Verzeichnisangabe bleibt im Wechsel-Datensatz erhalten.
            // Beim Verlassen des betrieblichen Verzeichnisses wird nur die
            // Entnahme entfernt; Felder des Belegs der Nutzungseinlage gebuchter Jahre bleiben.
            if ($oldScope === 'business') {
                $this->groupService->removeIndividualBookkeeping($asset, true);
            }

            $asset->forceFill([
                'scope' => $newScope,
                'is_nutzungseinlage' => $newScope === 'nutzungseinlage',
            ])->save();

            // Gebuchte Zeilen werden nie angefasst. Ebenso bleiben Zeilen
            // mit vergebenem Beleg der Nutzungseinlage byte-identisch: keine Umnummerung
            // und kein Löschen vorhandener Belege. Bei einer Nutzungseinlage
            // bleibt außerdem die offene Vergangenheit stehen.
            $openYears = $asset->years()
                ->whereNull('ea_entry_id')
                ->where('status', '!=', 'booked')
                ->whereNull('nutzungseinlage_beleg_no')
                ->whereNull('nutzungseinlage_beleg_created_at');
            if ($newScope === 'nutzungseinlage') {
                $openYears->where('year', '>=', EaYear::currentOrLast());
            }
            $openYears->delete();

            $this->creationService->writePlan($asset, $calculator, (int) $asset->purchase_date->format('n'));

            if ($newScope === 'business' && $asset->ea_asset_group_id === null) {
                $this->entnahmeService->createForAsset($asset, EaAssetPositionKey::forAsset($asset));
            }

            $switch = EaAssetDirectorySwitch::create([
                'brand' => $brand,
                // Namens-Snapshot (#384-Fix): der Beleg entsteht erst in der
                // Vorbereitung und trägt den Namen zum Wechselzeitpunkt.
                'name' => (string) $asset->name,
                'ea_asset_id' => $asset->id,
                'old_scope' => $oldScope,
                'new_scope' => $newScope,
                'business_share' => $asset->effectiveBusinessShare(),
                'reason' => $reason,
                'switched_at' => now(),
                'ea_document_id' => null,
                'receipt_no' => null,
            ]);

            return ['asset' => $asset, 'switch' => $switch];
        });

        if (isset($result['conflict'])) {
            return response()->json(['error' => self::SWITCH_CONCURRENT_MESSAGE], 409);
        }

        $asset = $result['asset'];
        $switch = $result['switch'];

        $this->audit('verzeichniswechsel_beleg_created', $asset, [
            'old_scope' => $oldScope,
            'new_scope' => $newScope,
            'business_share' => $asset->effectiveBusinessShare(),
            'reason' => $reason,
            'switch_id' => (int) $switch->id,
        ]);

        return response()->json([
            'asset' => $this->serialize($asset->refresh()),
            'document' => null,
            'switch' => $this->serializeSwitch($switch),
        ]);
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeSwitch(EaAssetDirectorySwitch $switch): array
    {
        return [
            'id' => (int) $switch->id,
            'name' => $switch->name,
            'ea_asset_id' => (int) $switch->ea_asset_id,
            'old_scope' => $switch->old_scope,
            'new_scope' => $switch->new_scope,
            'business_share' => (int) $switch->business_share,
            'reason' => $switch->reason,
            'switched_at' => $switch->switched_at?->toIso8601String(),
            'ea_document_id' => $switch->ea_document_id === null ? null : (int) $switch->ea_document_id,
            'receipt_no' => $switch->receipt_no,
        ];
    }

    /**
     * D-131/#289: bei genau 50 % darf ein Einzelgut das Verzeichnis des Clients
     * behalten, sonst gilt die Ableitung aus dem effektiven Anteil. Ein
     * Gruppenmitglied hat keinen eigenen Scope und bleibt Nutzungseinlage.
     */
    private function deriveScope(int $effectiveShare, ?string $requestedScope, bool $isGroupMember): string
    {
        if (! $isGroupMember && $effectiveShare === 50
            && in_array($requestedScope, ['business', 'nutzungseinlage'], true)) {
            return $requestedScope;
        }

        return $effectiveShare <= 50 ? 'nutzungseinlage' : 'business';
    }

    /**
     * #34/D-133: Jahresabschlussbuchung der AfA einer Nutzungseinlage.
     * Nutzungseinlagen buchen zusätzlich zum Beleg den gekappten
     * Betriebsanteil, Einzelgüter über ihre Jahreszeile,
     * Gruppenmitglieder über die eine Buchung ihres Gruppenjahrs. Idempotent
     * über die Verknüpfung in der jeweiligen Jahreszeile.
     *
     * #396 (Owner 2026-12-10, Option (b)): der Endpunkt bleibt nur für diesen
     * dokumentierten Nutzungseinlagen-Pfad bestehen. Die betriebliche
     * 31.12.-AfA entsteht ausschließlich in der Abschlussvorbereitung
     * (08 §4); der betriebliche Zweig antwortet deshalb mit einer deutschen
     * 422 und bucht nichts. Der Nutzungseinlagen-Zweig bleibt unberührt.
     *
     * #96: Die Planzeile ist die fachliche Identität der Buchung. Sie wird
     * innerhalb der Transaktion gesperrt und danach autoritativ neu gelesen;
     * die Prüfung am bereits geladenen Modell davor ist nur ein schneller
     * Replay-Pfad. Ohne die Sperre sähen zwei parallele Anfragen beide
     * „nicht gebucht“ und würden zwei Buchungen samt zwei Audit-Einträgen
     * erzeugen.
     */
    public function bookDepreciation(Request $request, int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);
        $data = $request->validate(['year' => ['required', 'integer']]);

        try {
            EaYear::assertBookable((int) $data['year']);
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        $year = (int) $data['year'];
        $plan = $asset->years()->where('year', $year)->firstOrFail();

        // D-133: die Nutzungseinlage behält ihren Beleg und bucht zusätzlich
        // den gekappten Betriebsanteil. Ein Gruppenmitglied bucht über die
        // Gruppenjahreszeile, damit je Gruppe und Jahr genau eine Ausgabe entsteht.
        if ($asset->isNutzungseinlage()) {
            if ($asset->ea_asset_group_id === null) {
                $result = $this->nutzungseinlageBookingService->bookAsset($asset, $year);
            } else {
                $group = EaAssetGroup::forCurrentBrand()->find($asset->ea_asset_group_id);
                if ($group === null || ! $group->years()->where('year', $year)->exists()) {
                    return response()->json(['error' => 'Für dieses Jahr ist keine betriebliche Abschreibung vorhanden.'], 422);
                }

                try {
                    $result = $this->nutzungseinlageBookingService->bookGroup($group, $year);
                } catch (InvalidArgumentException $exception) {
                    return response()->json(['error' => $exception->getMessage()], 422);
                }
            }

            if (! $result['entry'] instanceof EaEntry) {
                return response()->json(['error' => 'Für dieses Jahr ist keine betriebliche Abschreibung vorhanden.'], 422);
            }

            return response()->json([
                'entry' => $this->serializeEntry($result['entry']),
                'already_booked' => $result['already_booked'],
                'nutzungseinlage_beleg' => $result['nutzungseinlage_beleg'],
                'already_created' => $result['already_created'] ?? true,
            ], $result['already_booked'] ? 200 : 201);
        }

        // #396 (Owner 2026-12-10): die 31.12.-Buchung betrieblicher Güter
        // entsteht ausschließlich in der Abschlussvorbereitung (08 §4) —
        // kein manueller Buchungsweg, auch nicht als Replay auf eine bereits
        // gebuchte Zeile. Belege und Buchung einer Nutzungseinlage entstehen
        // dagegen weiter über den Zweig oben (D-133, #377).
        return response()->json([
            'error' => 'Die betriebliche AfA wird ausschließlich in der Abschlussvorbereitung gebucht. Ein manueller Buchungsweg besteht nicht.',
        ], 422);
    }

    public function destroy(int $id): JsonResponse
    {
        // Brand isolation before any decision: a foreign asset stays 404.
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);

        // #84 fail closed: a booked AfA year is final. Deleting the master
        // would orphan the booked entry, so the request is refused before
        // anything is written. The same holds for a year that carries an
        // entry id even if its status was changed out of band.
        if ($this->hasBookedYear($asset) || $asset->years()->whereNotNull('ea_entry_id')->exists()) {
            return response()->json(['error' => self::BOOKED_ASSET_DELETE_MESSAGE], 422);
        }

        DB::transaction(function () use ($asset): void {
            $groupId = $asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id;

            // Portal #59/#91: die automatisch erzeugte Entnahme hängt an
            // Belegnummer und Positionsschlüssel, nicht an einem Fremdschlüssel.
            // Ohne diesen Schritt bliebe eine verwaiste Einnahme im Journal.
            $this->groupService->removeIndividualBookkeeping($asset);

            // `ea_asset_years.ea_asset_id` und `ea_asset_documents.ea_asset_id`
            // sind per Fremdschlüssel `cascadeOnDelete` definiert (V061/V071),
            // der Stamm nimmt sie also mit. Nur `ea_entries` hat keine
            // Referenz auf das Gut — deshalb der Aufräumschritt oben.
            $asset->delete();

            if ($groupId !== null) {
                // Die Gruppenbuchung summiert die Kosten der Mitglieder; das
                // gelöschte Gut ist keins mehr. Eine geleerte Gruppe verliert
                // ihre Entnahme (EaAssetGroupService::sync).
                $group = EaAssetGroup::forCurrentBrand()->find($groupId);
                if ($group !== null) {
                    $this->groupService->sync($group);
                }
            }

            $this->audit('deleted', $asset);
        });

        return response()->json(['success' => true]);
    }

    /**
     * #348: Anlagegut mit Stichtag als verkauft/ausgeschieden markieren.
     *
     * Ein Datum in der Zukunft wird abgelehnt: ein Stichtag ist eine vollzogene
     * Tatsache, und solange er in der Zukunft läge, könnten die beiden
     * Buchungen nicht im richtigen Monat ausgewiesen werden. Der Stamm, der
     * AfA-Plan und die Buchungen entstehen in einer Transaktion; ein Replay
     * liefert denselben Zustand, ohne eine zweite Buchung anzulegen.
     */
    public function dispose(Request $request, int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);
        $data = $request->validate([
            'disposed_on' => ['required', 'date', function (string $attribute, mixed $value, Closure $fail): void {
                if (Carbon::parse((string) $value)->isFuture()) {
                    $fail('Das Ausscheidungsdatum darf nicht in der Zukunft liegen.');
                }
            }],
            'disposal_proceeds_cents' => 'nullable|integer|min:0',
            'reason' => 'nullable|string|max:2000',
        ]);

        if ($asset->purchase_date !== null
            && Carbon::parse((string) $data['disposed_on'])->lt($asset->purchase_date)) {
            return response()->json([
                'error' => 'Das Ausscheidungsdatum darf nicht vor dem Anschaffungsdatum liegen.',
            ], 422);
        }

        try {
            $result = $this->disposalService->dispose($asset, [
                'disposed_on' => (string) $data['disposed_on'],
                'disposal_proceeds_cents' => isset($data['disposal_proceeds_cents'])
                    ? (int) $data['disposal_proceeds_cents'] : null,
                'reason' => isset($data['reason']) ? (string) $data['reason'] : null,
            ]);
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        return response()->json([
            'asset' => $this->serialize($result['asset']),
            'bookings' => array_map(
                fn (EaEntry $entry): array => $this->serializeEntry($entry),
                $result['entries'],
            ),
            'already_booked' => $result['already_booked'],
            'final_year' => $result['final_year'],
            'final_depreciation_cents' => $result['final_depreciation_cents'],
            'residual_book_value_cents' => $result['residual_book_value_cents'],
            'removed_years' => $result['removed_years'],
        ], $result['already_booked'] ? 200 : 201);
    }

    /**
     * #348: Rücknahme der Ausscheidung im offenen Ausscheidungsjahr. Der
     * Service prüft Monatsabschluss/Signatur und gebuchte Jahre fail closed;
     * danach bleibt nur der bestehende Korrekturbeleg.
     */
    public function undoDisposal(int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);

        try {
            $result = $this->disposalService->undo($asset);
        } catch (EaDisposalLockedException $exception) {
            return response()->json(['error' => $exception->getMessage()], 409);
        } catch (InvalidArgumentException $exception) {
            return response()->json(['error' => $exception->getMessage()], 422);
        }

        return response()->json([
            'asset' => $this->serialize($result['asset']),
            'removed_entries' => $result['removed_entries'],
            'restored_years' => $result['restored_years'],
        ]);
    }

    /**
     * D-85: idempotenter Jahreswechsel — nur fehlende Jahreszeilen anlegen.
     *
     * Der Jahreswechsel schreibt Jahreszeilen, keine Buchungen. Deshalb nimmt
     * er neben den Regeljahren 2024/2025 (bestehende Pläne, Vorjahresvergleiche)
     * auch jedes Buchungsjahr ab {@see EaYear::BOOKING_FROM} — 2027 ebenso wie
     * das laufende Jahr. `EaAssetCarryOver::planRow()` ist zieljahresunabhängig
     * (Planindex `targetYear - purchaseYear`, degressiver Satz am Anlagegut).
     */
    public function carryOver(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assert((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
        ]);
        $year = (int) $data['year'];
        $created = (new EaAssetCarryOver)->carryOver($year, BrandRegistry::currentId());

        // Portal #57: private Gruppen bekommen genau EINEN Beleg der Nutzungseinlage je Jahr,
        // unabhängig von der Zahl ihrer Mitglieder. Der Horizont ist das
        // Zieljahr, damit die Gruppe ihre Zieljahres-Zeile erhält.
        foreach (EaAssetGroup::forCurrentBrand()->get() as $group) {
            $this->groupService->sync($group, $year);
        }

        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => 'carry_over',
            'subject_type' => 'ea_asset',
            'subject_id' => null,
            'payload' => ['year' => $year, 'created' => $created],
        ]);

        return response()->json(['year' => $year, 'created' => $created], $created > 0 ? 201 : 200);
    }

    /**
     * D-85: Beleg einmal am Stamm verknüpfen, nie pro Jahr kopieren.
     */
    public function attachDocument(Request $request, int $id): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);
        $data = $request->validate(['document_id' => 'required|integer']);
        $document = EaDocument::forCurrentBrand()->findOrFail((int) $data['document_id']);

        // #442: die #398-Sperre gilt serverseitig, nicht nur im Picker;
        // das Lösen (detachDocument) bleibt für ausgeschiedene Güter erlaubt.
        if ($asset->disposed_on !== null || $asset->status === 'disposed') {
            return response()->json([
                'message' => self::DISPOSED_ASSET_DOCUMENT_MESSAGE,
                'error' => self::DISPOSED_ASSET_DOCUMENT_MESSAGE,
            ], 422);
        }

        $pivot = EaAssetDocument::firstOrCreate([
            'brand' => $asset->brand,
            'ea_asset_id' => $asset->id,
            'ea_document_id' => $document->id,
        ]);

        if ($pivot->wasRecentlyCreated) {
            $this->audit('document_attached', $asset, ['document_id' => $document->id]);
        }

        return response()->json([
            'document' => $this->serializeDocument($document),
            'already_linked' => ! $pivot->wasRecentlyCreated,
        ], $pivot->wasRecentlyCreated ? 201 : 200);
    }

    public function detachDocument(int $id, int $documentId): JsonResponse
    {
        $asset = EaAsset::forCurrentBrand()->findOrFail($id);
        $document = EaDocument::forCurrentBrand()->findOrFail($documentId);

        $deleted = EaAssetDocument::forCurrentBrand()
            ->where('ea_asset_id', $asset->id)
            ->where('ea_document_id', $document->id)
            ->delete();

        if ($deleted > 0) {
            $this->audit('document_detached', $asset, ['document_id' => $document->id]);
        }

        return response()->json(['success' => true]);
    }

    /**
     * @return array<string, mixed>
     */
    private function validateAsset(Request $request, ?EaAsset $asset = null): array
    {
        // D-128 (#151): die Wirtschaftsgutart bestimmt, welche Felder Pflicht
        // sind. Ohne Angabe bleibt ein bestehendes Gut bei seiner Art; ein
        // neues Gut und ein älterer Client sind `movable` wie bisher.
        $requestedKind = $request->input('asset_kind');
        $kind = is_string($requestedKind) && $requestedKind !== ''
            ? $requestedKind
            : ($asset?->asset_kind ?? EaAsset::KIND_MOVABLE);
        $isLand = $kind === EaAsset::KIND_LAND;

        $data = $request->validate([
            'name' => 'required|string|max:190',
            // #211: die Belegnummer wird serverseitig vergeben. Beim Anlegen
            // akzeptiert der Pfad aus Kompatibilitätsgründen einen expliziten
            // Altwert; beim Ändern ist das Feld schreibgeschützt und wird
            // unabhängig vom Payload verworfen.
            'invoice_no' => $asset === null ? 'nullable|string|max:64' : 'nullable',
            'supplier_invoice_no' => 'nullable|string|max:64',
            'supplier' => 'required|string|max:190',
            'purchase_date' => 'required|date',
            'cost_cents' => 'required|integer|min:1',
            'asset_kind' => ['nullable', Rule::in([
                EaAsset::KIND_MOVABLE,
                EaAsset::KIND_BUILDING,
                EaAsset::KIND_LAND,
            ])],
            // Grund und Boden hat keine Nutzungsdauer; ein mitgesendeter Wert
            // wird nicht abgelehnt, sondern verworfen.
            'useful_life_years' => $isLand ? 'nullable|integer' : 'required|integer|min:2|max:99',
            'building_rate_per_10000' => ['nullable', 'integer'],
            'business_share' => 'required|integer|min:0|max:100|multiple_of:5',
            // D-131/#289: nur bei genau 50 % darf der Client das Verzeichnis
            // wählen; bei jedem anderen Anteil wird ein Wert verworfen bzw.
            // vom Aufrufer der Pfad mit einer deutschen 422 abgelehnt.
            'scope' => 'nullable|in:business,nutzungseinlage',
            'ea_asset_group_id' => ['nullable', 'integer', Rule::exists('ea_asset_groups', 'id')->where('brand', BrandRegistry::currentId())],
            'method' => ['required', Rule::in([DepreciationCalculator::METHOD_LINEAR, DepreciationCalculator::METHOD_DEGRESSIVE])],
            'degressive_rate' => 'nullable|integer|min:100|max:3000',
            'category' => 'nullable|string|max:190',
            'is_nutzungseinlage' => 'nullable|boolean',
            'is_used' => 'nullable|boolean',
            'is_immaterial' => 'nullable|boolean',
            'immaterial_exception' => ['nullable', 'string', Rule::in((new DegressiveRules)->allowedImmaterialExceptions())],
            'special_depreciation' => 'nullable|boolean',
            'is_electric_vehicle' => 'nullable|boolean',
            'notes' => 'nullable|string|max:2000',
        ]);

        if ($asset !== null) {
            unset($data['invoice_no']);
        }

        $data['asset_kind'] = $kind;

        if ($isLand) {
            // D-128: der ausdrückliche Sonderfall. Keine Kennzahl, keine
            // Nutzungsdauer, kein AfA-Satz und kein degressiver Plan; die
            // Entnahme-/Pfade der Belege der Nutzungseinlage bleiben unverändert.
            $data['useful_life_years'] = null;
            $data['building_rate_per_10000'] = null;
            $data['category'] = null;
            $data['method'] = DepreciationCalculator::METHOD_LINEAR;
            $data['degressive_rate'] = null;
        } else {
            if ($kind === EaAsset::KIND_BUILDING) {
                // D-128: Gebäude sind linear mit 2,5 % oder 1,5 % pro Jahr. Der
                // Satz ist die Rechengrundlage, nicht ein abgeleitetes
                // ganzzahliges Nutzungsjahr.
                $rate = $data['building_rate_per_10000'] ?? $asset?->building_rate_per_10000;

                if ($rate === null || ! in_array((int) $rate, EaAsset::BUILDING_RATES_PER_10000, true)) {
                    throw ValidationException::withMessages([
                        'building_rate_per_10000' => 'Für Gebäude ist ein AfA-Satz von 2,5 % oder 1,5 % pro Jahr erforderlich.',
                    ]);
                }

                if ($data['method'] !== DepreciationCalculator::METHOD_LINEAR) {
                    throw ValidationException::withMessages([
                        'method' => 'Gebäude werden linear mit 2,5 % oder 1,5 % pro Jahr abgeschrieben.',
                    ]);
                }

                $data['building_rate_per_10000'] = (int) $rate;
            } else {
                $data['building_rate_per_10000'] = null;
            }

            // #121/D-104: ein explizit gesetztes `category` muss auf eine der
            // AfA-Kennzahlen aus EUE-053 abbildbar sein. Eine fehlende Angabe
            // bleibt zulässig — dann greift der Vorschlag aus
            // EaAssetCreationService::suggestedCategory(). Eine leere Angabe
            // zählt wie "fehlt", damit der Vorschlag auch dort greift.
            $category = $data['category'] ?? null;
            if (is_string($category)) {
                $category = trim($category);

                if ($category === '') {
                    unset($data['category']);
                } else {
                    // #138: E1B-Kategorien sind eine zulässige alternative
                    // Klassifikation; die E1A-Regeln bleiben unverändert.
                    if (! $this->isAcceptedAssetCategoryCode($this->categoryCode($category))) {
                        throw ValidationException::withMessages([
                            'category' => 'Die Kategorie ist keiner AfA-Kennzahl zugeordnet. Bitte eine Kategorie aus dem AfA-Katalog wählen.',
                        ]);
                    }

                    $data['category'] = $category;
                }
            }
        }

        // #121/EUE-058: ein Kaufdatum in einem Jahr nach dem aktuellen
        // Buchungsjahr ist ein Fehler. Vergangene Jahre bleiben zulässig
        // (D-85, Vorjahres-AfA EUE-056/057).
        if ((int) Carbon::parse($data['purchase_date'])->format('Y') > EaYear::currentOrLast()) {
            throw ValidationException::withMessages([
                'purchase_date' => 'Das Kaufdatum darf nicht in einem Jahr nach dem aktuellen Buchungsjahr liegen.',
            ]);
        }

        return $data;
    }

    /**
     * DEG-013/014: nach gebuchten Jahren wird nur der unveränderte Restbuchwert
     * auf die verbleibenden Jahre verteilt. Gebuchte Zeilen bleiben unberührt.
     */
    private function writeRemainingLinearPlan(
        EaAsset $asset,
        DepreciationCalculator $calculator,
        int $carryingCents,
        int $remainingYears,
        int $lastBookedIndex,
    ): void {
        if ($remainingYears <= 0) {
            return;
        }

        $purchaseYear = (int) $asset->purchase_date->format('Y');
        // D-89: auch der nach einem Methodenwechsel neu geschriebene Restplan
        // folgt dem effektiven (ggf. vom Gruppenstamm kommenden) Anteil.
        $privatePercent = 100 - $asset->effectiveBusinessShare();

        foreach ($calculator->linearPlan($carryingCents, $remainingYears, 1) as $row) {
            $privateCents = Share::apply($row['depreciation_cents'], $privatePercent);

            EaAssetYear::create([
                'brand' => $asset->brand,
                'ea_asset_id' => $asset->id,
                'year' => $purchaseYear + $lastBookedIndex + $row['year'] - 1,
                'scope' => $asset->scope,
                'method' => DepreciationCalculator::METHOD_LINEAR,
                'depreciation_cents' => $row['depreciation_cents'],
                'book_value_cents' => $row['book_value_cents'],
                'private_use_percent' => $privatePercent,
                'private_use_cents' => $privateCents,
                'business_use_cents' => $row['depreciation_cents'] - $privateCents,
                'status' => 'planned',
            ]);
        }
    }

    /**
     * @param  array<string, mixed>  $extra
     */
    private function audit(string $action, EaAsset $asset, array $extra = []): void
    {
        EaAuditLog::create([
            'brand' => BrandRegistry::currentId(),
            'user_id' => auth('api')->id(),
            'action' => $action,
            'subject_type' => 'ea_asset',
            'subject_id' => $asset->id,
            'payload' => array_merge([
                'cost_cents' => $asset->cost_cents,
                'method' => $asset->method,
                'business_share' => $asset->business_share,
            ], $extra),
        ]);
    }

    /**
     * KZ-Code zu einer Anlagenkategorie — aus der verwalteten Katalogzeile des
     * Brands oder aus einem Literal im category-Feld. D-111/D-113: eigene
     * AfA-Kategorien („Kamera", „Objektiv") müssen genauso auflösbar sein wie
     * die gepinnten Default-Arten, sonst ließe sich ihre
     * Vorgabe-Nutzungsdauer nicht nutzen. E1B-Codes behalten ihr Präfix
     * (`E1B 9135`), weil `E1Statement` und die Ausfüllhilfe die Zugehörigkeit
     * daraus lesen; E1A-Codes bleiben nackt. Unbekannte Werte liefern null
     * (fail closed).
     */
    private function categoryCode(string $category): ?string
    {
        $needle = mb_strtolower(trim($category));
        $candidates = [];

        foreach ([
            $this->kindService->lists()['expense'],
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

    /**
     * E1A-Kennzahlen aus EUE-053 bleiben maßgeblich. E1B ist eine zulässige
     * alternative Klassifikation (EUE-100): 9135 ist in beiden Katalogen,
     * 9500/9510/9520/9521/9530 nur in E1B. Ein Code ohne Zuordnung bleibt
     * abgelehnt.
     */
    private function isAcceptedAssetCategoryCode(?string $code): bool
    {
        if ($code === null) {
            return false;
        }

        if (in_array($code, (new DepreciationCalculator(new RuleValues))->afaCodes(), true)) {
            return true;
        }

        $bare = str_starts_with(strtoupper($code), 'E1B')
            ? trim(substr($code, 3))
            : $code;

        return in_array($bare, (new KzCatalogue)->e1bCodes(), true);
    }

    private function businessCents(int $cents, int $share): int
    {
        return Share::apply($cents, $share);
    }

    /**
     * Belegmetadaten ohne Dateipfad — `storage_path` und `signed_storage_path`
     * verlassen die API nie.
     *
     * @return array<string, mixed>
     */
    private function serializeDocument(EaDocument $document): array
    {
        return [
            'id' => (int) $document->id,
            'receipt_no' => $document->receipt_no,
            'original_name' => $document->original_name,
            'sha256' => $document->sha256,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serializeEntry(EaEntry $entry): array
    {
        return [
            'id' => (int) $entry->id,
            'year' => (int) $entry->year,
            'month' => (int) $entry->month,
            'direction' => $entry->direction,
            'kind_type' => $entry->kind_type,
            'category' => $entry->category,
            'e1a_code' => $entry->e1a_code,
            'amount_cents' => (int) $entry->amount_cents,
            'business_amount_cents' => (int) $entry->business_amount_cents,
            'receipt_no' => $entry->receipt_no,
        ];
    }

    /**
     * EUE-053/058: die beiden AV-Hinweise aus dem gepinnten Regeltext.
     *
     * #121/D-104: neue Eingaben mit einer nicht abbildbaren Kategorie oder
     * einem Kaufdatum im Zukunftsjahr lehnt `validateAsset()` mit 422 ab. Die
     * Hinweise bleiben trotzdem Antwortfelder, weil bestehende Anlagegüter aus
     * der Zeit vor dieser Prüfung sie weiterhin sichtbar machen müssen — sie
     * blockieren deren Anzeige, nicht die Eingabe.
     *
     * @return list<array{code: string, text: string}>
     */
    private function warnings(EaAsset $asset): array
    {
        $warnings = [];
        $calculator = new DepreciationCalculator(new RuleValues);

        if ((int) $asset->useful_life_years > 1
            && ! $this->isAcceptedAssetCategoryCode($this->categoryCode((string) $asset->category))) {
            $warnings[] = [
                'code' => 'EUE-053',
                'text' => '⚠ Ausgaben-Art muss zu einer AfA-Kennzahl zugeordnet sein',
            ];
        }

        if ($asset->purchase_date !== null && (int) $asset->purchase_date->format('Y') > EaYear::currentOrLast()) {
            $warnings[] = [
                'code' => 'EUE-058',
                'text' => '⚠ Jahr liegt in der Zukunft',
            ];
        }

        // EUE-055: bei Privatanteil muss die Entnahme unter derselben
        // Belegnummer gebucht sein. Neue Anlagegüter bekommen sie automatisch;
        // der Hinweis bleibt für bestehende Güter ohne Entnahme. D-130: die
        // Einordnung folgt dem Verzeichnis — eine Nutzungseinlage (≤ 50 %) hat
        // keinen Entnahme-Hinweis, ein reines Betriebsgut (100 %) nichts
        // zu entnehmen. Der Hinweis verlangt dort keine Buchung, die es nicht gibt.
        if ($asset->ea_asset_group_id === null
            && $asset->resolvedScope() === 'business'
            && (int) $asset->business_share < 100
            && ! $this->entnahmeService->status($asset)['done']) {
            $warnings[] = [
                'code' => 'EUE-055',
                'text' => '⚠ Entnahme bei Anschaffung fehlt',
            ];
        }

        // EUE-056/057: Vorjahres-AfA und Restbuchwert gegen den gepinnten Plan
        // prüfen. Die Toleranz kommt aus dem Regelkatalog, nicht aus dem Code.
        // D-128: Grund und Boden hat keinen Plan, Gebäude folgen dem festen
        // Jahressatz — ein Vergleich gegen einen linearen Nutzungsdauerplan
        // würde dort Fehlalarme erzeugen.
        if ($asset->purchase_date !== null
            && ($asset->asset_kind ?? EaAsset::KIND_MOVABLE) === EaAsset::KIND_MOVABLE) {
            $currentYear = EaYear::currentOrLast();
            $rules = new RuleValues;
            $plausibility = new AssetPlausibility(
                $calculator,
                $rules->parameterFor('EUE-056', 'Toleranz AfA', EaYear::LAST_PINNED, 'cents'),
            );
            $purchaseYear = (int) $asset->purchase_date->format('Y');
            $years = $asset->relationLoaded('years') ? $asset->years : $asset->years()->get();

            array_push($warnings, ...$plausibility->warnings([
                'current_year' => $currentYear,
                'acquisition_year' => $purchaseYear,
                'acquisition_month' => (int) $asset->purchase_date->format('n'),
                'cost_cents' => (int) $asset->cost_cents,
                'useful_life_years' => (int) $asset->useful_life_years,
                'method' => (string) $asset->method,
                // DEG-009/014: ein vollzogener oder in den Jahreszeilen sichtbarer
                // Wechsel entzieht dem rekonstruierten Plan die Gültigkeit.
                // D-130: der Vergleich richtet sich nach dem Plan des Belegs der Nutzungseinlage
                // der Einlage, nicht nach dem linearen Festplan.
                'nutzungseinlage' => $asset->isNutzungseinlage(),
                'business_share_percent' => $asset->effectiveBusinessShare(),
                'switched' => $asset->switched_to_linear_at !== null
                    || $years->pluck('method')->filter(static fn (mixed $method): bool => in_array($method, [
                        DepreciationCalculator::METHOD_LINEAR,
                        DepreciationCalculator::METHOD_DEGRESSIVE,
                    ], true))->unique()->count() > 1,
                'degressive_rate_per_10000' => (int) ($asset->degressive_rate ?? 0),
                // Ohne vollzogenen Wechsel gibt es kein Wechseljahr im Plan.
                'switch_year' => null,
                'years' => $years->map(static fn (EaAssetYear $year): array => [
                    'year' => (int) $year->year,
                    'depreciation_cents' => (int) $year->depreciation_cents,
                    'book_value_cents' => $year->book_value_cents === null ? null : (int) $year->book_value_cents,
                    // #464 redo MEDIUM A: booked rows are exempt from re-evaluation.
                    'booked' => $year->ea_entry_id !== null || $year->status === 'booked',
                ])->all(),
            ]));
        }

        return $warnings;
    }

    /**
     * DEG-013: nicht blockierende Wechsel-Erinnerung. Der Hinweis kommt aus
     * demselben Calculator wie der Vergleichsrechner (DEG-011/012) und wird
     * aus den gespeicherten Werten abgeleitet — keine zweite Regelquelle.
     * `year` ist das absolute Kalenderjahr, weil `/assets/{id}/switch-to-linear`
     * dieses Format erwartet. Nach einem vollzogenen Wechsel verschwindet der
     * Hinweis; er ist ausdrücklich kein Fehler und blockiert keine Buchung.
     *
     * @return array{year: int, linear_cents: int, degressive_cents: int, advantage_cents: int}|null
     */
    private function switchHint(EaAsset $asset): ?array
    {
        if ($asset->method !== DepreciationCalculator::METHOD_DEGRESSIVE
            || $asset->switched_to_linear_at !== null
            || $asset->purchase_date === null) {
            return null;
        }

        $years = $asset->relationLoaded('years')
            ? $asset->years
            : $asset->years()->get();

        if ($years->contains(static fn (EaAssetYear $year): bool => $year->method === DepreciationCalculator::METHOD_LINEAR)) {
            return null;
        }

        $rate = (int) ($asset->degressive_rate ?? 0);

        if ($rate <= 0) {
            return null;
        }

        $calculator = new DepreciationCalculator(new RuleValues);
        $cost = (int) $asset->cost_cents;
        $life = (int) $asset->useful_life_years;
        $month = (int) $asset->purchase_date->format('n');
        $relativeYear = $calculator->recommendedSwitchYear($cost, $life, $rate, $month);

        if ($relativeYear === null) {
            return null;
        }

        $advantage = $calculator->switchAdvantageCents($cost, $life, $rate, $month, $relativeYear);

        if ($advantage <= 0) {
            return null;
        }

        $degressive = $calculator->degressivePlan($cost, $life, $rate, $month);
        $withSwitch = $calculator->degressivePlan($cost, $life, $rate, $month, $relativeYear);
        $index = $relativeYear - 1;

        return [
            'year' => (int) $asset->purchase_date->format('Y') + $relativeYear - 1,
            'linear_cents' => $withSwitch[$index]['depreciation_cents'] ?? 0,
            'degressive_cents' => $degressive[$index]['depreciation_cents'] ?? 0,
            'advantage_cents' => $advantage,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function serialize(EaAsset $asset): array
    {
        return [
            'id' => (int) $asset->id,
            // #465: Ersteintragung — das Kalenderjahr von `created_at` ist
            // das Eintragejahr der Booked-Guard-Ausnahme.
            'created_at' => $asset->created_at?->toIso8601String(),
            'name' => $asset->name,
            'invoice_no' => $asset->invoice_no,
            'supplier_invoice_no' => $asset->supplier_invoice_no,
            'supplier' => $asset->supplier,
            'purchase_date' => $asset->purchase_date?->format('Y-m-d'),
            'cost_cents' => (int) $asset->cost_cents,
            'asset_kind' => $asset->asset_kind ?? EaAsset::KIND_MOVABLE,
            'building_rate_per_10000' => $asset->building_rate_per_10000 === null
                ? null : (int) $asset->building_rate_per_10000,
            'useful_life_years' => $asset->useful_life_years === null
                ? null : (int) $asset->useful_life_years,
            'business_share' => (int) $asset->business_share,
            // #394/M1: der effektive Anteil (Gruppenanteil bei Mitgliedern,
            // sonst der eigene) — additiv; `business_share` bleibt der Eigenanteil.
            'effective_business_share' => $asset->effectiveBusinessShare(),
            // D-131/#289: Altzeilen ohne Scope werden einmal normalisiert.
            'scope' => $asset->resolvedScope(),
            'method' => $asset->method,
            'degressive_rate' => $asset->degressive_rate === null ? null : (int) $asset->degressive_rate,
            'category' => $asset->category,
            'is_nutzungseinlage' => $asset->isNutzungseinlage(),
            // DEG-006/007/008: Ausschlussmerkmale und die gespeicherte Ausnahme
            // werden angezeigt; die Prüfung selbst läuft nur beim Anlegen.
            'is_used' => (bool) $asset->is_used,
            'is_immaterial' => (bool) $asset->is_immaterial,
            'immaterial_exception' => $asset->immaterial_exception,
            'special_depreciation' => (bool) $asset->special_depreciation,
            'is_electric_vehicle' => (bool) $asset->is_electric_vehicle,
            'switched_to_linear_at' => $asset->switched_to_linear_at?->toIso8601String(),
            'switch_reason' => $asset->switch_reason,
            'status' => $asset->status,
            // #348: Stichtag und Erlös bleiben am Stamm; die AfA-Halbjahresregel
            // und der Restbuchwert stehen in der Jahreszeile des Stichtags.
            'disposed_on' => $asset->disposed_on?->format('Y-m-d'),
            'disposal_proceeds_cents' => $asset->disposal_proceeds_cents === null
                ? null : (int) $asset->disposal_proceeds_cents,
            'disposal_can_undo' => $this->disposalService->canUndo($asset),
            'warnings' => $this->warnings($asset),
            // Portal #57: die Abrechnungseinheit (Gruppe oder Einzelgut).
            'ea_asset_group_id' => $asset->ea_asset_group_id === null ? null : (int) $asset->ea_asset_group_id,
            // EUE-055: Entnahme bei Anschaffung — erledigt/nicht erledigt.
            'entnahme' => $asset->ea_asset_group_id === null
                ? $this->entnahmeService->status($asset)
                : ['done' => true, 'entry_id' => null, 'amount_cents' => null, 'group' => true],
            'switch_hint' => $this->switchHint($asset),
            'years' => $asset->years->map(fn (EaAssetYear $year): array => [
                'year' => (int) $year->year,
                'scope' => $year->scope,
                'carry_over_from_year' => $year->carry_over_from_year === null
                    ? null : (int) $year->carry_over_from_year,
                'method' => $year->method,
                'depreciation_cents' => (int) $year->depreciation_cents,
                'book_value_cents' => (int) $year->book_value_cents,
                'private_use_percent' => (int) $year->private_use_percent,
                'private_use_cents' => (int) $year->private_use_cents,
                'business_use_cents' => (int) $year->business_use_cents,
                'status' => $year->status,
                'ea_entry_id' => $year->ea_entry_id === null ? null : (int) $year->ea_entry_id,
                'booked_at' => $year->booked_at?->toIso8601String(),
                'nutzungseinlage_beleg_no' => $year->nutzungseinlage_beleg_no,
                'theoretical_depreciation_cents' => $year->theoretical_depreciation_cents === null
                    ? null : (int) $year->theoretical_depreciation_cents,
                'usage_percent' => $year->usage_percent === null ? null : (int) $year->usage_percent,
                'nutzungseinlage_beleg_cents' => $year->nutzungseinlage_beleg_cents === null ? null : (int) $year->nutzungseinlage_beleg_cents,
                'nutzungseinlage_beleg_created_at' => $year->nutzungseinlage_beleg_created_at?->toIso8601String(),
            ])->values(),
            'documents' => $asset->assetDocuments
                ->map(fn (EaDocument $document): array => $this->serializeDocument($document))
                ->values(),
        ];
    }
}
