<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Domain\DepreciationCalculator;
use App\Ea\Parity\RuleValues;
use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaNutzungseinlageBookingService;
use App\Services\Ea\EaOverviewService;
use Carbon\Carbon;
use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use InvalidArgumentException;

/**
 * EAR · Vorschau einer Anteilsänderung je Anlagegut (Issue #113, D-101).
 *
 * Der Endpunkt ist strikt lesend. Er projiziert den betrieblichen Betrag der
 * gewählten AfA-Zeile mit derselben Rechnung wie der Schreibpfad
 * (`depreciation − Share::apply(depreciation, 100 − share)`), die dadurch
 * entstehende oder entfallende automatische Entnahme (EUE-055) und leitet
 * daraus die Jahres-AfA und den Gesamtgewinn über dieselbe Regel wie die
 * Übersicht ab ({@see EaOverviewService::profitTotals()}). Die Nutzungseinlage
 * folgt dagegen der Schreibpfad-Formel
 * (`Share::apply(theoretical_depreciation_cents ?? depreciation_cents, share)`).
 * Es entstehen weder Journalbuchungen noch Audit-Einträge noch geänderte
 * Anlagegüter.
 *
 * Was für das gewählte Jahr nicht projizierbar ist oder der Schreibpfad nicht
 * ändern würde, wird auch nicht simuliert: ein gebuchtes AfA-Jahr, ein
 * Gruppenmitglied (der Gruppenanteil gilt) und ein Jahr ohne AfA-Zeile werden
 * mit 422 und einem wahrheitsgemäßen Grund abgelehnt — außer bei einer aktiven
 * Nutzungseinlage (#376), für die der Schreibpfad die Zeile neu anlegt und die
 * Vorschau deshalb mit derselben Grundlage wie `writePlan()` rechnet (#378:
 * Opening aus gespeicherten Belegen und Kappung der Schlusszeile). Die
 * automatische 31.12.-Buchung der Nutzungseinlage (#377) im laufenden Jahr
 * blockiert weitere Vorschauen nicht (D-136); jede andere gebuchte Zeile bleibt
 * abgelehnt. Ein bereits signierter oder abgeschlossener Monat ist seit D-136 kein Hindernis mehr: die Vorschau
 * bleibt lesend, und das Übernehmen markiert den betroffenen Monat automatisch
 * dirty (auditiert) statt ihn zu sperren.
 */
final class EaAssetShareSimulationController extends Controller
{
    /** Eine Vorschau betrifft die sichtbare Auswahl einer Ansicht, nicht den Bestand. */
    private const MAX_CHANGES = 50;

    private const DISPOSED_ASSET_MESSAGE = 'Ein ausgeschiedenes Anlagegut kann nicht geändert werden.';

    /** D-131/#289: 50 % liegt in beiden Verzeichnissen (5-%-Schritte). */
    private const SHARE_BOUNDS = [
        'nutzungseinlage' => [0, 50],
        'business' => [50, 100],
    ];

    public function __construct(
        private readonly EaOverviewService $overview,
        private readonly EaEntnahmeService $entnahme,
    ) {}

