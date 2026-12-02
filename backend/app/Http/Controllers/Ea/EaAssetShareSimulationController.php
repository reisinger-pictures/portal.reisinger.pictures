<?php

declare(strict_types=1);

namespace App\Http\Controllers\Ea;

use App\Ea\Reference\EaYear;
use App\Ea\Support\Share;
use App\Http\Controllers\Controller;
use App\Models\EaAsset;
use App\Models\EaAssetYear;
use App\Models\EaEntry;
use App\Services\Ea\EaEntnahmeService;
use App\Services\Ea\EaMonthLockService;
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
 * Übersicht ab ({@see EaOverviewService::profitTotals()}). Es entstehen weder
 * Journalbuchungen noch Audit-Einträge noch geänderte Anlagegüter.
 *
 * Was für das gewählte Jahr nicht projizierbar ist oder der Schreibpfad nicht
 * ändern würde, wird auch nicht simuliert: ein gebuchtes AfA-Jahr, ein
 * Gruppenmitglied (der Gruppenanteil gilt), ein Jahr ohne AfA-Zeile sowie ein
 * Anschaffungs-, Entnahme- oder AfA-Monat, der abgeschlossen oder signiert ist
 * (dieselbe Liste wie `EnsureEaMonthWritable::monthsOfAsset()`), werden mit 422
 * und einem wahrheitsgemäßen Grund abgelehnt, statt eine Vorschau zu zeigen,
 * die beim Übernehmen nichts bewirkt oder danach fehlschlägt.
 */
final class EaAssetShareSimulationController extends Controller
{
    /** Eine Vorschau betrifft die sichtbare Auswahl einer Ansicht, nicht den Bestand. */
    private const MAX_CHANGES = 50;

    /** D-85/D-130: das Verzeichnis bestimmt den Anteil (5-%-Schritte). */
    private const SHARE_BOUNDS = [
        'nutzungseinlage' => [0, 50],
        'business' => [55, 100],
    ];