    public function store(Request $request): JsonResponse
    {
        $data = $request->validate([
            'year' => ['required', 'integer', function (string $attribute, mixed $value, Closure $fail): void {
                try {
                    EaYear::assertBookable((int) $value);
                } catch (InvalidArgumentException $exception) {
                    $fail($exception->getMessage());
                }
            }],
            'changes' => ['required', 'array', 'min:1', 'max:'.self::MAX_CHANGES],
            'changes.*.id' => ['required', 'integer', 'distinct'],
            'changes.*.business_share' => ['required', 'integer', 'min:0', 'max:100', 'multiple_of:5'],
        ]);

        $year = (int) $data['year'];

        /** @var list<array{id: int, business_share: int}> $changes */
        $changes = array_map(
            static fn (array $change): array => [
                'id' => (int) $change['id'],
                'business_share' => (int) $change['business_share'],
            ],
            array_values($data['changes']),
        );

        $ids = array_column($changes, 'id');
        // Brand-Isolation: ein fremdes Gut ist hier so unbekannt wie eine
        // erfundene ID und liefert keine Werte (kein Daten-Orakel).
        $assets = EaAsset::forCurrentBrand()
            ->with('years')
            ->whereIn('id', $ids)
            ->get()
            ->keyBy(static fn (EaAsset $asset): int => (int) $asset->id);

        $unknown = array_values(array_diff($ids, $assets->keys()->all()));

        if ($assets->count() !== count($ids)) {
            throw ValidationException::withMessages([
                'changes' => 'Unbekanntes Anlagegut: '.implode(', ', $unknown).'.',
            ]);
        }

        $assetYears = EaAssetYear::forCurrentBrand()
            ->where('year', $year)
            ->get()
            ->keyBy(static fn (EaAssetYear $year): int => (int) $year->ea_asset_id);

        $rows = [];
        $currentAfa = (int) $assetYears->sum('business_use_cents');
        $simulatedAfa = $currentAfa;
        // Die automatische Entnahme (EUE-055) ist eine Einnahme im Kaufjahr;
        // nur ihr Anteil im gewählten Jahr verändert dessen Gewinn.
        $entnahmeDelta = 0;

        foreach ($changes as $index => $change) {
            $asset = $assets->get($change['id']);
            $plan = $assetYears->get($change['id']);

            $this->assertSimulatable($asset, $plan, $year, $index);
            $this->assertDirectoryShare($asset, $change['business_share'], $index);

            // #376: eine aktive Nutzungseinlage ohne Zeile im gewählten Jahr
            // wird beim Übernehmen neu angelegt. Ihre Jahres-AfA ist die
            // lineare Jahresrate; der aktuelle Betriebsanteil ist 0.
            $missingYear = ! $plan instanceof EaAssetYear;
            $depreciationCents = $missingYear
                ? $this->syntheticDepreciationCents($asset, $year, $change['business_share'])
                : (int) $plan->depreciation_cents;
            $currentUseCents = $missingYear ? 0 : (int) $plan->business_use_cents;
            // Dieselbe Rechnung wie EaAssetCreationService::writePlan(): der
            // Privatanteil wird gerundet und vom AfA-Betrag abgezogen. Die
            // direkte Multiplikation mit dem Betriebsanteil weicht bei
            // .5-Cent-Fällen um einen Cent ab.
            $simulatedUseCents = $depreciationCents
                - Share::apply($depreciationCents, 100 - $change['business_share']);

            // Die Summe wird rollierend ersetzt: jede Zeile zählt genau einmal,
            // auch wenn ein Gut doppelt in der (abgelehnten) Liste stünde.
            $simulatedAfa += $simulatedUseCents - $currentUseCents;

            $existingEntnahme = $this->existingEntnahme($asset);
            $isDisposed = $asset->disposed_on !== null || $asset->status === 'disposed';
            $purchaseYear = (int) Carbon::parse($asset->purchase_date)->format('Y');
            // A disposed asset's share-only write preserves all disposal and
            // acquisition bookings; it does not recreate or adjust Entnahme.
            $simulatedEntnahmeCents = $isDisposed
                ? $existingEntnahme['amount_cents']
                : $this->projectedEntnahmeCents($asset, $change['business_share']);
            $istNutzungseinlage = $this->istNutzungseinlage($asset);

            // #372: die NE bucht der Schreibpfad direkt aus der theoretischen
            // AfA und dem Betriebsanteil, nicht über den Privatanteil der
            // AfA-Zeile. Bei .5-Cent-Fällen weicht das um einen Cent ab
            // (z. B. 12345 ct @ 30 %: AfA 3703 ct, NE 3704 ct).
            $theoreticalCents = $plan instanceof EaAssetYear && $plan->theoretical_depreciation_cents !== null
                ? (int) $plan->theoretical_depreciation_cents
                : $depreciationCents;
            $simulatedNutzungseinlageCents = $istNutzungseinlage
                ? Share::apply($theoreticalCents, $change['business_share'])
                : 0;
            $previousNutzungseinlageCents = $istNutzungseinlage
                ? $this->previousNutzungseinlageCents($asset, $plan, $year, $theoreticalCents)
                : 0;

            if (! $isDisposed) {
                if ($existingEntnahme['year'] === $year) {
                    $entnahmeDelta -= $existingEntnahme['amount_cents'];
                }
                if ($simulatedEntnahmeCents > 0 && $purchaseYear === $year) {
                    $entnahmeDelta += $simulatedEntnahmeCents;
                }
            }

            $rows[] = [
                'id' => $change['id'],
                'current_business_share' => (int) $asset->business_share,
                'simulated_business_share' => $change['business_share'],
                'current_business_use_cents' => $currentUseCents,
                'simulated_business_use_cents' => $simulatedUseCents,
                'afa_delta_cents' => $simulatedUseCents - $currentUseCents,
                // #376: die Zeile existiert noch nicht und wird erst beim
                // Übernehmen angelegt; die Vorschau rechnet mit einer synthe-
                // tischen Jahres-AfA auf Basis der Stammdaten.
                'missing_year' => $missingYear,
                // #372: die automatische Nutzungseinlage ist keine AfA. Ihr
                // Betrag folgt genau der Cent-Rechnung des Schreibpfads
                // (Share::apply(theoretische AfA, Betriebsanteil)) und wird
                // nur zusätzlich ausgewiesen — nie in die AfA-Summe
                // einbezogen und nie ein zweites Mal vom Gewinn abgezogen.
                'nutzungseinlage_cents' => $simulatedNutzungseinlageCents,
                'nutzungseinlage_previous_cents' => $previousNutzungseinlageCents,
                'nutzungseinlage_delta_cents' => $simulatedNutzungseinlageCents - $previousNutzungseinlageCents,
                'booking_month' => 12,
                'nutzungseinlage_beleg_no' => $istNutzungseinlage
                    ? $plan?->nutzungseinlage_beleg_no : null,
                // EUE-055: Betrag der automatischen Entnahme vor/nach der
                // Änderung; 0 bedeutet, dass es keine (neue) Entnahme gibt.
                'current_entnahme_cents' => $existingEntnahme['amount_cents'],
                'simulated_entnahme_cents' => $simulatedEntnahmeCents,
                'entnahme_year' => $purchaseYear,
            ];
        }

        $entries = EaEntry::forCurrentBrand()->forYear($year)->get();
        $current = $this->overview->profitTotals($entries, $currentAfa);
        $simulated = $this->overview->profitTotals($entries, $simulatedAfa);
        $simulatedProfit = $simulated['profit_cents'] + $entnahmeDelta;

        return response()->json([
            'year' => $year,
            'current_afa_cents' => $current['afa_cents'],
            'simulated_afa_cents' => $simulated['afa_cents'],
            'current_profit_cents' => $current['profit_cents'],
            'simulated_profit_cents' => $simulatedProfit,
            'profit_delta_cents' => $simulatedProfit - $current['profit_cents'],
            'entnahme_delta_cents' => $entnahmeDelta,
            'assets' => $rows,
        ]);
    }

    /**
     * #377: der bestehende Betrag ist der dokumentierte Ursprungsbeleg plus
     * die vorzeichenbehaftete Summe aller Änderungsbelege des Gutjahres. Der
     * Schreibpfad rechnet für die nächste Änderung genauso; nur so bleibt der
     * ausgewiesene Delta-Betrag die tatsächliche Differenz.
     */
    private function previousNutzungseinlageCents(
        EaAsset $asset,
        ?EaAssetYear $plan,
        int $year,
        int $theoreticalCents,
    ): int {
        $belegCents = $plan?->nutzungseinlage_beleg_cents !== null
            ? (int) $plan->nutzungseinlage_beleg_cents
            : Share::apply($theoreticalCents, (int) $asset->business_share);

        return $belegCents + $this->amendmentDeltaCents($asset, $year);
    }

    /** Vorzeichenbehaftete Summe der #377-Änderungsbelege, ganzzahlig in Cent. */
    private function amendmentDeltaCents(EaAsset $asset, int $year): int
    {
        $prefix = EaNutzungseinlageBookingService::AMENDMENT_EXTERNAL_PREFIX.$asset->getKey().':'.$year.':';
        $cents = 0;

        $entries = EaEntry::forCurrentBrand()
            ->where('external_id', 'like', $prefix.'%')
            ->get(['direction', 'business_amount_cents']);

        foreach ($entries as $entry) {
            $amount = (int) $entry->business_amount_cents;
            $cents += $entry->direction === 'income' ? -$amount : $amount;
        }

        return $cents;
    }