    public function __construct(
        private readonly EaOverviewService $overview,
        private readonly EaEntnahmeService $entnahme,
        private readonly EaMonthLockService $monthLock,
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

            $this->assertSimulatable($asset, $plan, $index);
            $this->assertDirectoryShare($asset, $change['business_share'], $index);
            $this->assertAssetMonthsWritable($asset, $index);

            $depreciationCents = (int) $plan->depreciation_cents;
            $currentUseCents = (int) $plan->business_use_cents;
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
            $purchaseYear = (int) Carbon::parse($asset->purchase_date)->format('Y');
            $simulatedEntnahmeCents = $this->projectedEntnahmeCents($asset, $change['business_share']);

            if ($existingEntnahme['year'] === $year) {
                $entnahmeDelta -= $existingEntnahme['amount_cents'];
            }
            if ($simulatedEntnahmeCents > 0 && $purchaseYear === $year) {
                $entnahmeDelta += $simulatedEntnahmeCents;
            }

            $rows[] = [
                'id' => $change['id'],
                'current_business_share' => (int) $asset->business_share,
                'simulated_business_share' => $change['business_share'],
                'current_business_use_cents' => $currentUseCents,
                'simulated_business_use_cents' => $simulatedUseCents,
                'afa_delta_cents' => $simulatedUseCents - $currentUseCents,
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

    /**
     * `EnsureEaMonthWritable::monthsOfAsset()` lehnt einen
     * `PUT /ea/assets/{id}` ab, sobald der Anschaffungsmonat oder ein Monat
     * einer automatischen Entnahme bzw. gebuchten AfA-Zeile abgeschlossen oder
     * signiert ist — unabhängig von Verzeichnis und neuem Anteil. Die Vorschau
     * muss dieselben Monate prüfen, sonst wäre sie bestätigbar und der
     * sequenzielle Schreibpfad schlüge danach fehl.
     *
     * @return list<array{0: int, 1: int, 2: string}>
     */
    private function lockedAssetMonths(EaAsset $asset): array
    {
        $months = [];

        if ($asset->purchase_date !== null) {
            $purchaseYear = (int) $asset->purchase_date->format('Y');
            // Nur Buchungsjahre lösen eine Entnahme aus; ältere Anschaffungen
            // bleiben ohne Journalbezug und damit ohne Monatssperre.
            if (EaYear::accepts($purchaseYear)) {
                $months[] = [$purchaseYear, (int) $asset->purchase_date->format('n'), 'Anschaffungsmonat'];
            }
        }

        if ($asset->invoice_no !== null && $asset->invoice_no !== '') {
            $entries = EaEntry::forCurrentBrand()
                ->where('receipt_no', $asset->invoice_no)
                ->where('kind_type', EaEntnahmeService::KIND)
                ->get(['year', 'month']);

            foreach ($entries as $entry) {
                $months[] = [(int) $entry->year, (int) $entry->month, 'Monat der automatischen Entnahme'];
            }
        }

        $entryIds = $asset->years()->whereNotNull('ea_entry_id')->pluck('ea_entry_id')->all();

        if ($entryIds !== []) {
            $entries = EaEntry::forCurrentBrand()->whereIn('id', $entryIds)->get(['year', 'month']);

            foreach ($entries as $entry) {
                $months[] = [(int) $entry->year, (int) $entry->month, 'Monat der gebuchten AfA'];
            }
        }

        return $months;
    }

    private function assertAssetMonthsWritable(EaAsset $asset, int $index): void
    {
        foreach ($this->lockedAssetMonths($asset) as [$year, $month, $label]) {
            if ($this->monthLock->lockReason($year, $month) !== null) {
                throw ValidationException::withMessages([
                    'changes.'.$index.'.id' => sprintf(
                        'Der %s (%02d/%d) ist abgeschlossen oder signiert. Der Anteil kann dort nicht geändert werden; signierte Monate bleiben unverändert.',
                        $label,
                        $month,
                        $year,
                    ),
                ]);
            }
        }
    }

    private function istNutzungseinlage(EaAsset $asset): bool
    {
        // D-85/D-130: `scope` ist maßgeblich; eine Altzeile ohne Scope fällt
        // wie im Frontend auf den Anteil zurück (≤ 50 % → privat).
        return $asset->scope === 'nutzungseinlage'
            || ($asset->scope === null && (int) $asset->business_share <= 50);
    }

    /**
     * Ein Gruppenmitglied folgt dem Gruppenanteil, ein gebuchtes Jahr ist
     * final, und ohne AfA-Zeile im gewählten Jahr gibt es für dieses Jahr
     * nichts zu projizieren. Jeder Fall wird mit seinem eigenen Grund
     * abgelehnt, damit die Vorschau nicht mehr verspricht, als das Speichern
     * leistet.
     */
    private function assertSimulatable(?EaAsset $asset, ?EaAssetYear $plan, int $index): void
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

        $hasBookedYear = $asset->years->contains(
            static fn (EaAssetYear $year): bool => $year->status === 'booked' || $year->ea_entry_id !== null,
        );

        if ($hasBookedYear) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Ein Anlagegut mit gebuchtem Jahr kann nicht simuliert werden. Gebuchte AfA-Jahre bleiben unverändert.',
            ]);
        }

        if (! $plan instanceof EaAssetYear) {
            throw ValidationException::withMessages([
                'changes.'.$index.'.id' => 'Für dieses Anlagegut gibt es im gewählten Jahr keine AfA-Zeile.',
            ]);
        }
    }

    /**
     * D-85: der Anteil bleibt im Verzeichnis des Guts. Ein Wechsel zwischen
     * privat und betrieblich ist eine Verzeichnisänderung, nicht eine
     * Anteilsänderung, und läuft über den vollständigen Korrekturpfad.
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