    /**
     * Die vorhandene automatische Entnahme des Guts (Belegnummer + Position),
     * inklusive ihres Buchungsmonats. Ohne Buchung sind Jahr/Monat/Betrag 0.
     *
     * @return array{year: int, month: int, amount_cents: int}
     */
    private function existingEntnahme(EaAsset $asset): array
    {
        $status = $this->entnahme->status($asset);
        $entry = $status['entry_id'] === null
            ? null
            : EaEntry::forCurrentBrand()->find($status['entry_id']);

        return [
            'year' => $entry === null ? 0 : (int) $entry->year,
            'month' => $entry === null ? 0 : (int) $entry->month,
            'amount_cents' => $entry === null ? 0 : (int) $entry->amount_cents,
        ];
    }

    /**
     * Was der Schreibpfad nach dem Speichern als Entnahme anlegen würde
     * (EaEntnahmeService::createForAsset): Kosten × Privatanteil im Kaufjahr,
     * nur für ein betriebliches Einzelgut mit Anteil unter 100 % und nur in
     * einem Buchungsjahr.
     */
    private function projectedEntnahmeCents(EaAsset $asset, int $share): int
    {
        if ($share >= 100 || $this->istNutzungseinlage($asset)) {
            return 0;
        }

        if (! EaYear::accepts((int) Carbon::parse($asset->purchase_date)->format('Y'))) {
            return 0;
        }

        return Share::apply((int) $asset->cost_cents, 100 - $share);
    }

    private function istNutzungseinlage(EaAsset $asset): bool
    {
        // D-131/#289: bei genau 50 % entscheidet der gespeicherte Scope; eine
        // Altzeile ohne Scope fällt auf den Anteil zurück (≤ 50 % → privat).
        return $asset->isNutzungseinlage();
    }

    /**
     * Ein Gruppenmitglied folgt dem Gruppenanteil und ein gebuchtes Jahr ist
     * final. Bei ausgeschiedenen Gütern bleiben frühere Buchungen unberührt;
     * die Vorschau betrifft nur die offene Zeile im Ausscheidungsjahr.
     * Ohne AfA-Zeile im gewählten Jahr gibt es für betriebliche Güter
     * nichts zu projizieren; eine aktive Nutzungseinlage ist die Ausnahme
     * (#376), weil der Schreibpfad die Zeile beim Übernehmen neu anlegt. Nach
     * #377 ist auch ihre automatische 31.12.-Buchung des laufenden Jahres kein
     * Hindernis (D-136) — alle anderen gebuchten Zeilen bleiben final. Jeder
     * Fall wird mit seinem eigenen Grund abgelehnt, damit die Vorschau nicht
     * mehr verspricht, als das Speichern leistet.
     */
    private function assertSimulatable(?EaAsset $asset, ?EaAssetYear $plan, int $year, int $index): void
    {
        if (! $asset instanceof EaAsset) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Unbekanntes Anlagegut.',
            ]);
        }

        if ($asset->ea_asset_group_id !== null) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Ein Gruppenmitglied folgt dem Betriebsanteil seiner Anlagegruppe und kann hier nicht einzeln simuliert werden.',
            ]);
        }

        $isDisposed = $asset->disposed_on !== null || $asset->status === 'disposed';
        if ($isDisposed
            && ($asset->disposed_on === null || $year > (int) Carbon::parse((string) $asset->disposed_on)->format('Y'))) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => self::DISPOSED_ASSET_MESSAGE,
            ]);
        }

        if ($isDisposed
            && $plan instanceof EaAssetYear
            && ($plan->status === 'booked' || $plan->ea_entry_id !== null)) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Ein Anlagegut mit gebuchtem Jahr kann nicht simuliert werden. Gebuchte AfA-Jahre bleiben unverändert.',
            ]);
        }

        $hasBookedYear = $asset->years->contains(
            static fn (EaAssetYear $year): bool => $year->status === 'booked' || $year->ea_entry_id !== null,
        );

        if (! $isDisposed && $hasBookedYear && ! $this->canProjectAfterBooking($asset)) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Ein Anlagegut mit gebuchtem Jahr kann nicht simuliert werden. Gebuchte AfA-Jahre bleiben unverändert.',
            ]);
        }

        if (! $plan instanceof EaAssetYear && ! $this->canProjectMissingYear($asset)) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Für dieses Anlagegut gibt es im gewählten Jahr keine AfA-Zeile.',
            ]);
        }
    }

    /**
     * #376/#377: nur eine aktive, nicht ausgeschiedene Nutzungseinlage ohne
     * Gruppe darf ohne Zeile im gewählten Jahr simuliert werden — genau dann
     * legt der Schreibpfad die Zeile neu an. Eine vorhandene Buchung ist nur
     * dann zulässig, wenn es die automatische NE-Buchung des laufenden Jahres
     * ist; danach erlaubt der Schreibpfad eine reine Anteilsänderung weiterhin
     * (D-136).
     */
    private function canProjectMissingYear(EaAsset $asset): bool
    {
        return $this->isSimulatableNutzungseinlage($asset)
            && $this->canProjectAfterBooking($asset);
    }

    private function isSimulatableNutzungseinlage(EaAsset $asset): bool
    {
        return $asset->status === 'active'
            && $asset->disposed_on === null
            && $asset->ea_asset_group_id === null
            && $this->istNutzungseinlage($asset);
    }

    /**
     * #377/D-136: die einzige erlaubte gebuchte Zeile ist die 31.12.-Buchung
     * des NE-Belegs im laufenden Buchungsjahr. Jede weitere oder anders
     * geartete Buchung bleibt mit der bestehenden 422 abgelehnt.
     */
    private function canProjectAfterBooking(EaAsset $asset): bool
    {
        if (! $this->isSimulatableNutzungseinlage($asset)) {
            return false;
        }

        $booked = $asset->years->filter(
            static fn (EaAssetYear $year): bool => $year->status === 'booked' || $year->ea_entry_id !== null,
        );

        if ($booked->count() > 1) {
            return false;
        }

        $bookingYear = EaYear::currentOrLast();

        foreach ($booked as $plan) {
            if ((int) $plan->year !== $bookingYear
                || ! $this->isAutomatedNutzungseinlageBooking($plan)) {
                return false;
            }
        }

        return true;
    }

    private function isAutomatedNutzungseinlageBooking(EaAssetYear $plan): bool
    {
        if ($plan->ea_entry_id === null) {
            return false;
        }

        $entry = EaEntry::forCurrentBrand()->find($plan->ea_entry_id);
        $belegNo = trim((string) $plan->nutzungseinlage_beleg_no);
        $receiptNo = trim((string) $entry?->receipt_no);

        // #384: vor der Abschlussvorbereitung tragen Beleg und Buchung noch
        // keine Nummer — leer auf beiden Seiten ist dann die Entsprechung
        // der automatischen Buchung, sofern der Betrag zum Beleg passt.
        $numberMatches = $belegNo !== ''
            ? $belegNo === $receiptNo
            : $receiptNo === ''
                && (int) $entry?->amount_cents === (int) $plan->nutzungseinlage_beleg_cents;

        return $entry instanceof EaEntry
            && $entry->direction === 'expense'
            && (int) $entry->month === 12
            && (int) $entry->day === 31
            && $numberMatches;
    }

    /**
     * #376/#378: die AfA der fehlenden Jahreszeile auf derselben Grundlage,
     * die `EaAssetCreationService::writePlan()` nach dem Speichern mit dem
     * neuen Anteil ansetzen würde — Opening aus den gespeicherten Belegen
     * der Nutzungseinlage früherer Jahre (Zeilen ohne Belegbetrag zählen mit
     * dem neuen Anteil, wie nach der Mutierung des Stamms) und die Kappung
     * der Schlusszeile durch `linearPlanUntilConsumed()`. Ergibt der Plan
     * für das gewählte Jahr keine Zeile (Kosten bereits verbraucht), ist
     * die synthetische AfA 0. Grund und Boden hat keinen Plan; ein Gebäude
     * folgt wie im Schreibpfad seinem festen Jahressatz. Im
     * Anschaffungsjahr gilt die Halbjahresregel ab Juli (Planindex 1).
     */
    private function syntheticDepreciationCents(EaAsset $asset, int $year, int $share): int
    {
        $calculator = new DepreciationCalculator(new RuleValues);
        $purchaseDate = Carbon::parse($asset->purchase_date);
        $purchaseYear = (int) $purchaseDate->format('Y');

        if ($asset->asset_kind === EaAsset::KIND_LAND) {
            return 0;
        }

        if ($asset->asset_kind === EaAsset::KIND_BUILDING
            && $calculator->isBuildingRateValid((int) $asset->building_rate_per_10000)) {
            $plan = $calculator->buildingPlan(
                (int) $asset->cost_cents,
                (int) $asset->building_rate_per_10000,
                (int) $purchaseDate->format('n'),
            );
        } else {
            $openingNutzungseinlageBeleg = 0;
            $lastPreservedYear = null;
            foreach ($asset->years as $preservedYear) {
                if ((int) $preservedYear->year >= $year) {
                    continue;
                }
                $openingNutzungseinlageBeleg += $preservedYear->nutzungseinlage_beleg_cents !== null
                    ? (int) $preservedYear->nutzungseinlage_beleg_cents
                    : Share::apply((int) $preservedYear->depreciation_cents, $share);
                $lastPreservedYear = $lastPreservedYear === null
                    ? (int) $preservedYear->year
                    : max($lastPreservedYear, (int) $preservedYear->year);
            }

            $plan = $calculator->linearPlanUntilConsumed(
                (int) $asset->cost_cents,
                (int) $asset->useful_life_years,
                (int) $purchaseDate->format('n'),
                $share,
                $lastPreservedYear === null ? 1 : $lastPreservedYear - $purchaseYear + 2,
                $openingNutzungseinlageBeleg,
            );
        }

        foreach ($plan as $row) {
            if ($purchaseYear + $row['year'] - 1 === $year) {
                return (int) $row['depreciation_cents'];
            }
        }

        return 0;
    }

    /**
     * D-131/#289: der Anteil bleibt im Verzeichnis des Guts; 50 % ist in beiden
     * Bändern erlaubt. Ein Wechsel darüber hinaus ist eine Verzeichnisänderung,
     * nicht eine Anteilsänderung, und läuft über den eigenen Wechselpfad.
     */
    private function assertDirectoryShare(EaAsset $asset, int $share, int $index): void
    {
        $istNutzungseinlage = $this->istNutzungseinlage($asset);
        [$min, $max] = self::SHARE_BOUNDS[$istNutzungseinlage ? 'nutzungseinlage' : 'business'];

        if ($share < $min || $share > $max) {
            $directory = $istNutzungseinlage ? 'privaten' : 'betrieblichen';
            throw ValidationException::withMessages([
                'changes.'.$index.'.business_share' => sprintf(
                    'Im %s Verzeichnis sind nur Betriebsanteile von %d bis %d %% in 5-%%-Schritten zulässig.',
                    $directory,
                    $min,
                    $max,
                ),
            ]);
        }
    }
}
